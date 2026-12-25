import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { PlanConfig } from "@/lib/plans";
import { withSerializableRetry } from "@/lib/prisma-retry";

export class CallQuotaExceeded extends Error {
  readonly code = "MINUTE_LIMIT_EXCEEDED";
}

export async function assertCallQuota(
  userId: string,
  plan: PlanConfig,
  duration: number,
  calls: Prisma.TransactionClient["call"] = prisma.call,
): Promise<void> {
  if (duration > plan.callDurationLimit * 60) {
    throw new CallQuotaExceeded(
      `Your ${plan.name} plan allows up to ${plan.callDurationLimit} minutes per call. Upgrade for longer calls.`,
    );
  }
  if (plan.minuteLimit === "unlimited") return;

  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);
  const usage = await calls.aggregate({
    where: { userId, createdAt: { gte: startOfMonth } },
    _sum: { duration: true },
  });
  if ((usage._sum.duration ?? 0) + duration > plan.minuteLimit * 60) {
    throw new CallQuotaExceeded(
      `Monthly transcription minutes used up (${plan.minuteLimit} min/mo on ${plan.name}). Upgrade for more minutes.`,
    );
  }
}

export async function createMeteredCall(
  plan: PlanConfig,
  data: Prisma.CallUncheckedCreateInput,
) {
  const duration = data.duration ?? 0;
  if (plan.minuteLimit === "unlimited") {
    await assertCallQuota(data.userId, plan, duration);
    return prisma.call.create({ data });
  }

  // Concurrent writes can invalidate the usage snapshot. Retry the database
  // work alone, so the next attempt sees the committed charge without
  // rerunning transcription or analysis.
  return withSerializableRetry(() =>
    prisma.$transaction(async (tx) => {
      await assertCallQuota(data.userId, plan, duration, tx.call);
      return tx.call.create({ data });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }),
  );
}
