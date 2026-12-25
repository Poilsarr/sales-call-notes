import prisma from "@/lib/prisma";
import { PlanTier, FeatureId, PLANS, getPlan, hasFeature } from "./plans";
import { getUserByClerkId } from "./get-user";

export type EntitlementResult = {
  allowed: boolean;
  plan: PlanTier;
  reason?: string;
  upgradeUrl?: string;
};

export async function checkFeatureAccess(
  userId: string,
  feature: FeatureId,
  metadata?: { currentUsage?: number }
): Promise<EntitlementResult> {
  const user = await getUserByClerkId(userId);
  const plan = getPlan(user?.plan ?? "free");
  const planTier = plan.tier;

  const allowed = hasFeature(plan, feature);
  if (!allowed) {
    return {
      allowed: false,
      plan: planTier,
      reason: `Upgrade to ${getRequiredPlanTier(feature)} to access this feature`,
      upgradeUrl: `/pricing?feature=${feature}`,
    };
  }

  // D-QUOTA B: call COUNT is never a hard gate. uploadLimit is a rolling
  // visible-kept limit (see plans.ts) — creation always proceeds and
  // enforceCallRetention archives the oldest overflow afterwards. The
  // monthly minute meter is enforced separately at transcription time
  // (analyze/captions), where a duration is measurable/estimable.
  void metadata;

  return { allowed: true, plan: planTier };
}

function getRequiredPlanTier(feature: FeatureId): string {
  for (const [tier, config] of Object.entries(PLANS)) {
    const val = config.features[feature];
    if (val === true) {
      if (tier === "free") return "Free";
      if (tier === "pro") return "Pro";
      if (tier === "business") return "Business";
      if (tier === "enterprise") return "Enterprise";
    }
  }
  return "a paid plan";
}

/**
 * Visible (non-archived) Call count — the D-QUOTA B meter compared against
 * uploadLimit ("calls kept"), NOT a monthly creation count. `userId` is the
 * DB user id (Call.userId FK) — callers must resolve Clerk→DB first via
 * getUserByClerkId (getUserPlan does).
 */
export async function getUsageCount(userId: string): Promise<number> {
  return prisma.call.count({
    where: { userId, archived: false },
  });
}

export async function getUserPlan(userId: string): Promise<{ tier: PlanTier; usage: number; limit: number | "unlimited" }> {
  const user = await getUserByClerkId(userId);
  const plan = getPlan(user?.plan ?? "free");
  const usage = user?.id ? await getUsageCount(user.id) : 0;
  return { tier: plan.tier, usage, limit: plan.uploadLimit === "unlimited" ? "unlimited" : plan.uploadLimit as number };
}
