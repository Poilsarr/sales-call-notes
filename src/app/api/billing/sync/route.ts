import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getPlan } from "@/lib/plans";
import { getPaddleClient } from "@/lib/paddle";
import { applySubscriptionState, resolveSubscriptionPlan } from "@/lib/billing-state";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { captureApiError } from "@/lib/sentry";

function isSyncedPlan(
  plan: string | null | undefined,
  paddleSubscriptionId: string | null | undefined,
  subscriptionStatus: string | null | undefined,
): boolean {
  return getPlan(plan ?? "FREE").tier !== "free" && Boolean(paddleSubscriptionId) &&
    (subscriptionStatus === "active" || subscriptionStatus === "past_due");
}

export async function POST(_req: Request) {
  try {
    const { userId: clerkId } = await auth();
    if (!clerkId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where: { clerkId },
      select: {
        id: true,
        plan: true,
        subscriptionStatus: true,
        subscriptionPlan: true,
        paddleCustomerId: true,
        paddleSubscriptionId: true,
        cancellationEffectiveDate: true,
      },
    });

    let effective = {
      plan: user?.plan ?? "FREE",
      subscriptionStatus: user?.subscriptionStatus ?? null,
      subscriptionPlan: user?.subscriptionPlan ?? null,
      cancellationEffectiveDate: user?.cancellationEffectiveDate ?? null,
    };

    if (user?.paddleSubscriptionId) {
      try {
        const subscription = await getPaddleClient().subscriptions.get(user.paddleSubscriptionId);
        const subscriptionStatus = subscription.status === "trialing" ? "active" : subscription.status;
        const mappedPlan = resolveSubscriptionPlan(subscription.items.map((item) => item.price?.id));
        if (subscriptionStatus === "active" && !mappedPlan) {
          throw new Error(`Paddle subscription ${subscription.id} does not map to a single Gauge plan`);
        }
        if (subscription.customerId && user.paddleCustomerId &&
            subscription.customerId !== user.paddleCustomerId) {
          throw new Error("Paddle subscription does not belong to this customer");
        }

        const currentPlan = user.plan ?? "FREE";
        const plan = subscriptionStatus === "active" && mappedPlan
          ? mappedPlan
          : subscriptionStatus === "past_due" ? currentPlan : "FREE";
        const subscriptionPlan = mappedPlan ?? user.subscriptionPlan;
        const cancellationEffectiveDate = subscriptionStatus === "canceled"
          ? subscription.canceledAt
            ? new Date(subscription.canceledAt)
            : user.cancellationEffectiveDate ?? new Date()
          : subscription.scheduledChange?.action === "cancel"
            ? new Date(subscription.scheduledChange.effectiveAt)
            : null;

        const sameAsLocal = plan === (user.plan ?? "FREE") &&
          subscriptionPlan === (user.subscriptionPlan ?? null) &&
          subscriptionStatus === (user.subscriptionStatus ?? null) &&
          (cancellationEffectiveDate?.getTime() ?? null) === (user.cancellationEffectiveDate?.getTime() ?? null);

        if (!sameAsLocal && user.id) {
          // Paddle's snapshot timestamp orders this write against webhook
          // events through the shared stale guard instead of local clock.
          const snapshotAt = subscription.updatedAt ? new Date(subscription.updatedAt) : new Date();
          const occurredAt = Number.isFinite(snapshotAt.getTime()) ? snapshotAt : new Date();
          const applied = await withSerializableRetry(() => prisma.$transaction(
            (tx) => applySubscriptionState(tx, {
              userId: user.id,
              eventId: `sync:${subscription.id}:${occurredAt.toISOString()}`,
              eventType: "billing.sync",
              occurredAt,
              subscriptionId: subscription.id,
              customerId: subscription.customerId ?? user.paddleCustomerId ?? "",
              plan,
              subscriptionPlan,
              status: subscriptionStatus,
              cancellationEffectiveDate,
            }),
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          ));
          if (applied) {
            effective = {
              plan,
              subscriptionStatus,
              subscriptionPlan,
              cancellationEffectiveDate,
            };
          }
        }
      } catch (error) {
        // Reconciliation is best-effort: Paddle/transient failures must not
        // turn the refresh button into a 500. Fall back to the stored row.
        captureApiError("/api/billing/sync", error, { phase: "reconcile" });
      }
    }

    const plan = getPlan(effective.plan).tier;
    const synced = isSyncedPlan(effective.plan, user?.paddleSubscriptionId, effective.subscriptionStatus);

    return NextResponse.json({
      success: true,
      synced,
      plan,
      ...(synced ? {} : { message: "No active Paddle subscription has been confirmed yet." }),
    });
  } catch (error) {
    captureApiError("/api/billing/sync", error, { method: "POST" });
    return NextResponse.json({ error: "Sync failed" }, { status: 500 });
  }
}
