export const DEFAULT_APP_ORIGIN = "https://www.havegauge.in";
const LEGACY_APP_ORIGIN = "https://usegauge.vercel.app";
export const APP_BASE_URL = DEFAULT_APP_ORIGIN;
// Part 3B: canonical app origin. APP_BASE_URL is kept as an alias so the
// pre-3B caption pipeline keeps working; new code should use APP_ORIGIN.
export const APP_ORIGIN = DEFAULT_APP_ORIGIN;
export const APP_ORIGIN_KEY = "appOrigin";
export const AUTH_COOKIE_NAME = "__session";
export const AUTH_STATUS_KEY = "authStatus";
export const UPLOAD_STATUS_KEY = "uploadStatus";
export const UPLOAD_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
export const MAX_PENDING_CAPTIONS = 500;
export const MAX_CAPTION_CHARS = 4000;
export const MAX_TRANSCRIPT_CHARS = 500000;
export const MAX_RETRY_ATTEMPTS = UPLOAD_BACKOFF_MS.length;

let activeAppOrigin = DEFAULT_APP_ORIGIN;

export function setCachedAppOrigin(origin) {
  if (typeof origin === "string" && origin.trim()) {
    const cleanOrigin = origin.trim().replace(/\/+$/, "");
    activeAppOrigin = cleanOrigin === LEGACY_APP_ORIGIN ? DEFAULT_APP_ORIGIN : cleanOrigin;
  }
}

export function getCachedAppOrigin() {
  return activeAppOrigin || DEFAULT_APP_ORIGIN;
}

export async function getAppOrigin() {
  const c = getChrome();
  if (!c?.storage) return getCachedAppOrigin();
  for (const area of [c.storage.session, c.storage.local]) {
    if (!area?.get) continue;
    try {
      const data = await new Promise((res) =>
        area.get({ [APP_ORIGIN_KEY]: null }, res)
      );
      const storedOrigin = data?.[APP_ORIGIN_KEY];
      if (storedOrigin) {
        setCachedAppOrigin(storedOrigin);
        const origin = getCachedAppOrigin();
        if (storedOrigin !== origin && area.set) {
          await new Promise((res) => area.set({ [APP_ORIGIN_KEY]: origin }, res));
        }
        return origin;
      }
    } catch {}
  }
  return getCachedAppOrigin();
}

export async function setAppOrigin(origin) {
  if (!origin) return;
  setCachedAppOrigin(origin);
  const cleanOrigin = getCachedAppOrigin();
  const c = getChrome();
  if (!c?.storage) return;
  try {
    if (c.storage.session?.set) {
      await new Promise((res) => c.storage.session.set({ [APP_ORIGIN_KEY]: cleanOrigin }, res));
    }
  } catch {}
  try {
    if (c.storage.local?.set) {
      await new Promise((res) => c.storage.local.set({ [APP_ORIGIN_KEY]: cleanOrigin }, res));
    }
  } catch {}
}

// Opportunistic cache warmup
if (typeof chrome !== "undefined" && chrome?.storage) {
  try {
    void getAppOrigin();
    chrome.storage.onChanged?.addListener?.((changes) => {
      if (changes[APP_ORIGIN_KEY]?.newValue) {
        setCachedAppOrigin(changes[APP_ORIGIN_KEY].newValue);
      }
    });
  } catch {}
}

const PENDING_RETRY_KEY = "pendingRetries";
const LAST_UPLOAD_KEY = "lastUploadAt";
const LAST_ERROR_KEY = "lastUploadError";

function slugifyMeetingTitle(meetingTitle = "") {
  return meetingTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "meeting";
}

export function createLiveSessionId(meetingTitle = "", now = Date.now()) {
  return `ext-${slugifyMeetingTitle(meetingTitle)}-${now}`;
}

export function buildLiveRecordUrl(sessionId, origin = getCachedAppOrigin()) {
  return `${origin}/app/record?liveSessionId=${encodeURIComponent(sessionId)}&source=extension`;
}

export function buildLiveTranscriptionEndpoint(origin = getCachedAppOrigin()) {
  return `${origin}/api/transcribe/live`;
}

export function buildFinalizeEndpoint(origin = getCachedAppOrigin()) {
  return `${origin}/api/transcribe`;
}

