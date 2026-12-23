import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import prisma from "@/lib/prisma";
import { getPlan } from "@/lib/plans";
import { captureApiError } from "@/lib/sentry";

export async function POST(_req: Request) {
  try {
    const { userId: clerkId } = await auth();
    if (!clerkId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where: { clerkId },
      select: { plan: true, paddleSubscriptionId: true, subscriptionStatus: true },
    });
    const plan = getPlan(user?.plan ?? "FREE").tier;
    const synced = plan !== "free" && Boolean(user?.paddleSubscriptionId) &&
      (user?.subscriptionStatus === "active" || user?.subscriptionStatus === "past_due");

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
