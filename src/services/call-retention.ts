import prisma from "@/lib/prisma";
import { PLANS, PlanTier } from "@/lib/plans";

/**
 * Plan-based call retention.
 *
 * Free users keep `uploadLimit` (rolling, most-recent) calls visible.
 * When they upload beyond the cap, the OLDEST calls beyond the limit are
 * soft-archived (archived=true) — they remain in the DB (restorable on
 * upgrade) but are hidden from the calls list / history. Pro & Business have
 * uploadLimit="unlimited" so nothing is ever archived.
 *
 * The "margin" is implicit: we always keep the most-recent `uploadLimit`
 * calls and archive only what's older, so the newest uploads are never at
 * risk of being swept in the same request that created them.
 */
export async function enforceCallRetention(userId: string, plan: PlanTier): Promise<number> {
  const limit = PLANS[plan]?.uploadLimit;
  if (limit === undefined || limit === "unlimited") return 0;

  // Count non-archived calls owned by this user.
  const visibleCount = await prisma.call.count({
    where: { userId, archived: false },
  });

  if (visibleCount <= limit) return 0;

  // Archive the oldest overflow (keep the most recent `limit`).
  const overflow = visibleCount - limit;
  const toArchive = await prisma.call.findMany({
    where: { userId, archived: false },
    orderBy: { createdAt: "asc" },
    take: overflow,
    select: { id: true },
  });

  if (toArchive.length === 0) return 0;

  const ids = toArchive.map((c) => c.id);
  await prisma.call.updateMany({
    where: { id: { in: ids } },
    data: { archived: true },
  });

  return toArchive.length;
}

/**
 * Informational only (D-QUOTA B): true when the user is at/over their
 * visible-call kept limit. This must NEVER hard-block creation — the 6th
 * call succeeds and the oldest visible call is archived instead. Kept as an
 * export for UI/tests that want to show "at kept limit" state.
 */
export async function isAtCallLimit(userId: string, plan: PlanTier): Promise<boolean> {
  const limit = PLANS[plan]?.uploadLimit;
  if (limit === undefined || limit === "unlimited") return false;

  const visibleCount = await prisma.call.count({
    where: { userId, archived: false },
  });
  return visibleCount >= limit;
}

// ---------------------------------------------------------------------------
// Minutes (D-QUOTA B companion): minutes stay a monthly meter while call
// COUNT is rolling retention. Uploads use call-quota.ts to enforce minutes
// when saving. Recall imports still count toward the pool.
// ---------------------------------------------------------------------------

/** ~150 wpm — same constant style as the caption speaker derivation (2.5 w/s). */
export const TRANSCRIPT_WORDS_PER_SECOND = 2.5;

export function estimateDurationSecondsFromTranscript(transcript: string): number {
  const words = transcript.split(/\s+/).filter(Boolean).length;
  return Math.round(words / TRANSCRIPT_WORDS_PER_SECOND);
}