export function buildSignInUrl(returnTo = "/extension/connect", origin = getCachedAppOrigin()) {
  return `${origin}/sign-in?redirect_url=${encodeURIComponent(returnTo)}`;
}

export function normalizeCaptionBatch(captions = [], meetingTitle = "", sessionId = "ext-meeting") {
  return captions
    .filter((caption) => caption && typeof caption.text === "string" && caption.text.trim())
    .map((caption) => {
      const speaker =
        typeof caption.speaker === "string" && caption.speaker.trim()
          ? caption.speaker.trim().slice(0, 100)
          : "";
      return {
        text: caption.text.trim().slice(0, MAX_CAPTION_CHARS),
        ...(speaker ? { speaker } : {}),
        meetingTitle,
        sessionId,
        timestamp: new Date(Number.isFinite(caption.timestamp) ? caption.timestamp : Date.now()).toISOString(),
      };
    });
}

export function classifyUploadStatus(status) {
  if (status === 401 || status === 403) return "needs_reauth";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  if (status >= 400) return "client_error";
  return "ok";
}

export function nextBackoffDelay(attempt) {
  if (!Number.isFinite(attempt) || attempt < 0) return UPLOAD_BACKOFF_MS[0];
  const index = Math.min(Math.floor(attempt), UPLOAD_BACKOFF_MS.length - 1);
  return UPLOAD_BACKOFF_MS[index];
}

function getChrome() {
  // typeof-guard: this module is also imported by vitest (Node) where the
  // `chrome` global does not exist. A bare `chrome?.` reference would throw
  // ReferenceError there, so every chrome touch goes through here.
  return typeof chrome !== "undefined" ? chrome : undefined;
}

export async function getClerkSessionToken() {
  const c = getChrome();
  if (!c?.cookies?.get) return null;
  const origin = await getAppOrigin();
  try {
    const cookie = await c.cookies.get({
      url: origin,
      name: AUTH_COOKIE_NAME,
    });
    if (cookie && cookie.value) return cookie.value;
  } catch (error) {
    console.warn("[Gauge] Failed to read Clerk session cookie", error);
  }
  // Fallback candidate origins (e.g. local dev / preview environments)
  const fallbackUrls = [
    origin !== DEFAULT_APP_ORIGIN ? DEFAULT_APP_ORIGIN : null,
    "http://localhost:3000",
    "http://localhost:3003",
    "http://127.0.0.1:3000",
  ].filter(Boolean);
  for (const url of fallbackUrls) {
    try {
      const cookie = await c.cookies.get({ url, name: AUTH_COOKIE_NAME });
      if (cookie && cookie.value) return cookie.value;
    } catch {}
  }
  return null;
}

export function buildAuthHeaders(token) {
  if (!token) return { "Content-Type": "application/json" };
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
}

export function buildLiveCaptionPayload(caption) {
  if (!caption || typeof caption.text !== "string" || !caption.text.trim()) return null;
  return {
    sessionId: caption.sessionId || "ext-meeting",
    text: caption.text.trim().slice(0, MAX_CAPTION_CHARS),
    isFinal: Boolean(caption.isFinal),
  };
}

export function buildFinalizeTranscriptText(captions = []) {
  if (!Array.isArray(captions) || captions.length === 0) return "";
  const joined = captions
    .filter((c) => c && typeof c.text === "string" && c.text.trim())
    .map((c) => {
      const text = c.text.trim();
      const speaker = typeof c.speaker === "string" ? c.speaker.trim() : "";
      return speaker ? `${speaker}: ${text}` : text;
    })
    .join("\n");
  return joined.slice(0, MAX_TRANSCRIPT_CHARS);
}

export function buildFinalizeFormData({ sessionId, meetingTitle, transcript, captions }) {
  const form = new FormData();
  form.set("source", "extension");
  if (sessionId) form.set("sessionId", String(sessionId).slice(0, 120));
  if (meetingTitle) form.set("meetingTitle", String(meetingTitle).slice(0, 200));
  if (transcript) form.set("transcript", String(transcript).slice(0, MAX_TRANSCRIPT_CHARS));
  if (Array.isArray(captions) && captions.length > 0) {
    form.set("captionsCount", String(captions.length));
  }
  return form;
}

