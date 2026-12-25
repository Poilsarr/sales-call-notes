import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  verifyRecallSignature,
  verifySvixSignature,
  fetchRecallTranscript,
  fetchRecallTranscriptFromApi,
} from "@/services/recall";
import { AnalysisService } from "@/services/ai/analysis";
import { getPlan } from "@/lib/plans";
import {
  enforceCallRetention,
  estimateDurationSecondsFromTranscript,
} from "@/services/call-retention";

/**
 * POST /api/webhooks/recall — public Recall bot webhook.
 *
 * Auth is verified inside the route: Svix signature (`svix-id`,
 * `svix-timestamp`, `svix-signature`) when those headers are present, else
 * the legacy HMAC-SHA256 `x-recall-signature` over the raw body. Both use
 * RECALL_WEBHOOK_SECRET. The path is also listed in middleware isPublicApi
 * so Clerk middleware never 401s it first.
 *
 * Body shapes tolerated (legacy custom senders + native Recall deliveries):
 *   { event | event_type | type, botId | recallBotId | bot_id | data.bot.id,
 *     transcriptUrl | transcript_url | data.transcript.id |
 *     data.transcript_id, data: {...} }
 * When no transcriptUrl is present but a transcript/bot artifact id is and
 * RECALL_API_KEY is set, the transcript is retrieved from the Recall API.
 *
 * ROCKSOLID honesty rules (previously every non-failure event defaulted to
 * "done" with no Call behind it):
 *  - A bot becomes "done" ONLY after a transcript was fetched and a real
 *    Call row was created. Analysis failure still creates the Call
 *    (analysisAvailable:false) — import success, analysis degraded.
 *  - Fetch/parse/create failure leaves the bot NOT done: status stays
 *    "pending" (an existing BotSession status value) with the error recorded
 *    on the row and logged with the bot id, and answers 503 so Svix
 *    redelivers instead of suppressing retries.
 *  - Unknown events never default to "done"; without a transcript source
 *    they are logged and ignored.
 *  - Recall idempotency: Call.recallBotSessionId (nullable @unique) keys on
 *    the BotSession id; legacy rows found by tags=`recall-bot:<sessionId>`
 *    are healed, and concurrent creates converge via P2002 refetch.
 *  - emitMeetingReady fires only after the bot is genuinely done.
 */

