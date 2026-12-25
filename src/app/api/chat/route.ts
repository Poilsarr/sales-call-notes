import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { auth } from "@clerk/nextjs/server";
import { createOpenAIClient } from "@/lib/openai-client";
import { KnowledgeGraphService } from "@/services/ai/knowledge-graph";
import { rateLimit } from "@/lib/rate-limit";
import { getUserByClerkId } from "@/lib/get-user";
import { getPlan, hasFeature } from "@/lib/plans";
import { getByokKeys } from "@/lib/byok-resolver";
import { getSecret } from "@/lib/secrets";

export async function POST(req: NextRequest) {
  try {
    const { userId: sessionUserId } = await auth();
    if (!sessionUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(sessionUserId);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    if (!hasFeature(getPlan((user.plan || "free").toLowerCase()), "ai_chat")) {
      return NextResponse.json(
        { error: "AI chat is a Pro plan feature", code: "PLAN_REQUIRED" },
        { status: 403 },
      );
    }

    const rl = await rateLimit({ key: `chat:${sessionUserId}`, limit: 20, windowSec: 60 });
    if (!rl.success) {
      return NextResponse.json({ error: "Too many requests. Try again shortly." }, { status: 429 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const query = (body as { query?: unknown } | null)?.query;

    if (!query) {
      return NextResponse.json({ error: "query required" }, { status: 400 });
    }
    if (typeof query !== "string" || query.length > 2000) {
      return NextResponse.json({ error: "query must be a string of at most 2000 characters" }, { status: 400 });
    }

    const userId = user.id;
    const byok = await getByokKeys(user.id);
    const openaiKey = byok.openaiKey || getSecret("OPENAI_API_KEY");
    const groqKey = byok.groqKey || getSecret("GROQ_API_KEY");
    if (!openaiKey && !groqKey) {
      return NextResponse.json(
        { error: "AI chat requires an OpenAI or Groq API key. Add one in Settings → API Keys or server env vars." },
        { status: 503 },
      );
    }

    const kg = new KnowledgeGraphService();

    // ponytail: RAG retrieval — embed the query, fetch top-5 similar calls
    // for THIS user instead of sending the entire history to the LLM.
    // Falls back to the 5 most recent calls if embeddings aren't indexed
    // yet (e.g. calls uploaded before indexing existed) or embedding fails.
    let retrieved: { id: string; filename: string; title: string | null; summary: string | null; transcript: string | null }[] = [];
    if (openaiKey) {
      try {
        retrieved = await kg.searchByQuery(query, userId, 5, byok.openaiKey, true);
      } catch (err) {
        console.error("RAG retrieval failed, falling back to recent calls:", err);
      }
    }

    if (retrieved.length === 0) {
      const recent = await prisma.call.findMany({
        where: user.teamId
          ? {
              OR: [
                { userId },
                { teamId: user.teamId, sharedWithTeam: true },
              ],
            }
          : { userId },
        select: { id: true, filename: true, title: true, summary: true, transcript: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 5,
      });
      retrieved = recent;
    }

    const openai = openaiKey
      ? createOpenAIClient({ apiKey: openaiKey })
      : createOpenAIClient({ apiKey: groqKey, baseURL: "https://api.groq.com/openai/v1" });
    const model = openaiKey ? "gpt-4o-mini" : "openai/gpt-oss-120b";

    const callContext = retrieved.map(c => ({
      title: c.title,
      filename: c.filename,
      summary: c.summary,
      transcript: c.transcript?.slice(0, 3000),
    }));

    const prompt = `
You are a sales call analyst assistant. Answer the user's question based on their meeting history.
Be specific. Reference exact call names and dates. If the answer isn't in the data, say so.

User question: "${query}"

Meeting history (${retrieved.length} calls retrieved by relevance):
${JSON.stringify(callContext, null, 2)}

Respond concisely in plain text.`;

    const completion = await openai.chat.completions.create({
      model,
      messages: [
        { role: "system", content: "You analyze sales call transcripts and answer questions about meeting content. Be specific and reference actual calls." },
        { role: "user", content: prompt },
      ],
      temperature: 0.3,
    });

    const answer = completion.choices[0]?.message?.content || "I couldn't find an answer based on the available meeting data.";

    return NextResponse.json({
      answer,
      relevantCalls: retrieved.map(c => ({
        id: c.id,
        filename: c.filename,
        title: c.title,
        displayName: c.title || c.filename,
        date: (c as any).createdAt ? new Date((c as any).createdAt).toISOString() : c.id,
        summary: c.summary,
      })),
      totalCallsSearched: retrieved.length,
    });
  } catch (error) {
    console.error("Chat query failed:", error);
    return NextResponse.json({ error: "Chat query failed" }, { status: 500 });
  }
}