export async function recordUploadSuccess(storage, count) {
  const c = getChrome();
  if (!c?.storage?.local) return;
  await new Promise((resolve) => {
    c.storage.local.set(
      {
        [UPLOAD_STATUS_KEY]: { state: "success", count, at: Date.now() },
        [LAST_UPLOAD_KEY]: Date.now(),
        [LAST_ERROR_KEY]: null,
        [PENDING_RETRY_KEY]: 0,
      },
      resolve,
    );
  });
  void storage;
}

export async function recordUploadError(storage, status, message) {
  const c = getChrome();
  if (!c?.storage?.local) return;
  await new Promise((resolve) => {
    c.storage.local.set(
      {
        [UPLOAD_STATUS_KEY]: {
          state: "error",
          status,
          message: message || null,
          at: Date.now(),
        },
        [LAST_ERROR_KEY]: { status, message: message || null, at: Date.now() },
      },
      resolve,
    );
  });
  void storage;
}

export async function recordUploadPending(storage, attempts) {
  const c = getChrome();
  if (!c?.storage?.local) return;
  await new Promise((resolve) => {
    c.storage.local.set(
      {
        [UPLOAD_STATUS_KEY]: { state: "uploading", attempts, at: Date.now() },
        [PENDING_RETRY_KEY]: attempts,
      },
      resolve,
    );
  });
  void storage;
}

// ---------------------------------------------------------------------------
// Part 3B: Bearer-key + meeting-audio capture protocol.
//
// Contract with Executor A (backend, NOT created here): a Bearer key shaped
// `cn_live_…` / `cn_test_…` in the Authorization header is accepted on
// /api/upload-url, /api/analyze and /api/v1/calls. Until that backend lands,
// every network path below degrades to manual-upload instructions instead of
// failing silently (see buildManualUploadInstructions).
// Key provenance (docs-only reference): users mint the key via
// POST /api/v1/keys/exchange. The extension never calls that endpoint — the
// user pastes the key into the side panel, which keeps it in
// chrome.storage.session (memory-only, never chrome.storage.local).
// ---------------------------------------------------------------------------

// Runtime message contract shared by content.js / background.js /
// offscreen.js / sidepanel.js. content.js keeps a mirrored copy (it cannot
// use ES modules); keep the string values in sync.
export const MESSAGE_TYPES = {
  CAPTIONS_UPDATE: "CAPTIONS_UPDATE",
  MEETING_END: "MEETING_END",
  START_RECORDING: "START_RECORDING",
  STOP_RECORDING: "STOP_RECORDING",
  RECORDING_STATUS: "RECORDING_STATUS",
  OFFSCREEN_START_AUDIO: "OFFSCREEN_START_AUDIO",
  OFFSCREEN_STOP_AUDIO: "OFFSCREEN_STOP_AUDIO",
  OFFSCREEN_CHUNK: "OFFSCREEN_CHUNK",
  OFFSCREEN_DONE: "OFFSCREEN_DONE",
  OFFSCREEN_ERROR: "OFFSCREEN_ERROR",
  CHECK_AUTH: "CHECK_AUTH",
  AUTH_STATUS: "AUTH_STATUS",
  AUTH_SYNC: "AUTH_SYNC",
  // In-Meeting & Accessibility events
  AUDIO_HEALTH_UPDATE: "AUDIO_HEALTH_UPDATE",
  BOOKMARK_MOMENT: "BOOKMARK_MOMENT",
  TOGGLE_RECORDING_COMMAND: "TOGGLE_RECORDING_COMMAND",
  LIVE_TRANSCRIPT_CHUNK: "LIVE_TRANSCRIPT_CHUNK",
  TOGGLE_CAPTIONS_REQUEST: "TOGGLE_CAPTIONS_REQUEST",
  REQUEST_MIC_PERMISSION: "REQUEST_MIC_PERMISSION",
  MIC_PERMISSION_GRANTED: "MIC_PERMISSION_GRANTED",
  OPEN_PERMISSION_PAGE: "OPEN_PERMISSION_PAGE",
  MEETING_FINALIZE_SUCCESS: "MEETING_FINALIZE_SUCCESS",
};

