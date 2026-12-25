import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { AnalysisService } from "@/services/ai/analysis";
import { getSecret } from "@/lib/secrets";
import { getTeamVocabulary, MAX_PROMPT_ENTRIES } from "@/lib/team-vocabulary";
import { getUserByClerkId } from "@/lib/get-user";
import { canAccessCall } from "@/lib/call-access";
import { getByokKeys } from "@/lib/byok-resolver";
import { rateLimit } from "@/lib/rate-limit";

const SummarizeSchema = z.object({
  transcript: z.string().trim().min(1, "No transcript").max(200_000, "Transcript too long"),
  callId: z.string().min(1).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const rl = await rateLimit({ key: `summarize:${clerkUserId}`, limit: 20, windowSec: 60 });
    if (!rl.success) {
      return NextResponse.json({ error: "Too many requests. Try again shortly." }, { status: 429 });
    }

    const user = await getUserByClerkId(clerkUserId);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = SummarizeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid request body" },
        { status: 400 },
      );
    }

    const { transcript, callId } = parsed.data;

    if (callId) {
      const call = await prisma.call.findUnique({
        where: { id: callId },
        select: { id: true, userId: true, teamId: true, sharedWithTeam: true },
      });
      if (!call) {
        return NextResponse.json({ error: "Call not found" }, { status: 404 });
      }
      if (!canAccessCall({ id: user.id, teamId: user.teamId, teamRole: user.teamRole }, call)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const byok = await getByokKeys(user.id);
    if (!getSecret("OPENAI_API_KEY") && !getSecret("GROQ_API_KEY") && !byok.openaiKey && !byok.groqKey) {
      return NextResponse.json(
        { error: "Analysis requires an AI API key. Set OPENAI_API_KEY or GROQ_API_KEY or configure BYOK in Settings." },
        { status: 503 },
      );
    }

    const vocabulary = user.teamId
      ? await getTeamVocabulary(user.teamId, MAX_PROMPT_ENTRIES)
      : [];

    const analysisService = new AnalysisService(byok);
    const analysis = await analysisService.analyze(transcript, undefined, undefined, vocabulary);

    return NextResponse.json({
      summary: analysis.executiveSummary || "",
      actionItems: (analysis.actionItems ?? []).map((item: any) => ({
        task: item.task || "",
        owner: item.owner || "",
        due: item.due || null,
      })),
      keyDecisions: (analysis.commitments ?? []).map((d: any) =>
        typeof d === "string" ? d : d.what || ""
      ),
      nextSteps: (analysis.nextSteps ?? []).map((s: any) => ({
        step: s.step || "",
        date: s.date || null,
      })),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.startsWith("ANALYSIS_PARSE_FAILED")) {
      return NextResponse.json(
        { error: "AI analysis returned invalid JSON; summary unavailable." },
        { status: 502 },
      );
    }
    console.error("Summarization error:", error);
    return NextResponse.json(
      { error: "Summarization failed" },
      { status: 500 },
    );
  }
}
