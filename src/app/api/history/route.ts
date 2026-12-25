
import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auth } from '@clerk/nextjs/server';
import { getUserByClerkId } from '@/lib/get-user';
import { PLANS, PlanTier, getPlan } from '@/lib/plans';
import { enforceCallRetention, estimateDurationSecondsFromTranscript } from '@/services/call-retention';
import { CallQuotaExceeded, createMeteredCall } from '@/services/call-quota';

export async function GET(req: Request) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(clerkUserId);

    const url = new URL(req.url);
    const rawQuery = (url.searchParams.get('q') || '').trim().slice(0, 100);
    const query = rawQuery.replace(/[%_\\]/g, ' ');

    const baseWhere = user.teamId
      ? {
          OR: [
            { userId: user.id },
            { teamId: user.teamId, sharedWithTeam: true },
          ],
        }
      : { userId: user.id };

    // ponytail: hide soft-archived calls from the owner's own list.
    // Team-shared calls are never archived (team plan = unlimited).
    const whereBase = user.teamId
      ? baseWhere
      : { ...baseWhere, archived: false };

    const textFilter = query
      ? {
          OR: [
            { filename: { contains: query, mode: 'insensitive' as const } },
            { title: { contains: query, mode: 'insensitive' as const } },
            { transcript: { contains: query, mode: 'insensitive' as const } },
            { summary: { contains: query, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const where = textFilter
      ? { AND: [whereBase, textFilter] }
      : whereBase;

    // Bounded pagination (default first page of 25) + field selection:
    // the list view never needs full transcripts or relation payloads.
    const take = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get('take') || '25', 10) || 25));
    const skip = Math.min(10000, Math.max(0, Number.parseInt(url.searchParams.get('skip') || '0', 10) || 0));

    const [calls, total] = await Promise.all([
      prisma.call.findMany({
        where,
        select: {
          id: true,
          userId: true,
          filename: true,
          title: true,
          language: true,
          summary: true,
          healthScore: true,
          sentiment: true,
          createdAt: true,
          sharedWithTeam: true,
          actionItems: { select: { task: true, owner: true, due: true, timestamp: true } },
          decisions: { select: { content: true } },
          nextSteps: { select: { step: true, date: true } },
          assignee: { select: { name: true } },
          user: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take,
        skip,
      }),
      prisma.call.count({ where }),
    ]);

    const normalized = calls.map(c => ({
      id: c.id,
      userId: c.userId,
      filename: c.filename,
      title: c.title,
      displayName: c.title || c.filename,
      language: c.language,
      summary: c.summary,
      healthScore: c.healthScore,
      sentiment: c.sentiment,
      createdAt: c.createdAt,
      sharedWithTeam: c.sharedWithTeam,
      ownerName: c.user?.name || null,
      assigneeName: c.assignee?.name || null,
      actionItems: c.actionItems.map(a => ({ task: a.task, owner: a.owner, due: a.due, timestamp: a.timestamp })),
      keyDecisions: c.decisions.map(d => d.content),
      nextSteps: c.nextSteps.map(n => ({ step: n.step, date: n.date })),
    }));

    // ponytail: include plan retention metadata so the calls list can show
    // "X of Y kept" and prompt upgrade when at the free-plan cap.
    const plan = (user.plan?.toLowerCase() as PlanTier) || "free";
    const limit = PLANS[plan]?.uploadLimit ?? 5;
    const visibleCount = await prisma.call.count({
      where: user.teamId ? { userId: user.id } : { userId: user.id, archived: false },
    });

    return NextResponse.json({
      calls: normalized,
      plan,
      callLimit: limit,
      visibleCount,
      total,
      hasMore: skip + normalized.length < total,
      take,
      skip,
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to fetch history" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(clerkUserId);

    const body = await req.json();
    const { filename, transcript, summary, healthScore, duration } = body;

    if (!filename) {
      return NextResponse.json({ error: "filename required" }, { status: 400 });
    }

    // Persist a client-supplied positive duration when present;
    // otherwise estimate from transcript words (2.5 w/s) so manually
    // saved calls still count toward monthly minutes. Never hard-block
    // on call count (D-QUOTA B) — retention sweeps after creation.
    const persistedDuration =
      typeof duration === "number" && Number.isFinite(duration) && duration > 0
        ? Math.round(duration)
        : estimateDurationSecondsFromTranscript(typeof transcript === "string" ? transcript : "");

    const plan = getPlan(user.plan ?? "free");
    const call = await createMeteredCall(plan, {
      userId: user.id,
      teamId: user.teamId,
      sharedWithTeam: Boolean(user.teamId),
      filename,
      transcript: transcript || "",
      summary: summary || "",
      healthScore: healthScore || null,
      duration: persistedDuration,
    });

    try {
      await enforceCallRetention(user.id, plan.tier);
    } catch (retentionErr) {
      console.warn("Call retention enforcement failed (non-fatal):", retentionErr);
    }

    return NextResponse.json(call, { status: 201 });
  } catch (error) {
    if (error instanceof CallQuotaExceeded) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 429 });
    }
    return NextResponse.json({ error: "Failed to save call" }, { status: 500 });
  }
}
