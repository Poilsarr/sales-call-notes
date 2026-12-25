import { describe, expect, it, vi } from "vitest";
import { isRetryablePrismaTransactionError, withSerializableRetry } from "@/lib/prisma-retry";

describe("withSerializableRetry", () => {
  it("recognizes P2034 as retryable and ignores other Prisma errors", () => {
    expect(isRetryablePrismaTransactionError({ code: "P2034" })).toBe(true);
    expect(isRetryablePrismaTransactionError({ code: "P2002" })).toBe(false);
    expect(isRetryablePrismaTransactionError(new Error("boom"))).toBe(false);
    expect(isRetryablePrismaTransactionError(null)).toBe(false);
  });

  it("retries P2034 with backoff and resolves once the transaction succeeds", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("write conflict"), { code: "P2034" }))
      .mockRejectedValueOnce(Object.assign(new Error("write conflict"), { code: "P2034" }))
      .mockResolvedValue("ok");
    const sleep = vi.fn(async (_ms: number) => {});

    await expect(withSerializableRetry(run, { attempts: 3, baseDelayMs: 10, sleep })).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(10);
    expect(sleep.mock.calls[1][0]).toBeGreaterThanOrEqual(20);
  });

  it("does not retry non-P2034 errors", async () => {
    const error = Object.assign(new Error("unique violation"), { code: "P2002" });
    const run = vi.fn().mockRejectedValue(error);
    const sleep = vi.fn(async (_ms: number) => {});

    await expect(withSerializableRetry(run, { sleep })).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("rethrows P2034 after exhausting the attempt budget", async () => {
    const error = Object.assign(new Error("write conflict"), { code: "P2034" });
    const run = vi.fn().mockRejectedValue(error);
    const sleep = vi.fn(async (_ms: number) => {});

    await expect(withSerializableRetry(run, { attempts: 2, baseDelayMs: 0, sleep })).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