export const MOMENT_CATEGORIES = {
  DECISION: { id: "decision", label: "Key Decision", icon: "💡", prefix: "DECISION" },
  OBJECTION: { id: "objection", label: "Objection", icon: "🛡️", prefix: "OBJECTION" },
  PRICING: { id: "pricing", label: "Pricing / Budget", icon: "💰", prefix: "PRICING" },
  ACTION: { id: "action", label: "Action Item", icon: "✅", prefix: "ACTION" },
};

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const remainingSecs = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const remainingMins = m % 60;
    return `${pad(h)}:${pad(remainingMins)}:${pad(remainingSecs)}`;
  }
  return `${pad(m)}:${pad(remainingSecs)}`;
}

export function formatMomentTag(typeId, elapsedSec = 0) {
  const cat = Object.values(MOMENT_CATEGORIES).find((c) => c.id === typeId) || MOMENT_CATEGORIES.DECISION;
  return `[KEY MOMENT: ${cat.label} @ ${formatDuration(elapsedSec)}]`;
}

export function buildRecapMarkdown({ meetingTitle = "Meeting", summary = "", actionItems = [], callUrl = "" }) {
  const lines = [
    `# 📋 Call Summary: ${meetingTitle || "Sales Meeting"}`,
    `_Captured via Gauge • ${new Date().toLocaleDateString(undefined, { dateStyle: "medium" })}_\n`,
  ];
  if (callUrl) {
    lines.push(`🔗 **View Full Call & Analytics**: [Open in Gauge](${callUrl})\n`);
  }
  if (summary) {
    lines.push(`## ⚡ Executive Summary\n${summary.trim()}\n`);
  }
  if (Array.isArray(actionItems) && actionItems.length > 0) {
    lines.push(`## ✅ Action Items`);
    for (const item of actionItems) {
      const task = typeof item === "string" ? item : item.task || "";
      const owner = typeof item === "object" && item.owner ? ` (@${item.owner})` : "";
      const due = typeof item === "object" && item.due ? ` [Due: ${item.due}]` : "";
      if (task) {
        lines.push(`- [ ] ${task}${owner}${due}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}


// --- Endpoints (Bearer `cn_live_` / `cn_test_`) ---
export function buildUploadUrlEndpoint(origin = getCachedAppOrigin()) {
  // POST { filename, fileSize, contentType } -> { presignedUrl, blobUrl, pathname, contentType }
  return `${origin}/api/upload-url`;
}

export function buildAnalyzeEndpoint(origin = getCachedAppOrigin()) {
  // POST { blobUrl, filename, ... } -> { id, summary, actionItems, ... } (incl. id)
  return `${origin}/api/analyze`;
}

export function buildCallsEndpoint(origin = getCachedAppOrigin()) {
  // GET Bearer -> { calls: [{ id, filename, createdAt, healthScore, duration, source }] }
  return `${origin}/api/v1/calls`;
}

export function buildCallDetailUrl(callId, origin = getCachedAppOrigin()) {
  return `${origin}/app/calls/${encodeURIComponent(String(callId))}`;
}

export function migrateCallUrl(url) {
  if (typeof url !== "string" || !url.startsWith(`${LEGACY_APP_ORIGIN}/`)) return url;
  return DEFAULT_APP_ORIGIN + url.slice(LEGACY_APP_ORIGIN.length);
}

export function buildKeysExchangeEndpoint(origin = getCachedAppOrigin()) {
  return `${origin}/api/v1/keys/exchange`;
}

export function buildConnectUrl(origin = getCachedAppOrigin()) {
  return `${origin}/extension/connect`;
}

export function buildPricingUrl(origin = getCachedAppOrigin()) {
  return `${origin}/pricing`;
}

export function getPlanLimits(tier = "free") {
  const t = (tier || "free").toLowerCase();
  if (t === "pro") {
    return {
      tier: "pro",
      name: "Pro",
      callDurationLimitMin: 90,
      fileSizeLimitMB: 200,
      crmSync: true,
      slackSync: true,
      aiChat: true,
      unlimitedCalls: true,
      badgeText: "PRO",
    };
  }
  if (t === "business" || t === "enterprise") {
    return {
      tier: t,
      name: t === "enterprise" ? "Enterprise" : "Business",
      callDurationLimitMin: 240,
      fileSizeLimitMB: 500,
      crmSync: true,
      slackSync: true,
      aiChat: true,
      unlimitedCalls: true,
      badgeText: t.toUpperCase(),
    };
  }
  return {
    tier: "free",
    name: "Free",
    callDurationLimitMin: 30,
    fileSizeLimitMB: 30,
    crmSync: false,
    slackSync: false,
    aiChat: false,
    unlimitedCalls: false,
    badgeText: "FREE",
  };
}

// Detailed variants distinguish a definitive rejection (!res.ok) from a
// transient network failure (fetch threw). Background auth-split logic
// needs that distinction: a rejected key must not preserve signed_in,
// while a network blip must not destroy a previously proven session.
export async function exchangeSessionTokenForKeyDetailed(token) {
  try {
    const origin = await getAppOrigin();
    const headers = {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    const res = await fetch(buildKeysExchangeEndpoint(origin), {
      method: "POST",
      headers,
      credentials: "include",
    });
    if (!res.ok) return { data: null, networkError: false };
    return { data: await res.json(), networkError: false };
  } catch (err) {
    console.warn("[Gauge] Key exchange network error", err);
    return { data: null, networkError: true };
  }
}

export async function exchangeSessionTokenForKey(token) {
  const { data } = await exchangeSessionTokenForKeyDetailed(token);
  return data;
}

export async function fetchSessionStatusDetailed(tokenOrKey) {
  try {
    const origin = await getAppOrigin();
    const headers = {
      "Content-Type": "application/json",
      ...(tokenOrKey ? { Authorization: `Bearer ${tokenOrKey}` } : {}),
    };
    const res = await fetch(buildKeysExchangeEndpoint(origin), {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!res.ok) return { session: null, networkError: false };
    return { session: await res.json(), networkError: false };
  } catch (err) {
    console.warn("[Gauge] Session status fetch error", err);
    return { session: null, networkError: true };
  }
}

export async function fetchSessionStatus(tokenOrKey) {
  const { session } = await fetchSessionStatusDetailed(tokenOrKey);
  return session;
}

export function buildKeysExchangeDocsUrl(origin = getCachedAppOrigin()) {
  // Docs reference for API keys
  return `${origin}/api-docs/v1#post-api-v1-keys-exchange`;
}

// --- Bearer API key (session storage + persistent fallback) ---
export const API_KEY_SESSION_KEY = "gaugeApiKey";
export const API_KEY_PERSISTENT_KEY = "gaugeApiKeyPersistent";
export const API_KEY_PREFIXES = ["cn_live_", "cn_test_"];

export function isValidApiKeyFormat(key) {
  return (
    typeof key === "string" &&
    API_KEY_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length + 8)
  );
}

export function buildBearerHeaders(apiKey, extra = {}) {
  return {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    ...extra,
  };
}

export async function getApiKeyFromSession() {
  const c = getChrome();
  if (!c?.storage) return null;
  try {
    if (c.storage.session?.get) {
      const data = await c.storage.session.get({ [API_KEY_SESSION_KEY]: null });
      const key = data?.[API_KEY_SESSION_KEY];
      if (typeof key === "string" && key) return key;
    }
  } catch (error) {
    console.warn("[Gauge] Failed to read session API key", error);
  }
  try {
    if (c.storage.local?.get) {
      const data = await c.storage.local.get({ [API_KEY_PERSISTENT_KEY]: null });
      const key = data?.[API_KEY_PERSISTENT_KEY];
      if (typeof key === "string" && key) return key;
    }
  } catch (error) {
    console.warn("[Gauge] Failed to read persistent API key", error);
  }
  return null;
}

export async function setApiKeyInSession(apiKey) {
  const c = getChrome();
  if (!c?.storage) return false;
  let ok = false;
  try {
    if (!apiKey) {
      if (c.storage.session?.remove) await c.storage.session.remove(API_KEY_SESSION_KEY);
      if (c.storage.local?.remove) await c.storage.local.remove(API_KEY_PERSISTENT_KEY);
      return true;
    }
    if (c.storage.session?.set) {
      await c.storage.session.set({ [API_KEY_SESSION_KEY]: apiKey });
      ok = true;
    }
    if (c.storage.local?.set) {
      await c.storage.local.set({ [API_KEY_PERSISTENT_KEY]: apiKey });
      ok = true;
    }
  } catch (error) {
    console.warn("[Gauge] Failed to write API key", error);
  }
  return ok;
}

// --- Audio capture constants (32kbps Opus, chunked) ---
export const AUDIO_BITRATE_BPS = 32000;
export const AUDIO_MIME_TYPE = "audio/webm;codecs=opus";
export const AUDIO_CONTENT_TYPE = "audio/webm";
export const CHUNK_TIMESLICE_MS = 10000;
export const CHUNK_SIZE_BYTES = 256 * 1024;

// --- Pure chunk-index math (no chrome/DOM access; unit-tested) ---
export function chunkIndexForByteOffset(offset, chunkSize = CHUNK_SIZE_BYTES) {
  if (!Number.isFinite(offset) || offset < 0) return 0;
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) return 0;
  return Math.floor(offset / chunkSize);
}

export function byteOffsetForChunk(index, chunkSize = CHUNK_SIZE_BYTES) {
  if (!Number.isFinite(index) || index < 0) return 0;
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) return 0;
  return Math.floor(index) * chunkSize;
}

export function totalChunks(totalBytes, chunkSize = CHUNK_SIZE_BYTES) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) return 0;
  return Math.ceil(totalBytes / chunkSize);
}

