import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getPlan, PLANS } from "@/lib/plans";
import { auth } from "@clerk/nextjs/server";
import { getUserByClerkId } from '@/lib/get-user';
import { scheduleBillingCancellation } from "@/lib/billing-cancellation";
import { logAuditAction } from "@/lib/audit-logger";
import { captureApiError } from "@/lib/sentry";

export async function GET(_req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(userId);
    const cfg = getPlan(user?.plan ?? "FREE");
    const plan = cfg.tier;

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    // Calls are keyed by DB user id — count by the resolved DB user, not the
    // Clerk id (which always counted 0).
    // D-QUOTA B: `usage` is the rolling VISIBLE (non-archived) kept count
    // vs uploadLimit (mirrors history's visibleCount) — not a monthly
    // creation count, and there is no call-count reset at month boundary.
    // Minutes stay monthly (aggregate below) and are returned unchanged.
    const dbUserId = user?.id ?? userId;
    const [usage, minuteAgg] = await Promise.all([
      prisma.call.count({
        where: { userId: dbUserId, archived: false },
      }),
      prisma.call.aggregate({
        where: { userId: dbUserId, createdAt: { gte: startOfMonth } },
        _sum: { duration: true },
      }),
    ]);

    const durationSeconds = minuteAgg._sum.duration || 0;
    const minuteUsage = Math.round(durationSeconds / 60);

    let teamMemberCount = 1;
    if (user?.teamId) {
      teamMemberCount = await prisma.user.count({
        where: { teamId: user.teamId },
      });
    }

    return NextResponse.json({
      plan,
      planName: cfg.name,
      usage,
      visibleCount: usage,
      minuteUsage,
      limit: cfg.uploadLimit,
      minuteLimit: cfg.minuteLimit,
      teamMemberCount,
      teamMemberLimit: cfg.teamMemberLimit,
      features: cfg.features,
      subscriptionStatus: user?.subscriptionStatus || null,
      subscriptionPlan: user?.subscriptionPlan || null,
      paddleSubscriptionId: user?.paddleSubscriptionId || null,
      paddleCustomerId: user?.paddleCustomerId || null,
      trialEndsAt: user?.trialEndsAt?.toISOString() || null,
      cancellationEffectiveDate: user?.cancellationEffectiveDate?.toISOString() || null,
    });
  } catch (error) {
    captureApiError("/api/billing", error, { method: "GET" });
    return NextResponse.json({ error: "Failed to get billing info" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json().catch(() => null);
    const targetPlan = body?.plan;
    if (!targetPlan) {
      return NextResponse.json({ error: "plan required" }, { status: 400 });
    }

    if (typeof targetPlan !== "string" || !Object.hasOwn(PLANS, targetPlan)) {
      return NextResponse.json({ error: "Invalid plan" }, { status: 400 });
    }

    const user = await getUserByClerkId(userId);
    if (targetPlan === "free") {
      if (user?.paddleSubscriptionId) {
        const result = await scheduleBillingCancellation({ ...user, paddleSubscriptionId: user.paddleSubscriptionId });
        if (!result.success) {
          return NextResponse.json(
            { error: "Cancellation failed at payment provider. Please retry or contact support." },
            { status: 502 },
          );
        }
        return NextResponse.json({ ...result, plan: getPlan(user.plan).tier });
      }

      if (user && user.plan !== "FREE") {
        await prisma.$transaction([
          prisma.user.update({
            where: { id: user.id, paddleSubscriptionId: null },
            data: { plan: "FREE", credits: 5, subscriptionPlan: null, subscriptionStatus: null },
          }),
          prisma.apiKey.updateMany({
            where: { userId: user.id, revokedAt: null },
            data: { revokedAt: new Date() },
          }),
        ]);
        await logAuditAction(user.id, "CHANGE_PLAN", user.id, "User", { newPlan: "FREE" });
      }
      return NextResponse.json({ success: true, plan: "free" });
    }

    if (!user?.paddleSubscriptionId || user.subscriptionStatus !== "active" ||
        user.subscriptionPlan !== targetPlan.toUpperCase() || getPlan(user.plan).tier !== targetPlan) {
      return NextResponse.json(
        { error: "No active subscription for this plan. Upgrade through checkout." },
        { status: 403 },
      );
    }

    return NextResponse.json({ success: true, plan: targetPlan });
  } catch (error) {
    captureApiError("/api/billing", error, { method: "POST" });
    return NextResponse.json({ error: "Billing update failed" }, { status: 500 });
  }
}
