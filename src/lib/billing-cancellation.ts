import prisma from "@/lib/prisma";
import { getPaddleClient } from "@/lib/paddle";
import { logAuditAction } from "@/lib/audit-logger";
import { captureApiError } from "@/lib/sentry";

export async function scheduleBillingCancellation(user: {
  id: string;
  paddleSubscriptionId: string;
  subscriptionStatus: string | null;
  cancellationEffectiveDate: Date | null;
}) {
  const effectiveDate = user.cancellationEffectiveDate?.toISOString() ?? null;
  if (user.subscriptionStatus === "canceled" ||
      (effectiveDate && user.cancellationEffectiveDate!.getTime() > Date.now())) {
    return { success: true as const, effectiveDate };
  }

  let subscription: Awaited<ReturnType<ReturnType<typeof getPaddleClient>["subscriptions"]["cancel"]>>;
  try {
    subscription = await getPaddleClient().subscriptions.cancel(user.paddleSubscriptionId, {
      effectiveFrom: user.subscriptionStatus === "paused" ? "immediately" : "next_billing_period",
    });
  } catch (error) {
    captureApiError("/api/billing/cancel", error, { phase: "paddle-cancel" });
    return { success: false as const };
  }

  const date = subscription.canceledAt ?? subscription.scheduledChange?.effectiveAt ??
    subscription.currentBillingPeriod?.endsAt ?? null;
  const parsed = date ? new Date(date) : null;
  const confirmedDate = parsed && Number.isFinite(parsed.getTime()) ? parsed : null;

  if (confirmedDate) {
    // Keep the plan and provider status under webhook control. The subscription
    // may have changed while the request to Paddle was in flight.
    await prisma.user.updateMany({
      where: {
        id: user.id,
        paddleSubscriptionId: user.paddleSubscriptionId,
        subscriptionStatus: user.subscriptionStatus,
        cancellationEffectiveDate: user.cancellationEffectiveDate,
      },
      data: { cancellationEffectiveDate: confirmedDate },
    });
  }
  await logAuditAction(user.id, "CANCEL_SUBSCRIPTION", user.id, "User", {
    effectiveDate: confirmedDate?.toISOString() ?? null,
    paddleCanceled: true,
  });

  return { success: true as const, effectiveDate: confirmedDate?.toISOString() ?? null };
}
