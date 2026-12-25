/**
 * Recall meeting-bot dispatch + webhook verification (Part 2A bot intake).
 *
 * Manual mode: when RECALL_API_KEY is unset, no network call is made and the
 * caller stores the session as pending_manual for later dispatch.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export type RecallPlatform = "zoom" | "google-meet" | "microsoft-teams" | "unknown";

export type CreateBotInput = {
  meetingUrl: string;
  title?: string;
};

export type CreateBotResult =
  | { mode: "manual"; status: "pending_manual"; recallBotId: null }
  | { mode: "recall"; status: string; recallBotId: string | null };

const RECALL_BOT_ENDPOINT = "https://api.recall.ai/api/v1/bot";
const RECALL_API_BASE = "https://api.recall.ai/api/v1";
const RECALL_TIMEOUT_MS = 15_000;

/**
 * Accepts joinable meeting URLs for Zoom, Google Meet, and Microsoft Teams.
 * Mirrors the regex spirit of getMeetingPlatform in src/services/meeting-bot.ts.
 */
export function isJoinableMeetingUrl(url: string): boolean {
  if (typeof url !== "string" || url.length === 0 || url.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const href = url.toLowerCase();
  return (
    /zoom\.us/i.test(href) || /meet\.google\.com/i.test(href) || /teams\.microsoft\.com/i.test(href)
  );
}

/** Platform label for a meeting URL (same regexes as meeting-bot.ts). */
export function getRecallPlatform(link: string): RecallPlatform {
  if (/zoom\.us/i.test(link)) return "zoom";
  if (/meet\.google\.com/i.test(link)) return "google-meet";
  if (/teams\.microsoft\.com/i.test(link)) return "microsoft-teams";
  return "unknown";
}

export async function createBot({ meetingUrl, title }: CreateBotInput): Promise<CreateBotResult> {
  const apiKey = process.env.RECALL_API_KEY;
  if (!apiKey) {
    return { mode: "manual", status: "pending_manual", recallBotId: null };
  }

  const res = await fetch(RECALL_BOT_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Token ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      meeting_url: meetingUrl,
      bot_name: "Gauge Notetaker",
      recording_config: {
        transcript: {
          provider: {
            recallai_streaming: {},
          },
        },
      },
      ...(title ? { metadata: { title } } : {}),
    }),
    signal: AbortSignal.timeout(RECALL_TIMEOUT_MS),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Recall createBot failed (${res.status}): ${detail.slice(0, 300)}`);
  }

  const data = (await res.json().catch(() => ({}))) as { id?: string; status?: string };
  return {
    mode: "recall",
    status: typeof data.status === "string" && data.status.length > 0 ? data.status : "joining",
    recallBotId: typeof data.id === "string" ? data.id : null,
  };
}

const TRANSCRIPT_FETCH_TIMEOUT_MS = 15_000;

/**
 * Tolerant transcript extraction (ROCKSOLID): accepts whatever Recall (or a
 * proxy) actually returns — plain text, JSON with transcript/text fields at
 * common nesting levels, word arrays, or VTT/SRT caption files — and
 * returns clean text. Returns "" when nothing recognizable is found so
 * callers fail honestly instead of fabricating a transcript.
 */
export function extractTranscriptText(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // JSON shapes first (an array or object payload).
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const text = textFromUnknown(parsed);
      if (text) return text;
      // Valid JSON but no transcript-shaped fields → fall through to ""
      // rather than returning raw JSON as if it were a transcript.
      return "";
    } catch {
      // Not JSON after all — treat as text below.
    }
  }

  // VTT / SRT caption files: drop headers, cue numbers, timing lines and
  // inline tags; keep the caption text lines.
  if (/^WEBVTT/i.test(trimmed) || /-->\s*\d/.test(trimmed)) {
    const lines = trimmed.split(/\r?\n/);
    const kept: string[] = [];
    for (const line of lines) {
      const l = line.trim();
      if (!l) continue;
      if (/^WEBVTT/i.test(l)) continue;
      if (l.includes("-->")) continue;
      if (/^\d+$/.test(l)) continue; // cue identifier
      if (/^NOTE\b/i.test(l)) continue;
      const clean = l.replace(/<[^>]+>/g, "").trim();
      if (clean) kept.push(clean);
    }
    return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  // Plain text (strip any inline HTML-ish tags defensively).
  return trimmed.replace(/<[^>]+>/g, " ").replace(/[ \t]{2,}/g, " ").trim();
}

function textFromUnknown(node: unknown): string {
  if (typeof node === "string") return node.trim();
  if (Array.isArray(node)) {
    const parts = node.map((n) => textFromUnknown(n)).filter(Boolean);
    return parts.join("\n").trim();
  }
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    // Word-level runs: [{word|text, speaker?}...] → join words, re-insert a
    // speaker label when the speaker changes. Recall's transcript artifact
    // uses `text` per word and may carry the speaker on the parent segment.
    const isWordRun =
      Array.isArray(obj.words) &&
      obj.words.length > 0 &&
      obj.words.every(
        (w) =>
          w &&
          typeof w === "object" &&
          ("word" in (w as Record<string, unknown>) || "text" in (w as Record<string, unknown>)),
      );
    if (isWordRun) {
      const parentSpeaker = obj.speaker ?? obj.speaker_id ?? obj.speakerId;
      const wordText = (w: Record<string, unknown>): string =>
        String(w.word ?? w.text ?? "").trim();
      const words = (obj.words as Array<Record<string, unknown>>).filter((w) => wordText(w));
      const wordSpeaker = (w: Record<string, unknown>): string => {
        const s = w.speaker ?? w.speaker_id ?? w.speakerId ?? parentSpeaker;
        if (s === undefined || s === null || s === "") return "";
        return typeof s === "string" ? s.trim() : `Speaker ${String(s)}`;
      };
      // Speaker-labelled word runs: when every word carries a speaker, emit
      // `Name: text` lines (mirrors offscreen.js:398-400) so speaker labels
      // survive into the stored transcript.
      if (words.length > 0 && words.every((w) => wordSpeaker(w))) {
        const runs: Array<{ speaker: string; text: string }> = [];
        for (const w of words) {
          const speaker = wordSpeaker(w);
          const word = wordText(w);
          const last = runs[runs.length - 1];
          if (last && last.speaker === speaker) last.text += ` ${word}`;
          else runs.push({ speaker, text: word });
        }
        return runs.map((r) => `${r.speaker}: ${r.text}`).join("\n").trim();
      }
      let out = "";
      let lastSpeaker: unknown = undefined;
      for (const w of obj.words as Array<Record<string, unknown>>) {
        const speaker = w.speaker ?? w.speaker_id ?? w.speakerId;
        const word = wordText(w);
        if (!word) continue;
        if (speaker !== undefined && lastSpeaker !== undefined && out && speaker !== lastSpeaker) out += "\n";
        out += (out && !out.endsWith("\n") ? " " : "") + word;
        lastSpeaker = speaker;
      }
      const fromWords = out.trim();
      if (fromWords) return fromWords;
    }
    for (const key of ["transcript", "text", "content", "caption", "captions"]) {
      const v = obj[key];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (Array.isArray(v)) {
        const t = textFromUnknown(v);
        if (t) return t;
      }
    }
    for (const key of ["data", "result", "segments", "utterances", "turns", "items", "results", "sentences"]) {
      const v = obj[key];
      if (v && typeof v === "object") {
        const t = textFromUnknown(v);
        if (t) return t;
      }
    }
  }
  return "";
}

/**
 * Fetch a Recall transcript URL with a bounded timeout and extract text.
 * Throws on HTTP failure, timeout, or unrecognized/empty content — callers
 * must treat a throw as "no transcript imported" (never mark the bot done).
 */
export async function fetchRecallTranscript(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRANSCRIPT_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Recall transcript fetch failed (${res.status}) for ${url.slice(0, 120)}`);
    }
    const raw = await res.text();
    const text = extractTranscriptText(raw);
    if (!text) {
      throw new Error(`Recall transcript at ${url.slice(0, 120)} contained no recognizable transcript text`);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function recallApiGetJson(url: string, apiKey: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRANSCRIPT_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Token ${apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Recall API fetch failed (${res.status}) for ${url.slice(0, 120)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Collect transcript `download_url`s from Recall bot/recording payloads. */
function collectTranscriptDownloadUrls(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectTranscriptDownloadUrls(item, out);
    return out;
  }
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    const shortcuts = obj.media_shortcuts as Record<string, unknown> | undefined;
    if (shortcuts && typeof shortcuts === "object") {
      const transcript = shortcuts.transcript as Record<string, unknown> | undefined;
      const data = transcript?.data as Record<string, unknown> | undefined;
      const url = data?.download_url;
      if (typeof url === "string" && url && !out.includes(url)) out.push(url);
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object") collectTranscriptDownloadUrls(value, out);
    }
  }
  return out;
}

/**
 * Native Recall payload fallback: when a webhook carries a bot id or
 * transcript artifact id but no transcriptUrl, retrieve the transcript from
 * the Recall API. Tries the transcript artifact first, then the bot's
 * recordings[].media_shortcuts.transcript.data.download_url. Throws when no
 * recognizable transcript can be retrieved.
 */
export async function fetchRecallTranscriptFromApi(input: {
  botId?: string | null;
  transcriptId?: string | null;
}): Promise<string> {
  const apiKey = process.env.RECALL_API_KEY;
  if (!apiKey) throw new Error("RECALL_API_KEY not configured");
  if (!input.botId && !input.transcriptId) {
    throw new Error("Recall transcript lookup needs a botId or transcriptId");
  }

  const errors: string[] = [];
  if (input.transcriptId) {
    try {
      const data = await recallApiGetJson(
        `${RECALL_API_BASE}/transcript/${encodeURIComponent(input.transcriptId)}/`,
        apiKey,
      );
      const text = extractTranscriptText(JSON.stringify(data));
      if (text) return text;
      errors.push(`transcript ${input.transcriptId} contained no transcript text`);
    } catch (e: any) {
      errors.push(String(e?.message || e).slice(0, 200));
    }
  }

  if (input.botId) {
    try {
      const data = await recallApiGetJson(
        `${RECALL_API_BASE}/bot/${encodeURIComponent(input.botId)}/`,
        apiKey,
      );
      for (const url of collectTranscriptDownloadUrls(data)) {
        try {
          return await fetchRecallTranscript(url);
        } catch (e: any) {
          errors.push(String(e?.message || e).slice(0, 200));
        }
      }
      const inline = extractTranscriptText(JSON.stringify(data));
      if (inline) return inline;
      errors.push(`bot ${input.botId} exposed no transcript artifact`);
    } catch (e: any) {
      errors.push(String(e?.message || e).slice(0, 200));
    }
  }

  throw new Error(`Recall transcript API lookup failed: ${errors.join("; ").slice(0, 400)}`);
}

export type SvixHeaders = {
  id?: string | null;
  timestamp?: string | null;
  signature?: string | null;
};

const SVIX_TOLERANCE_SECONDS = 5 * 60;

function svixSigningKey(secret: string): Buffer {
  if (secret.startsWith("whsec_")) {
    return Buffer.from(secret.slice("whsec_".length), "base64");
  }
  // Legacy raw-string secret: keep the exact bytes as the HMAC key.
  return Buffer.from(secret, "utf8");
}

/**
 * Verify a Svix-signed Recall webhook.
 * Signed content: `${svix-id}.${svix-timestamp}.${rawBody}`; HMAC-SHA256
 * base64 with `whsec_<base64>` decoded bytes (or raw string when unprefixed).
 * `svix-signature` may carry several space-separated `v1,<base64>` entries.
 * Timestamp tolerance is 5 minutes. Tolerant-false on anything missing/bad.
 */
export function verifySvixSignature(
  rawBody: string | Buffer,
  headers: SvixHeaders,
  nowMs: number = Date.now(),
): boolean {
  const secret = process.env.RECALL_WEBHOOK_SECRET;
  const id = headers.id;
  const timestamp = headers.timestamp;
  const signatureHeader = headers.signature;
  if (!secret || !id || !timestamp || !signatureHeader) return false;

  const tsSeconds = Number(timestamp);
  if (!Number.isFinite(tsSeconds)) return false;
  if (Math.abs(nowMs - tsSeconds * 1000) > SVIX_TOLERANCE_SECONDS * 1000) return false;

  try {
    const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    const expected = createHmac("sha256", svixSigningKey(secret))
      .update(`${id}.${timestamp}.${body}`, "utf8")
      .digest();
    for (const entry of signatureHeader.trim().split(/\s+/)) {
      const comma = entry.indexOf(",");
      if (comma <= 0) continue;
      if (entry.slice(0, comma).trim() !== "v1") continue;
      const sigText = entry.slice(comma + 1).trim();
      if (!sigText) continue;
      const provided = Buffer.from(sigText, "base64");
      if (provided.length !== expected.length) continue;
      if (timingSafeEqual(provided, expected)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Verify the HMAC-SHA256 webhook signature from Recall.
 * Tolerant-false when RECALL_WEBHOOK_SECRET is unconfigured or inputs are missing.
 */
export function verifyRecallSignature(
  rawBody: string | Buffer,
  signature: string | null | undefined,
): boolean {
  const secret = process.env.RECALL_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  try {
    const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    const expectedHex = createHmac("sha256", secret).update(body, "utf8").digest("hex");
    const sigBuf = Buffer.from(signature, "utf8");
    const expBuf = Buffer.from(expectedHex, "utf8");
    if (sigBuf.length !== expBuf.length) return false;
    return timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}
