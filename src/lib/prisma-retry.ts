const RETRYABLE_PRISMA_CODES = new Set(["P2034"]);

export type PrismaRetryOptions = {
  attempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isRetryablePrismaTransactionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && RETRYABLE_PRISMA_CODES.has(code);
}

/**
 * Retries a serializable transaction when PostgreSQL reports a write conflict
 * / serialization failure (Prisma P2034). Any other error is rethrown
 * immediately so callers keep their existing status-code mapping.
 */
export async function withSerializableRetry<T>(
  run: () => Promise<T>,
  options: PrismaRetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 25);
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (!isRetryablePrismaTransactionError(error) || attempt === attempts) throw error;
      const jitter = Math.floor(Math.random() * baseDelayMs);
      await sleep(baseDelayMs * attempt + jitter);
    }
  }
  throw lastError;
}