export function getChunkPlan(totalBytes, chunkSize = CHUNK_SIZE_BYTES) {
  const count = totalChunks(totalBytes, chunkSize);
  const plan = [];
  for (let index = 0; index < count; index += 1) {
    const start = byteOffsetForChunk(index, chunkSize);
    plan.push({ index, start, end: Math.min(start + chunkSize, totalBytes) });
  }
  return plan;
}

// --- Banner HTML (pure; always escape user-controlled meeting titles) ---
export const CONSENT_BANNER_ID = "gauge-consent-banner";

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildConsentBannerHtml(meetingTitle = "") {
  const safeTitle = escapeHtml(meetingTitle || "this meeting");
  return (
    `<span style="font-weight:700;margin-right:8px;">&#9679; REC</span>` +
    `<span>Gauge is recording ${safeTitle}. Captions + audio are captured for AI notes.</span>`
  );
}

// --- Defensive caption DOM adapter (version-pinned) ---
// Only aria-live regions + document.title are read. No CSS-class selectors:
// Meet's hashed class names rotate on every deploy and must never be a
// dependency. content.js mirrors this object (content scripts cannot import
// ES modules) — keep DOM_ADAPTER_VERSION identical in both files.
export const DOM_ADAPTER_VERSION = "2026-09-27-p3b";
export const DOM_ADAPTER = {
  version: DOM_ADAPTER_VERSION,
  captionSelectors: [
    '[aria-live="polite"]',
    '[aria-live="assertive"]',
    '[role="log"]',
    "[aria-live]",
  ],
  titleSources: ["document.title"],
};

