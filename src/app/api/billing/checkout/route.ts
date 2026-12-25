import { randomUUID } from "node:crypto";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUserByClerkId } from "@/lib/get-user";
import { getSecret } from "@/lib/secrets";
import { PLANS } from "@/lib/plans";
import { captureApiError } from "@/lib/sentry";

export async function POST(req: Request) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const input = await req.json().catch(() => null);
    const plan = input?.plan;
    const cycle = input?.cycle;
    if ((plan !== "pro" && plan !== "business") || (cycle !== "monthly" && cycle !== "annual")) {
      return NextResponse.json({ error: "Select a paid plan and billing cycle" }, { status: 400 });
    }

    const config = plan === "pro" ? PLANS.pro : PLANS.business;
    const priceId = cycle === "annual" ? config.paddlePriceIdAnnual : config.paddlePriceId;
    const token = process.env.NEXT_PUBLIC_PADDLE_CLIENT_KEY?.trim();
    const environment = process.env.PADDLE_ENV;
    const validToken = environment === "production" ? token?.startsWith("live_") :
      environment === "sandbox" && token?.startsWith("test_");

    if (!priceId || !/^pri_[a-z\d]{26}$/.test(priceId) || !validToken ||
        !getSecret("PADDLE_WEBHOOK_SECRET") || !getSecret("PADDLE_API_KEY")) {
      captureApiError("/api/billing/checkout", new Error("Paddle checkout configuration is incomplete"));
      return NextResponse.json({ error: "Checkout is temporarily unavailable" }, { status: 503 });
    }

    const user = await getUserByClerkId(userId);
    const statusAllowsNewCheckout = !user.paddleSubscriptionId ||
      ["canceled", "refunded", "paused"].includes(user.subscriptionStatus ?? "");
    if (!statusAllowsNewCheckout) {
      return NextResponse.json({
        error: "This account already has a subscription. Manage it from Billing.",
        manageSubscription: true,
      }, { status: 409 });
    }

    const checkoutId = randomUUID();
    await prisma.auditLog.create({
      data: {
        id: checkoutId,
        userId: user.id,
        action: "PADDLE_CHECKOUT_STARTED",
        entityId: checkoutId,
        entityType: "Checkout",
        metadata: { priceId },
      },
    });

    return NextResponse.json({ checkoutId, priceId, customerId: user.paddleCustomerId });
  } catch (error) {
    captureApiError("/api/billing/checkout", error, { method: "POST" });
    return NextResponse.json({ error: "Checkout is temporarily unavailable" }, { status: 500 });
  }
}
