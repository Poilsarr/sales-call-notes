import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { verifyRecallSignature, fetchRecallTranscript } from "@/services/recall";
import { AnalysisService } from "@/services/ai/analysis";

/**
 * POST /api/webhooks/recall — public Recall bot webhook.
 *
 * Auth is verified inside the route via verifyRecallSignature (HMAC-SHA256
 * with RECALL_WEBHOOK_SECRET). The path is also listed in middleware
 * isPublicApi so Clerk middleware never 401s it first.
 *
 * Body shapes tolerated:
 *   { event, botId | recallBotId | bot_id, transcriptUrl | transcript_url, data: {...} }
 *
 * ROCKSOLID honesty rules (previously every non-failure event defaulted to
 * "done" with no Call behind it):
 *  - A bot becomes "done" ONLY after a transcript was fetched and a real
 *    Call row was created. Analysis failure still creates the Call
 *    (analysisAvailable:false) — import success, analysis degraded.
 *  - Fetch/parse/create failure leaves the bot NOT done: status stays
 *    "pending" (an existing BotSession status value) with the error recorded
 *    on the row and logged with the bot id, so the failure is visible to
 *    operators instead of being marked complete.
 *  - Unknown events never default to "done"; without a transcriptUrl they
 *    are logged and ignored.
 *  - BotSession has no callId field (no migrations in this phase), so the
 *    Call carries tags=`recall-bot:<botSessionId>` as the link back, and
 *    that tag doubles as the idempotency key against webhook redelivery.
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

function pickRecallBotId(body: Record<string, unknown>): string | null {
  const data = (body.data as Record<string, unknown> | undefined) ?? {};
  const candidates = [
    body.recallBotId,
    body.botId,
    body.bot_id,
    data.recallBotId,
    data.botId,
    data.bot_id,
    data.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return null;
}

function pickTranscriptUrl(body: Record<string, unknown>): string | null {
  const data = (body.data as Record<string, unknown> | undefined) ?? {};
  const candidates = [body.transcriptUrl, body.transcript_url, data.transcriptUrl, data.transcript_url];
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
};

export async function POST(req: Request) {
  const rawBody = await req.text().catch(() => "");
  const signature = pickSignature(req);

  if (!verifyRecallSignature(rawBody, signature)) {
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
      : typeof body.type === "string"
        ? body.type
        : "";
  const recallBotId = pickRecallBotId(body);
  const transcriptUrl = pickTranscriptUrl(body);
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
  if (kind === "unknown" && !effectiveTranscriptUrl) {
    console.warn(`${logTag} bot session ${sessionId} unknown event with no transcriptUrl — leaving status unchanged`);
    return NextResponse.json({ received: true, imported: false, callId: null, analysisAvailable: false });
  }

  // Completed event (or any event carrying a transcriptUrl): import.
  // Idempotency — a redelivered webhook for an already-imported bot must
  // not create a second Call or re-emit.
  const linkTag = `recall-bot:${sessionId}`;
  if (callStore?.findFirst) {
    const existing = await callStore
      .findFirst({
        where: { userId: session.userId as string, tags: linkTag },
        select: { id: true, summary: true },
      })
      .catch((error: unknown) => {
        console.error(`${logTag} existing-call lookup failed`, error);
        return undefined;
      });
    if (existing === undefined) {
      return NextResponse.json({ error: "Could not verify existing call" }, { status: 503 });
    }
    if (existing) {
      if (session.status !== "done") {
        await updateBot({ status: "done", transcriptUrl: effectiveTranscriptUrl ?? undefined, error: null });
      }
      const analysisAvailable = typeof existing.summary === "string" && Boolean(existing.summary.trim());
      return NextResponse.json({
        received: true,
        imported: true,
        callId: existing.id as string,
        analysisAvailable,
        ...(analysisAvailable ? {} : { analysisDegraded: true }),
      });
    }
  }

  try {
    if (!effectiveTranscriptUrl) {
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

    const transcriptText = await fetchRecallTranscript(effectiveTranscriptUrl);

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

    const call = await callStore.create({
      data: {
        userId,
        teamId,
        sharedWithTeam: Boolean(teamId),
        filename: title || "Recall meeting",
        title,
        transcript: transcriptText,
        language: "en",
        summary: analysisAvailable ? analysisResult?.executiveSummary || null : null,
        healthScore:
          analysisAvailable && Number.isFinite(analysisResult?.salesScorecard?.overallScore)
            ? analysisResult!.salesScorecard.overallScore
            : null,
        source: "recall",
        tags: linkTag,
        actionItems: actionItems.length > 0 ? { create: actionItems } : undefined,
        decisions: decisions.length > 0 ? { create: decisions } : undefined,
        nextSteps: nextSteps.length > 0 ? { create: nextSteps } : undefined,
      },
    });

    // Only now — with a real Call persisted — may the bot be done.
    await updateBot({ status: "done", transcriptUrl: effectiveTranscriptUrl, error: null });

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
    // the failure is operator-visible, and logged with the bot id. Ack the
    // webhook (200) — a redelivery can re-attempt the import since the bot
    // is not done and no Call exists yet.
    const msg = String(importErr?.message || importErr).slice(0, 500);
    console.error(`${logTag} bot session ${sessionId} transcript import failed (bot NOT done): ${msg}`);
    await updateBot({
      status: "pending",
      ...(effectiveTranscriptUrl ? { transcriptUrl: effectiveTranscriptUrl } : {}),
      error: msg,
    });
    return NextResponse.json({
      received: true,
      imported: false,
      callId: null,
      analysisAvailable: false,
      ...(msg ? { error: msg } : {}),
    });
  }
}