export function findCaptionRoots(doc) {
  const root =
    doc || (typeof document !== "undefined" ? document : undefined);
  if (!root || typeof root.querySelectorAll !== "function") return [];
  const seen = new Set();
  const matches = [];
  for (const selector of DOM_ADAPTER.captionSelectors) {
    let nodes = [];
    try {
      nodes = root.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const node of nodes) {
      if (node && !seen.has(node)) {
        seen.add(node);
        matches.push(node);
      }
    }
  }
  return matches;
}

export function extractCaptionText(root) {
  if (!root) return "";
  const text = typeof root.innerText === "string" ? root.innerText : root.textContent || "";
  return String(text).replace(/\s+/g, " ").trim().slice(0, MAX_CAPTION_CHARS);
}

export function getMeetingTitle(doc) {
  const rootDoc = doc || (typeof document !== "undefined" ? document : undefined);
  try {
    const title = rootDoc?.title;
    if (typeof title === "string" && title.trim()) return title.trim().slice(0, 200);
  } catch {
    // cross-origin / detached document — fall through
  }
  return "";
}

export async function readMinuteLimitError(response) {
  if (response?.status !== 429 || typeof response.clone !== "function") return null;
  const failure = await response.clone().json().catch(() => null);
  return failure?.code === "MINUTE_LIMIT_EXCEEDED"
    ? failure.error || "Transcription minute limit reached."
    : null;
}

