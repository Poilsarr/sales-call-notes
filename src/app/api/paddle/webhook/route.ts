import { NextRequest, NextResponse } from "next/server";
import { EventName } from "@paddle/paddle-node-sdk";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getPaddleClient } from "@/lib/paddle";
import { getSecret } from "@/lib/secrets";
import { captureApiError } from "@/lib/sentry";
import { applySubscriptionState, resolveSubscriptionPlan } from "@/lib/billing-state";
import { withSerializableRetry } from "@/lib/prisma-retry";

export async function POST(req: NextRequest) {
  try {
    const secret = getSecret("PADDLE_WEBHOOK_SECRET");
    if (!secret) throw new Error("PADDLE_WEBHOOK_SECRET is not set");

    const { webhooks } = getPaddleClient();
    const rawBody = await req.text();
    const signature = req.headers.get("paddle-signature") || "";

    let event: Awaited<ReturnType<typeof webhooks.unmarshal>>;
    try {
      event = await webhooks.unmarshal(rawBody, secret, signature);
    } catch {
      return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
    }

    const occurredAt = new Date(event.occurredAt);
    if (!event.eventId || !Number.isFinite(occurredAt.getTime())) {
      throw new Error("Paddle webhook is missing its event ID or timestamp");
    }

    const result = await withSerializableRetry(() => prisma.$transaction(async (tx) => {
      // This receipt commits with the entitlement and API-key changes. A
      // failed delivery rolls it all back and Paddle can retry the same ID.
      const receipt = await tx.paddleEvent.createMany({
        data: { id: event.eventId, type: event.eventType },
        skipDuplicates: true,
      });
      if (!receipt.count) return { received: true, deduped: true };

      switch (event.eventType) {
        case EventName.SubscriptionCreated:
        case EventName.SubscriptionUpdated:
        case EventName.SubscriptionActivated:
        case EventName.SubscriptionTrialing:
        case EventName.SubscriptionPastDue:
        case EventName.SubscriptionResumed:
        case EventName.SubscriptionPaused:
        case EventName.SubscriptionCanceled: {
          const { data } = event;
          const priceIds = data.items.map((item) => item.price?.id).filter(Boolean);
          let user = await tx.user.findUnique({ where: { paddleCustomerId: data.customerId } });
          const checkoutId = data.customData?.checkoutId;
          if (!user && typeof checkoutId === "string") {
            // Checkout metadata is client-controlled. Resolve an account only
            // through a checkout reference the server issued for that price.
            const checkout = await tx.auditLog.findUnique({
              where: { id: checkoutId, action: "PADDLE_CHECKOUT_STARTED" },
              select: { userId: true, metadata: true },
            });
            const metadata = checkout?.metadata;
            if (checkout?.userId && metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
                typeof metadata.priceId === "string" && priceIds.includes(metadata.priceId)) {
              user = await tx.user.findUnique({ where: { id: checkout.userId } });
            }
          }

          if (!user || (user.paddleCustomerId && user.paddleCustomerId !== data.customerId)) {
            await tx.auditLog.create({
              data: {
                action: "PADDLE_WEBHOOK_ORPHAN",
                entityId: data.id,
                metadata: { eventId: event.eventId, customerId: data.customerId, eventType: event.eventType },
              },
            });
            return { received: true, orphan: true };
          }

          const sameSubscription = user.paddleSubscriptionId === data.id;
          const differentSubscription = user.paddleSubscriptionId && !sameSubscription;
          const status = data.status === "trialing" ? "active" : data.status;
          if (differentSubscription &&
              (status !== "active" || !["canceled", "refunded", "paused"].includes(user.subscriptionStatus ?? ""))) {
            return { received: true, ignored: true };
          }
          if (sameSubscription && (
            (user.subscriptionStatus === "canceled" && status !== "canceled") ||
            (user.subscriptionStatus === "refunded" && status !== "canceled" &&
              event.eventType !== EventName.SubscriptionActivated && event.eventType !== EventName.SubscriptionResumed)
          )) {
            return { received: true, ignored: true };
          }

          const mappedPlan = resolveSubscriptionPlan(priceIds);
          if (status === "active" && !mappedPlan) {
            throw new Error(`Paddle subscription ${data.id} does not map to a single Gauge plan`);
          }

          const currentPlan = sameSubscription ? user.plan : "FREE";
          const plan = status === "active" && mappedPlan ? mappedPlan : status === "past_due" ? currentPlan : "FREE";
          const cancellationDate = status === "canceled"
            ? data.canceledAt ?? event.occurredAt
            : data.scheduledChange?.action === "cancel" ? data.scheduledChange.effectiveAt : null;
          const applied = await applySubscriptionState(tx, {
            userId: user.id,
            eventId: event.eventId,
            eventType: event.eventType,
            occurredAt,
            subscriptionId: data.id,
            customerId: data.customerId,
            plan,
            subscriptionPlan: mappedPlan ?? (sameSubscription ? user.subscriptionPlan : null),
            status,
            cancellationEffectiveDate: cancellationDate ? new Date(cancellationDate) : null,
          });
          return applied ? { received: true } : { received: true, stale: true };
        }

        case EventName.AdjustmentCreated:
        case EventName.AdjustmentUpdated: {
          const { data } = event;
          if (data.action !== "refund" || data.status !== "approved" || data.type !== "full" || !data.subscriptionId) break;
          const user = await tx.user.findUnique({ where: { paddleCustomerId: data.customerId } });
          if (!user || user.paddleSubscriptionId !== data.subscriptionId) break;
          if (user.subscriptionStatus === "canceled") break;
          const applied = await applySubscriptionState(tx, {
            userId: user.id,
            eventId: event.eventId,
            eventType: event.eventType,
            occurredAt,
            subscriptionId: data.subscriptionId,
            customerId: data.customerId,
            plan: "FREE",
            subscriptionPlan: user.subscriptionPlan,
            status: "refunded",
            cancellationEffectiveDate: user.cancellationEffectiveDate,
          });
          return applied ? { received: true } : { received: true, stale: true };
        }

        case EventName.TransactionCompleted: {
          const { customerId, subscriptionId } = event.data;
          if (customerId && !subscriptionId) {
            await tx.user.updateMany({ where: { paddleCustomerId: customerId }, data: { credits: 999 } });
          }
          break;
        }

        case EventName.TransactionPaymentFailed: {
          const { data } = event;
          const customerId = data.customerId ?? null;
          const user = customerId
            ? await tx.user.findUnique({ where: { paddleCustomerId: customerId }, select: { id: true } })
            : null;
          // Payment failure is informational: Paddle owns dunning/past_due
          // transitions via subscription.past_due. Record the event for audit
          // only — never change plan or entitlement here.
          await tx.auditLog.create({
            data: {
              userId: user?.id ?? null,
              action: "PADDLE_PAYMENT_FAILED",
              entityId: data.id,
              entityType: "Transaction",
              metadata: {
                eventId: event.eventId,
                eventType: event.eventType,
                occurredAt: occurredAt.toISOString(),
                customerId,
                subscriptionId: data.subscriptionId ?? null,
                status: data.status,
              },
            },
          });
          break;
        }
      }

      return { received: true };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));

    return NextResponse.json(result);
  } catch (error) {
    captureApiError("/api/paddle/webhook", error, { method: "POST" });
    return NextResponse.json({ received: false, error: "Webhook processing failed" }, { status: 500 });
  }
}
