import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { writeFile, unlink } from "fs/promises";
import path from "path";
import { spawn } from "child_process";
import { detectAudioType } from "@/lib/audio-types";
import { getSecret } from "@/lib/secrets";
import { captureApiError } from "@/lib/sentry";
import { isQuotaError, quotaErrorResponse, captureQuotaEvent } from "@/lib/quota-guard";
import { resolveRequestUser } from "@/lib/resolve-request-user";
import {
  EXTENSION_MAX_TRANSCRIPT_CHARS,
  clampTranscriptText,
  isValidExtensionSource,
  sanitizeExtensionTitle,
  sanitizeSessionId,
} from "@/lib/extension-upload";
import prisma from "@/lib/prisma";
import { AnalysisService } from "@/services/ai/analysis";
import { getByokKeys } from "@/lib/byok-resolver";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const resolved = await resolveRequestUser(req, 'POST');
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      {
        status: resolved.status,
        ...(resolved.retryAfterSec
          ? { headers: { 'Retry-After': String(resolved.retryAfterSec) } }
          : {}),
      },
    );
  }

  let tempFilePath: string | null = null;

  try {
    const formData = await req.formData();
    const audioFile = formData.get("audio") as File | null;
    const transcriptField = formData.get("transcript");
    const sourceField = formData.get("source");
    const sessionIdField = formData.get("sessionId");
    const meetingTitleField = formData.get("meetingTitle");

    const providedTranscript = typeof transcriptField === "string"
      ? clampTranscriptText(transcriptField)
      : "";

    if (!audioFile && !providedTranscript) {
      return NextResponse.json(
        { error: "No audio file or transcript provided" },
        { status: 400 },
      );
    }

    if (!audioFile && providedTranscript) {
      // ROCKSOLID captions path: persist a REAL Call and run the real
      // analysis service. Previously this returned the transcript with no
      // Call at all and the extension fabricated callId=sessionId +
      // "Analysis Ready". Contract (additive): {callId, analysisAvailable,
      // analysisDegraded?, diarization, crmErrors} alongside the legacy
      // {transcript, source, sessionId, meetingTitle, length, maxLength}.
      // Analysis failure is honest partial success: the Call persists with
      // the transcript and analysisAvailable:false — never fake success.
      const source = isValidExtensionSource(typeof sourceField === "string" ? sourceField : null)
        ? (sourceField as string)
        : "web";
      const sessionId = sanitizeSessionId(typeof sessionIdField === "string" ? sessionIdField : "");
      const meetingTitle = sanitizeExtensionTitle(typeof meetingTitleField === "string" ? meetingTitleField : "");
      const user = resolved.user;

      // ROCKSOLID 1.2 caption-session dedupe: retry identity is scoped to
      // the authenticated DB user + extension session. DB uniqueness on
      // Call.captionSessionKey (nullable; many NULLs allowed) makes
      // concurrent deliveries converge on a single Call. Sessionless
      // requests (empty sessionId) keep the previous no-dedupe behavior.
      const captionSessionKey = sessionId ? `${user.id}:${sessionId}` : null;
      const isUniqueViolation = (err: unknown): boolean => {
        const e = err as { code?: unknown; message?: unknown } | null;
        if (e?.code === "P2002") return true;
        const msg = typeof e?.message === "string" ? e.message : "";
        return msg.includes("P2002") || /unique constraint/i.test(msg);
      };
      const existingCallResponse = (existing: {
        id: string;
        transcript?: string | null;
        source?: string | null;
        title?: string | null;
        summary?: string | null;
      }) => {
        const transcript = existing.transcript ?? providedTranscript;
        const existingAnalysisAvailable = existing.summary != null;
        return NextResponse.json({
          transcript,
          source: existing.source ?? source,
          sessionId,
          meetingTitle: existing.title ?? meetingTitle,
          length: transcript.length,
          maxLength: EXTENSION_MAX_TRANSCRIPT_CHARS,
          callId: existing.id,
          analysisAvailable: existingAnalysisAvailable,
          ...(existingAnalysisAvailable ? {} : { analysisDegraded: true }),
          diarization: "fallback",
          crmErrors: [] as string[],
        });
      };

      if (captionSessionKey) {
        const existingByKey = await prisma.call.findUnique({
          where: { captionSessionKey },
        });
        if (existingByKey) {
          return existingCallResponse(existingByKey);
        }
        // Legacy rows (pre-captionSessionKey) carry only tags=sessionId.
        const legacy = await prisma.call.findFirst({
          where: { userId: user.id, tags: sessionId },
          orderBy: { createdAt: "asc" },
        });
        if (legacy) {
          let healedRow = legacy;
          try {
            healedRow = await prisma.call.update({
              where: { id: legacy.id },
              data: { captionSessionKey },
            });
          } catch (healErr) {
            if (isUniqueViolation(healErr)) {
              // Concurrent delivery already healed/created the keyed row.
              try {
                const winner = await prisma.call.findUnique({
                  where: { captionSessionKey },
                });
                if (winner) return existingCallResponse(winner);
              } catch {
                // Ignore refetch failure; fall through to the legacy row.
              }
            }
            // Non-race heal failure: still return the legacy row, never duplicate.
            healedRow = legacy;
          }
          return existingCallResponse(healedRow);
        }
      }

      let analysisResult: Awaited<ReturnType<AnalysisService["analyze"]>> | null = null;
      let analysisAvailable = false;
      try {
        let byok: Awaited<ReturnType<typeof getByokKeys>> | undefined;
        try {
          byok = await getByokKeys(user.id);
        } catch {
          byok = undefined; // fall back to shared keys; analysis may still work
        }
        analysisResult = await new AnalysisService(byok ?? {}).analyze(providedTranscript);
        analysisAvailable = true;
      } catch (analysisErr: any) {
        console.warn(
          `Captions analysis degraded for user ${user.id} session ${sessionId || "-"}: ${String(analysisErr?.message || analysisErr).slice(0, 200)}`
        );
        analysisResult = null;
        analysisAvailable = false;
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

      let call;
      try {
        call = await prisma.call.create({
          data: {
            userId: user.id,
            teamId: user.teamId ?? null,
            sharedWithTeam: Boolean(user.teamId),
            filename: meetingTitle || (sessionId ? `extension-${sessionId}` : "extension-meeting"),
            title: meetingTitle || null,
            transcript: providedTranscript,
            language: "en",
            summary: analysisAvailable ? analysisResult?.executiveSummary || null : null,
            healthScore:
              analysisAvailable && Number.isFinite(analysisResult?.salesScorecard?.overallScore)
                ? analysisResult!.salesScorecard.overallScore
                : null,
            source,
            tags: sessionId || null,
            captionSessionKey,
            actionItems: actionItems.length > 0 ? { create: actionItems } : undefined,
            decisions: decisions.length > 0 ? { create: decisions } : undefined,
            nextSteps: nextSteps.length > 0 ? { create: nextSteps } : undefined,
          },
        });
      } catch (createErr) {
        if (captionSessionKey && isUniqueViolation(createErr)) {
          // Concurrent delivery won the unique-key race; converge on its Call.
          const winner = await prisma.call.findUnique({
            where: { captionSessionKey },
          });
          if (winner) return existingCallResponse(winner);
        }
        throw createErr;
      }

      return NextResponse.json({
        transcript: providedTranscript,
        source,
        sessionId,
        meetingTitle,
        length: providedTranscript.length,
        maxLength: EXTENSION_MAX_TRANSCRIPT_CHARS,
        callId: call.id,
        analysisAvailable,
        ...(analysisAvailable ? {} : { analysisDegraded: true }),
        diarization: "fallback",
        crmErrors: [] as string[],
      });
    }

    if (!audioFile) {
      return NextResponse.json({ error: "No audio file" }, { status: 400 });
    }

    const arrayBuffer = await audioFile.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const type = detectAudioType(buffer);
    const allowedMimeTypes = ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/flac', 'audio/mp4', 'audio/aac'];
    if (!type || !allowedMimeTypes.includes(type.mime)) {
      return NextResponse.json({ error: 'Invalid audio file format. Please upload a valid audio file.' }, { status: 400 });
    }

    const tempDir = getSecret("TEMP") || "/tmp";
    const origExt = audioFile.name.split(".").pop()?.toLowerCase() || '';
    const safeExt = ['wav', 'mp3', 'm4a', 'ogg', 'webm', 'flac'].includes(origExt) ? origExt : 'wav';
    const audioPath = path.join(tempDir, `audio_${Date.now()}.${safeExt}`);
    tempFilePath = audioPath;
    await writeFile(audioPath, buffer);

    const transcript = await new Promise<string>((resolve, reject) => {
      const python = spawn("python3", ["-c", `
import sys
sys.path.insert(0, "")
try:
    import whisper
    model = whisper.load_model("base")
    result = model.transcribe(sys.argv[1])
    print(result["text"])
except ImportError:
    print("WHISPER_NOT_INSTALLED")
    sys.exit(2)
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
    sys.exit(1)
`, audioPath]);

      let output = "";
      let error = "";

      python.stdout.on("data", (data: Buffer) => { output += data.toString(); });
      python.stderr.on("data", (data: Buffer) => { error += data.toString(); });
      // ROCKSOLID: on serverless there is no python3/whisper — spawn fails
      // via the "error" event. Surface an explicit error instead of an
      // unhandled event leaving the request hanging/silent.
      python.on("error", (spawnErr: Error) => {
        reject(new Error(`WHISPER_UNAVAILABLE: local whisper (python3) is not available in this environment — ${spawnErr.message}`));
      });
      python.on("close", (code) => {
        if (code === 0) {
          resolve(output.trim());
        } else if (code === 2 || output.includes("WHISPER_NOT_INSTALLED")) {
          reject(new Error("Whisper not installed. Install with: pip install whisper openai-whisper"));
        } else {
          reject(new Error(error || "Whisper transcription failed"));
        }
      });
    });

    return NextResponse.json({
      transcript,
      callId: null,
      analysisAvailable: false,
      diarization: "fallback" as const,
      crmErrors: [] as string[],
    });
  } catch (error) {
    if (isQuotaError(error)) {
      captureQuotaEvent(error, "transcribe");
      return quotaErrorResponse();
    }
    captureApiError("/api/transcribe", error, { method: "POST" });
    return NextResponse.json(
      { error: "Transcription failed", details: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  } finally {
    if (tempFilePath) {
      try { await unlink(tempFilePath); } catch { /* ignore */ }
    }
  }
}