// --- Retry helper with injectable fetch (pure apart from the fetch impl) ---
export async function fetchWithBackoff(url, options = {}, config = {}) {
  const {
    attempts = MAX_RETRY_ATTEMPTS,
    delayFor = nextBackoffDelay,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fetchImpl = typeof fetch !== "undefined" ? fetch : undefined,
  } = config;
  if (!fetchImpl) throw new Error("fetch is not available");
  let lastError = null;
  const maxAttempts = Math.max(1, Math.min(attempts, MAX_RETRY_ATTEMPTS));
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, options);
      if (response && typeof response.status === "number") {
        const kind = classifyUploadStatus(response.status);
        if (kind === "ok") return response;
        if (kind === "needs_reauth" || kind === "client_error") return response;
        if (kind === "rate_limited" && await readMinuteLimitError(response)) return response;
        lastError = new Error(`upload failed with status ${response.status}`);
      } else {
        return response;
      }
    } catch (error) {
      lastError = error;
    }
    if (attempt < maxAttempts - 1) {
      await sleep(delayFor(attempt));
    }
  }
  throw lastError || new Error("upload failed");
}

// --- Degradation path: backend not yet merged -> manual upload steps ---
// Finalize-response contract (Worker B): /api/transcribe returns
// { transcript, source, sessionId, callId, analysisAvailable }. Only a
// real server callId may produce an "Analysis Ready" state/link — the
// extension sessionId must NEVER be fabricated into a call id. Legacy
// responses may carry `id` instead of `callId`; accept either, but only
// when it is a non-empty string.
export function resolveFinalizeCall(result, origin = getCachedAppOrigin()) {
  const rawId = [result?.callId, result?.id].find((v) => typeof v === "string" && v.trim());
  const callId = rawId ? rawId.trim() : null;
  const analysisAvailable = Boolean(callId && result?.analysisAvailable === true);
  return {
    callId,
    callUrl: callId ? `${origin}/app/calls/${encodeURIComponent(callId)}` : "",
    analysisAvailable,
  };
}

// Presentation contract for an already-stored/completed call (popup recap,
// sidepanel post-call card, notification click-through). The stored
// `callUrl` is deliberately ignored — it may be legacy or fabricated —
// and rebuilt from the real call id only, so a saved-only call keeps its
// link while an unconfirmed result links nowhere but the calls list.
//   state: "analysis-ready" | "saved" | "unconfirmed"
export function resolveCallPresentation(call, origin = getCachedAppOrigin()) {
  const { callId, callUrl, analysisAvailable } = resolveFinalizeCall(call, origin);
  return {
    callId,
    callUrl,
    analysisAvailable,
    state: !callId ? "unconfirmed" : analysisAvailable ? "analysis-ready" : "saved",
  };
}

export function buildManualUploadInstructions(callUrl = "") {
  const where = callUrl ? ` at ${callUrl}` : " in the Gauge dashboard";
  return (
    `Manual fallback: download the captured audio and upload it${where}.`
  );
}

// --- Microphone Permission Gateway Helpers ---
export function openPermissionTab() {
  const c = getChrome();
  const url = c?.runtime?.getURL ? c.runtime.getURL("permission.html") : "permission.html";
  if (c?.tabs?.create) {
    c.tabs.create({ url });
  } else if (typeof window !== "undefined") {
    window.open(url, "_blank");
  }
}

export async function isMicPermissionGranted() {
  const c = getChrome();
  try {
    if (typeof navigator !== "undefined" && navigator?.permissions?.query) {
      const status = await navigator.permissions.query({ name: "microphone" });
      if (status?.state === "granted") return true;
    }
  } catch {}
  if (c?.storage?.local?.get) {
    try {
      const stored = await new Promise((res) => c.storage.local.get({ micPermissionGranted: false }, res));
      if (stored?.micPermissionGranted) return true;
    } catch {}
  }
  return false;
}