function pickSignature(req: Request): string | null {
  const h = req.headers;
  return (
    h.get("x-recall-signature") ??
    h.get("x-signature") ??
    h.get("recall-signature") ??
    h.get("x-webhook-signature")
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pickRecallBotId(body: Record<string, unknown>): string | null {
  const data = asRecord(body.data);
  const dataBot = asRecord(data.bot);
  const candidates = [
    body.recallBotId,
    body.botId,
    body.bot_id,
    data.recallBotId,
    data.botId,
    data.bot_id,
    dataBot.id,
    data.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return null;
}

function pickTranscriptUrl(body: Record<string, unknown>): string | null {
  const data = asRecord(body.data);
  const candidates = [body.transcriptUrl, body.transcript_url, data.transcriptUrl, data.transcript_url];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return null;
}

function pickTranscriptId(body: Record<string, unknown>): string | null {
  const data = asRecord(body.data);
  const dataTranscript = asRecord(data.transcript);
  const candidates = [
    body.transcriptId,
    body.transcript_id,
    data.transcriptId,
    data.transcript_id,
    dataTranscript.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return null;
}

type EventKind = "failed" | "completed" | "unknown";

function classifyEvent(event: string): EventKind {
  const e = event.toLowerCase();
  if (/fail|error|cancel/.test(e)) return "failed";
  if (/done|complete|transcript|ready|finish/.test(e)) return "completed";
  return "unknown";
}

type BotStore = {
  findFirst: (args: unknown) => Promise<Record<string, unknown> | null>;
  update: (args: unknown) => Promise<Record<string, unknown>>;
};

type CallStore = {
  create: (args: unknown) => Promise<Record<string, unknown>>;
  findFirst?: (args: unknown) => Promise<Record<string, unknown> | null>;
  findUnique?: (args: unknown) => Promise<Record<string, unknown> | null>;
  update?: (args: unknown) => Promise<Record<string, unknown>>;
};

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (e?.code === "P2002") return true;
  const msg = typeof e?.message === "string" ? e.message : "";
  return msg.includes("P2002") || /unique constraint/i.test(msg);
}

// BotSession has no callId field, so the Call's recallBotSessionId (plus the
// legacy tags=`recall-bot:<sessionId>` link) is the idempotency key. Redelivery
// returns the existing Call and its actual analysis state — never a second row.
function existingCallResponse(row: Record<string, unknown>) {
  const analysisAvailable = typeof row.summary === "string" && Boolean(row.summary.trim());
  return NextResponse.json({
    received: true,
    imported: true,
    callId: row.id as string,
    analysisAvailable,
    ...(analysisAvailable ? {} : { analysisDegraded: true }),
  });
}

export async function POST(req: Request) {
  const rawBody = await req.text().catch(() => "");
  const svixId = req.headers.get("svix-id");
  const svixTimestamp = req.headers.get("svix-timestamp");
  const svixSignature = req.headers.get("svix-signature");
  const hasSvixHeaders = Boolean(svixId || svixTimestamp || svixSignature);
  const signatureValid = hasSvixHeaders
    ? verifySvixSignature(rawBody, {
        id: svixId,
        timestamp: svixTimestamp,
        signature: svixSignature,
      })
    : verifyRecallSignature(rawBody, pickSignature(req));

  if (!signatureValid) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const event =
    typeof body.event === "string"
      ? body.event
      : typeof body.event_type === "string"
        ? body.event_type
        : typeof body.type === "string"
          ? body.type
          : "";
  const recallBotId = pickRecallBotId(body);
  const transcriptUrl = pickTranscriptUrl(body);
  const transcriptId = pickTranscriptId(body);
  const kind = classifyEvent(event);
  const logTag = `[recall-webhook] bot=${recallBotId ?? "-"} event=${event || "-"}`;

  const store = (prisma as unknown as Record<string, unknown>).botSession as BotStore | undefined;
  const callStore = (prisma as unknown as Record<string, unknown>).call as CallStore | undefined;

  let session: Record<string, unknown> | null = null;
  if (store && recallBotId) {
    try {
      session = await store.findFirst({ where: { recallBotId } });
    } catch (e: any) {
      console.error(`${logTag} bot session lookup failed: ${String(e?.message || e).slice(0, 300)}`);
      session = null;
    }
  } else if (recallBotId) {
    console.warn(`${logTag} no botSession delegate available`);
  }

  if (!session) {
    // Validly signed but unknown bot: ack (no retry will fix an unknown id)
    // and log visibly with the bot id.
    console.warn(`${logTag} no matching BotSession — ignoring`);
    return NextResponse.json({ received: true, imported: false, callId: null, analysisAvailable: false });
  }

  const sessionId = session.id as string;
  const effectiveTranscriptUrl =
    transcriptUrl ?? (typeof session.transcriptUrl === "string" ? (session.transcriptUrl as string) : null);

  const updateBot = async (data: Record<string, unknown>) => {
    if (!store) return null;
    try {
      return await store.update({ where: { id: sessionId }, data });
    } catch (e: any) {
      console.error(`${logTag} bot ${sessionId} update failed: ${String(e?.message || e).slice(0, 300)}`);
      return null;
    }
  };

  // Explicit provider failure → failed, never done, no meeting-ready emit.
  if (kind === "failed") {
    await updateBot({
      status: "failed",
      ...(effectiveTranscriptUrl ? { transcriptUrl: effectiveTranscriptUrl } : {}),
      error: event.slice(0, 500) || "recall_failed",
    });
    console.error(`${logTag} bot session ${sessionId} marked failed`);
    return NextResponse.json({ received: true, imported: false, callId: null, analysisAvailable: false });
  }

  // Unknown event with nothing to import: log and leave status untouched.
  // (The old default-to-"done" mapping is gone.)
  const hasNativeArtifact = Boolean(transcriptId && process.env.RECALL_API_KEY);
  if (kind === "unknown" && !effectiveTranscriptUrl && !hasNativeArtifact) {
    console.warn(`${logTag} bot session ${sessionId} unknown event with no transcriptUrl — leaving status unchanged`);
    return NextResponse.json({ received: true, imported: false, callId: null, analysisAvailable: false });
  }

  // Completed event (or any event carrying a transcript source): import.
  // Idempotency — a redelivered webhook for an already-imported bot must
  // not create a second Call or re-emit. Primary key is
  // Call.recallBotSessionId (unique); legacy rows only carry the link tag.
  const linkTag = `recall-bot:${sessionId}`;
  const botLookupSelect = { id: true, summary: true };
  let existing: Record<string, unknown> | null = null;

  if (callStore?.findUnique) {
    try {
      existing = await callStore.findUnique({
        where: { recallBotSessionId: sessionId },
        select: botLookupSelect,
      });
    } catch (error: unknown) {
      console.error(`${logTag} existing-call lookup failed`, error);
      return NextResponse.json({ error: "Could not verify existing call" }, { status: 503 });
    }
  }

  if (!existing && callStore?.findFirst) {
    const legacy = await callStore
      .findFirst({
        where: { userId: session.userId as string, tags: linkTag },
        select: botLookupSelect,
      })
      .catch((error: unknown) => {
        console.error(`${logTag} legacy existing-call lookup failed`, error);
        return undefined;
      });
    if (legacy === undefined) {
      return NextResponse.json({ error: "Could not verify existing call" }, { status: 503 });
    }
    if (legacy) {
      existing = legacy;
      // Heal legacy rows (pre-recallBotSessionId) onto the unique key; a
      // concurrent heal race converges on whichever row won the key.
      if (callStore.update) {
        try {
          await callStore.update({
            where: { id: legacy.id },
            data: { recallBotSessionId: sessionId },
          });
        } catch (healErr) {
          if (isUniqueViolation(healErr) && callStore.findUnique) {
            try {
              const winner = await callStore.findUnique({
                where: { recallBotSessionId: sessionId },
                select: botLookupSelect,
              });
              if (winner) existing = winner;
            } catch {
              // Ignore refetch failure; still return the legacy row.
            }
          }
        }
      }
    }
  }

  if (existing) {
    if (session.status !== "done") {
      await updateBot({ status: "done", transcriptUrl: effectiveTranscriptUrl ?? undefined, error: null });
    }
    return existingCallResponse(existing);
  }

  try {
    const canUseRecallApi = Boolean(process.env.RECALL_API_KEY && (recallBotId || transcriptId));
    if (!effectiveTranscriptUrl && !canUseRecallApi) {
      throw new Error("completed event carried no transcriptUrl");
    }
    if (!callStore?.create) {
      throw new Error("call delegate unavailable");
    }
    const userId = session.userId as string;
    const teamId = typeof session.teamId === "string" ? (session.teamId as string) : null;
    const title =
      typeof session.title === "string" && (session.title as string).length > 0
        ? (session.title as string)
        : typeof body.title === "string" && (body.title as string).length > 0
          ? (body.title as string)
          : null;

    // Prefer the explicit transcript URL; native Recall payloads only carry
    // an artifact id, so resolve it through the Recall API instead.
    const transcriptText = effectiveTranscriptUrl
      ? await fetchRecallTranscript(effectiveTranscriptUrl)
      : await fetchRecallTranscriptFromApi({ botId: recallBotId, transcriptId });

    // Minutes rule (D-QUOTA B): estimate duration from transcript word
    // count at 2.5 words/sec and persist it so billing minutes count.
    // Recall NEVER hard-blocks on minutes — webhook reliability wins: the
    // import still succeeds (200 done) even over the monthly minuteLimit,
    // unlike captions/analyze which reject. Retention still sweeps below.
    const estimatedDurationSec = estimateDurationSecondsFromTranscript(transcriptText);

    // Analysis is best-effort honest-degradation: failure still persists
    // the Call with the transcript (analysisAvailable:false), same contract
    // as the captions path. It never blocks "done" — done means imported.
    let analysisResult: Awaited<ReturnType<AnalysisService["analyze"]>> | null = null;
    let analysisAvailable = false;
    try {
      analysisResult = await new AnalysisService().analyze(transcriptText);
      analysisAvailable = true;
    } catch (analysisErr: any) {
      console.warn(
        `${logTag} analysis degraded for bot session ${sessionId}: ${String(analysisErr?.message || analysisErr).slice(0, 200)}`
      );
    }

    const actionItems = (analysisResult?.actionItems ?? []).map((item: any) => ({
      task: item.task || "",
      owner: item.owner || "",
      due: item.due || null,
      timestamp: item.timestamp ?? null,
    }));
    const decisions = (analysisResult?.commitments ?? []).map((d: any) => ({
      content: typeof d === "string" ? d : d.what || "",
    }));
    const nextSteps = (analysisResult?.nextSteps ?? []).map((s: any) => ({
      step: s.step || "",
      date: s.date || null,
    }));

    let call: Record<string, unknown>;
    try {
      call = await callStore.create({
        data: {
          userId,
          teamId,
          sharedWithTeam: Boolean(teamId),
          filename: title || "Recall meeting",
          title,
          duration: estimatedDurationSec,
          transcript: transcriptText,
          language: "en",
          summary: analysisAvailable ? analysisResult?.executiveSummary || null : null,
          healthScore:
            analysisAvailable && Number.isFinite(analysisResult?.salesScorecard?.overallScore)
              ? analysisResult!.salesScorecard.overallScore
              : null,
          source: "recall",
          tags: linkTag,
          recallBotSessionId: sessionId,
          actionItems: actionItems.length > 0 ? { create: actionItems } : undefined,
          decisions: decisions.length > 0 ? { create: decisions } : undefined,
          nextSteps: nextSteps.length > 0 ? { create: nextSteps } : undefined,
        },
      });
    } catch (createErr) {
      if (isUniqueViolation(createErr) && callStore.findUnique) {
        // Concurrent delivery won the unique-key race; converge on its Call.
        const winner = await callStore
          .findUnique({
            where: { recallBotSessionId: sessionId },
            select: botLookupSelect,
          })
          .catch(() => null);
        if (winner) {
          await updateBot({
            status: "done",
            ...(effectiveTranscriptUrl ? { transcriptUrl: effectiveTranscriptUrl } : {}),
            error: null,
          });
          return existingCallResponse(winner);
        }
      }
      throw createErr;
    }

    // Only now — with a real Call persisted — may the bot be done.
    await updateBot({
      status: "done",
      ...(effectiveTranscriptUrl ? { transcriptUrl: effectiveTranscriptUrl } : {}),
      error: null,
    });

    // Rolling retention (D-QUOTA B): sweep only on actual creation —
    // redeliveries returning the existing Call above must not re-sweep.
    // Plan is resolved from the DB user when available (session carries
    // only the DB user id); unknown users fall back to free retention.
    try {
      let planTier: ReturnType<typeof getPlan>["tier"] = "free";
      try {
        const userStore = (prisma as unknown as Record<string, unknown>).user as
          | { findUnique?: (args: unknown) => Promise<Record<string, unknown> | null> }
          | undefined;
        const owner = await userStore?.findUnique?.({
          where: { id: userId },
          select: { plan: true },
        });
        if (owner && typeof owner.plan === "string" && owner.plan) {
          planTier = getPlan(owner.plan).tier;
        }
      } catch {
        // Plan lookup is best-effort; free retention is the safe fallback.
      }
      if (typeof enforceCallRetention === "function") {
        await enforceCallRetention(userId, planTier);
      }
    } catch (retentionErr) {
      console.warn(`${logTag} call retention enforcement failed (non-fatal):`, retentionErr);
    }

    // Emit the outbox event (enqueue-only fan-out). Guarded — never crashes.
    try {
      const { emitMeetingReady } = await import("@/lib/meeting-events");
      if (teamId && userId) {
        await emitMeetingReady({
          teamId,
          userId,
          botSessionId: sessionId,
          title: title || "Meeting ready",
        }).catch(() => ({ enqueued: 0 }));
      }
    } catch {
      // dynamic import or emit failed — webhook still acks
    }

    console.log(`${logTag} bot session ${sessionId} imported as call ${String(call.id)} analysisAvailable=${analysisAvailable}`);
    return NextResponse.json({
      received: true,
      imported: true,
      callId: call.id as string,
      analysisAvailable,
      ...(analysisAvailable ? {} : { analysisDegraded: true }),
      diarization: "fallback" as const,
      crmErrors: [] as string[],
    });
  } catch (importErr: any) {
    // Fetch/parse/create failure → bot stays NOT done. "pending" is an
    // existing BotSession status value; the error is recorded on the row so
    // the failure is operator-visible, and logged with the bot id. Return
    // 503 so Svix redelivers — a retry can re-attempt the import since the
    // bot is not done and no Call exists yet.
    const msg = String(importErr?.message || importErr).slice(0, 500);
    console.error(`${logTag} bot session ${sessionId} transcript import failed (bot NOT done): ${msg}`);
    await updateBot({
      status: "pending",
      ...(effectiveTranscriptUrl ? { transcriptUrl: effectiveTranscriptUrl } : {}),
      error: msg,
    });
    return NextResponse.json(
      {
        received: true,
        imported: false,
        callId: null,
        analysisAvailable: false,
        ...(msg ? { error: msg } : {}),
      },
      { status: 503 },
    );
  }
}
