import type { Prisma } from "@prisma/client";
import { PLANS } from "@/lib/plans";

export const SUBSCRIPTION_AUDIT_ACTION = "PADDLE_SUBSCRIPTION_STATE";

export type SubscriptionStateChange = {
  userId: string;
  eventId: string;
  eventType: string;
  occurredAt: Date;
  subscriptionId: string;
  customerId: string;
  plan: string;
  subscriptionPlan: string | null;
  status: string;
  cancellationEffectiveDate: Date | null;
};

/** Maps a Paddle price list to a single Gauge plan tier, or null when ambiguous/unknown. */
export function resolveSubscriptionPlan(priceIds: Array<string | null | undefined>): string | null {
  const mappedPlans = Object.values(PLANS).filter(({ paddlePriceId, paddlePriceIdAnnual }) =>
    priceIds.some((id) => Boolean(id) && (id === paddlePriceId || id === paddlePriceIdAnnual))
  );
  return mappedPlans.length === 1 ? mappedPlans[0].tier.toUpperCase() : null;
}

/**
 * Applies provider subscription state to the local entitlement row. Shared by
 * the Paddle webhook and /api/billing/sync so both paths use the same stale
 * guard, credit reset, and FREE-plan API-key revocation.
 */
export async function applySubscriptionState(
  tx: Prisma.TransactionClient,
  change: SubscriptionStateChange,
): Promise<boolean> {
  const lastChange = await tx.auditLog.findFirst({
    where: { userId: change.userId, action: SUBSCRIPTION_AUDIT_ACTION },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { metadata: true },
  });
  const metadata = lastChange?.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
      typeof metadata.occurredAt === "string" && new Date(metadata.occurredAt) > change.occurredAt) {
    return false;
  }

  await tx.user.update({
    where: { id: change.userId },
    data: {
      paddleCustomerId: change.customerId,
      paddleSubscriptionId: change.subscriptionId,
      plan: change.plan,
      subscriptionPlan: change.subscriptionPlan,
      subscriptionStatus: change.status,
      cancellationEffectiveDate: change.cancellationEffectiveDate,
      credits: change.plan === "FREE" ? 5 : 999,
    },
  });
  if (change.plan === "FREE") {
    await tx.apiKey.updateMany({
      where: { userId: change.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    // Downgrade: no immediate retention sweep — the next creation's
    // enforceCallRetention archives the overflow down to the free kept
    // limit. Month boundary is a no-op for archived flags (D-QUOTA B):
    // archived calls stay archived until upgrade/restore, never auto-reset.
  } else {
    // Upgrade restoration (D-QUOTA B): a non-FREE plan has no visible-kept
    // cap, so bulk-unarchive everything in this transaction. Idempotent on
    // repeat webhooks/sync (archived:false rows are untouched by the where).
    await tx.call?.updateMany({
      where: { userId: change.userId, archived: true },
      data: { archived: false },
    });
  }
  await tx.auditLog.create({
    data: {
      userId: change.userId,
      action: SUBSCRIPTION_AUDIT_ACTION,
      entityId: change.subscriptionId,
      entityType: "Subscription",
      metadata: {
        eventId: change.eventId,
        eventType: change.eventType,
        occurredAt: change.occurredAt.toISOString(),
        plan: change.plan,
        status: change.status,
      },
    },
  });
  return true;
}
