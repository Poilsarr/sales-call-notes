import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { getUserByClerkId } from "@/lib/get-user";
import { scheduleBillingCancellation } from "@/lib/billing-cancellation";
import { captureApiError } from "@/lib/sentry";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(userId);
    if (!user?.paddleSubscriptionId) {
      return NextResponse.json({ error: "No active subscription" }, { status: 400 });
    }

    const result = await scheduleBillingCancellation({ ...user, paddleSubscriptionId: user.paddleSubscriptionId });
    if (!result.success) {
      return NextResponse.json(
        { error: "Cancellation failed at payment provider. Please retry or contact support." },
        { status: 502 },
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    captureApiError("/api/billing/cancel", error);
    return NextResponse.json({ error: "Cancellation failed" }, { status: 500 });
  }
}
