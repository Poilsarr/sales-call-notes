import { del as blobDel } from "@vercel/blob";
import prisma from "@/lib/prisma";

/**
 * Anonymize PII immediately and hard-purge a user's owned records in FK-safe
 * order. Shared by Clerk `user.deleted` webhook so deleted users never leave
 * orphaned PII in PostgreSQL when they own calls or teams.
 */
export async function purgeUserByClerkId(clerkId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { clerkId },
    select: { id: true },
  });
  if (!user) return;

  await prisma.user.update({
    where: { id: user.id },
    data: {
      email: `deleted-${user.id}@anonymized.local`,
      name: null,
      avatar: null,
      clerkId: `deleted_${user.id}_${Date.now()}`,
      paddleCustomerId: null,
      paddleSubscriptionId: null,
      byokOpenaiKey: null,
      byokGroqKey: null,
    },
  });

  const calls = await prisma.call.findMany({
    where: { userId: user.id },
    select: { id: true, audioUrl: true },
  });
  const callIds = calls.map((c) => c.id);

  for (const call of calls) {
    if (call.audioUrl) {
      await blobDel(call.audioUrl).catch(() => {});
    }
  }

  const ownedTeams = await prisma.team.findMany({
    where: { ownerId: user.id },
    select: { id: true },
  });
  const ownedTeamIds = ownedTeams.map((t) => t.id);

  await prisma.$transaction(async (tx) => {
    await tx.callComment.deleteMany({ where: { callId: { in: callIds } } });
    await tx.callInsight.deleteMany({ where: { callId: { in: callIds } } });
    await tx.actionItem.deleteMany({ where: { callId: { in: callIds } } });
    await tx.decision.deleteMany({ where: { callId: { in: callIds } } });
    await tx.nextStep.deleteMany({ where: { callId: { in: callIds } } });
    await tx.speaker.deleteMany({ where: { callId: { in: callIds } } });
    await tx.analytics.deleteMany({ where: { callId: { in: callIds } } });
    await tx.competitorMention.deleteMany({ where: { callId: { in: callIds } } });
    await tx.call.deleteMany({ where: { userId: user.id } });
    await tx.apiKey.deleteMany({ where: { userId: user.id } });
    await tx.notification.deleteMany({ where: { userId: user.id } });
    await tx.knowledgeEntity.deleteMany({ where: { userId: user.id } });
    await tx.knowledgeRelation.deleteMany({ where: { userId: user.id } });
    await tx.rateLimit.deleteMany({ where: { userId: user.id } });
    await tx.vocabularyEntry.deleteMany({ where: { teamId: { in: ownedTeamIds } } });
    await tx.integration.deleteMany({ where: { teamId: { in: ownedTeamIds } } });
    await tx.team.deleteMany({ where: { ownerId: user.id } });
    await tx.user.delete({ where: { id: user.id } });
  });
}
