type CheckLevel = "required" | "optional";

type EnvGroup = {
  name: string;
  description: string;
  vars: Array<{ key: string; level: CheckLevel; description?: string }>;
};

import { existsSync, readFileSync } from 'node:fs';
import { config } from 'dotenv';

export type EnvValidationIssue = { key: string; description: string };
export type DuplicateEnvKey = { key: string; lines: number[] };
export type ParsedClerkKey = { kind: "publishable" | "secret"; mode: "live" | "test"; host: string };

/** Finds env keys assigned more than once in a .env file, with 1-based line numbers. */
export function findDuplicateEnvKeys(source: string): DuplicateEnvKey[] {
  const occurrences = new Map<string, number[]>();
  source.split(/\r?\n/).forEach((line, index) => {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) return;
    const key = match[1];
    const lines = occurrences.get(key) ?? [];
    lines.push(index + 1);
    occurrences.set(key, lines);
  });
  return [...occurrences.entries()]
    .filter(([, lines]) => lines.length > 1)
    .map(([key, lines]) => ({ key, lines }));
}

/**
 * Decodes a Clerk publishable/secret key to its FAPI host. Clerk keys are
 * `<pk|sk>_<live|test>_<base64(host$)>`; unparseable placeholder values return
 * null so template values like `value-KEY` are ignored.
 */
export function parseClerkKey(raw: string | undefined): ParsedClerkKey | null {
  if (typeof raw !== "string") return null;
  const match = raw.trim().match(/^(pk|sk)_(live|test)_([A-Za-z0-9+/=_-]+)$/);
  if (!match) return null;
  const [, prefix, mode, payload] = match;
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const decoded = Buffer.from(padded, "base64").toString("utf8");
  if (!decoded.endsWith("$")) return null;
  const host = decoded.slice(0, -1);
  if (!host || host.includes("$") || !host.includes(".") || !/^[a-z0-9.-]+$/.test(host)) return null;
  return { kind: prefix === "pk" ? "publishable" : "secret", mode: mode as "live" | "test", host };
}

export function validateClerkKeyPair(
  publishableRaw: string | undefined,
  secretRaw: string | undefined,
): EnvValidationIssue[] {
  const publishable = parseClerkKey(publishableRaw);
  const secret = parseClerkKey(secretRaw);
  if (!publishable || !secret) return [];

  const issues: EnvValidationIssue[] = [];
  if (publishable.kind !== "publishable") {
    issues.push({
      key: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      description: 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY must start with "pk_"',
    });
  }
  if (secret.kind !== "secret") {
    issues.push({
      key: "CLERK_SECRET_KEY",
      description: 'CLERK_SECRET_KEY must start with "sk_"',
    });
  }
  if (publishable.kind === "publishable" && secret.kind === "secret") {
    if (publishable.mode !== secret.mode) {
      issues.push({
        key: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
        description: `Clerk key prefix mismatch: publishable key is "pk_${publishable.mode}_" but secret key is "sk_${secret.mode}_"`,
      });
    }
    if (publishable.host !== secret.host) {
      issues.push({
        key: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
        description: `Clerk publishable/secret FAPI hosts differ ("${publishable.host}" vs "${secret.host}")`,
      });
    }
  }
  return issues;
}

export function validatePaddleEnvironment(
  paddleEnvRaw: string | undefined,
  clientKeyRaw: string | undefined,
): EnvValidationIssue[] {
  const paddleEnv = paddleEnvRaw?.trim();
  const clientKey = clientKeyRaw?.trim() ?? "";
  const issues: EnvValidationIssue[] = [];
  if (paddleEnv && paddleEnv !== "sandbox" && paddleEnv !== "production") {
    issues.push({
      key: "PADDLE_ENV",
      description: `PADDLE_ENV must be "sandbox" or "production" (got "${paddleEnv}")`,
    });
  }
  if (paddleEnv === "sandbox" || paddleEnv === "production") {
    const tokenMode = clientKey.startsWith("live_") ? "live" : clientKey.startsWith("test_") ? "test" : null;
    const expected = paddleEnv === "production" ? "live" : "test";
    if (tokenMode && tokenMode !== expected) {
      issues.push({
        key: "NEXT_PUBLIC_PADDLE_CLIENT_KEY",
        description: `PADDLE_ENV is "${paddleEnv}" but NEXT_PUBLIC_PADDLE_CLIENT_KEY starts with "${tokenMode}_" (expected "${expected}_")`,
      });
    }
  }
  return issues;
}

export const ENV_GROUPS: readonly EnvGroup[] = [
  {
    name: "Core",
    description: "Application runtime",
    vars: [
      { key: "DATABASE_URL", level: "required", description: "PostgreSQL connection string" },
      { key: "NEXT_PUBLIC_APP_URL", level: "required", description: "Public app URL" },
      { key: "NODE_ENV", level: "optional" },
    ],
  },
  {
    name: "Auth (Clerk)",
    description: "Session management",
    vars: [
      { key: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", level: "required" },
      { key: "CLERK_SECRET_KEY", level: "required" },
      { key: "CLERK_WEBHOOK_SIGNING_SECRET", level: "optional", description: "Clerk webhook signature (user sync)" },
      { key: "ADMIN_EMAILS", level: "optional", description: "Comma-separated allowlist for /admin" },
    ],
  },
  {
    name: "AI",
    description: "Model providers",
    vars: [
      { key: "OPENAI_API_KEY", level: "required" },
      { key: "GROQ_API_KEY", level: "required" },
      { key: "HF_TOKEN", level: "optional" },
      { key: "DIARIZATION_PROVIDER", level: "optional", description: "deepgram = live diarization; unset = fallback" },
      { key: "LANGFUSE_PUBLIC_KEY", level: "optional", description: "Langfuse project public key (LLM tracing)" },
      { key: "LANGFUSE_SECRET_KEY", level: "optional", description: "Langfuse project secret key (LLM tracing)" },
      { key: "LANGFUSE_BASE_URL", level: "optional", description: "Langfuse base URL; defaults to https://cloud.langfuse.com" },
    ],
  },
  {
    name: "HubSpot",
    description: "CRM sync",
    vars: [
      { key: "HUBSPOT_CLIENT_ID", level: "required" },
      { key: "HUBSPOT_CLIENT_SECRET", level: "required" },
      { key: "HUBSPOT_REDIRECT_URI", level: "optional" },
    ],
  },
  {
    name: "Salesforce",
    description: "CRM sync",
    vars: [
      { key: "SALESFORCE_CLIENT_ID", level: "required" },
      { key: "SALESFORCE_CLIENT_SECRET", level: "required" },
      { key: "SALESFORCE_REDIRECT_URI", level: "optional", description: "Unused-by-code; redirect derived from NEXT_PUBLIC_APP_URL/integrations" },
      { key: "SALESFORCE_AUTH_URL", level: "optional", description: "Only name code reads (integrations + token-refresh); SALESFORCE_LOGIN_URL is not read" },
    ],
  },
  {
    name: "Microsoft Teams",
    description: "Calendar + tasks",
    vars: [
      { key: "TEAMS_CLIENT_ID", level: "required" },
      { key: "TEAMS_CLIENT_SECRET", level: "required" },
      { key: "TEAMS_REDIRECT_URI", level: "optional" },
      { key: "MICROSOFT_TENANT_ID", level: "optional" },
      { key: "TEAMS_PLANNER_PLAN_ID", level: "optional", description: "Microsoft Planner plan ID for Teams task sync" },
    ],
  },
  {
    name: "Google (Calendar)",
    description: "OAuth client",
    vars: [
      { key: "GOOGLE_CLIENT_ID", level: "required" },
      { key: "GOOGLE_CLIENT_SECRET", level: "required" },
      { key: "GOOGLE_REDIRECT_URI", level: "optional", description: "Defaults to /api/integrations/google/callback" },
    ],
  },
  {
    name: "Slack",
    description: "Outgoing notifications + OAuth + commands",
    vars: [
      { key: "SLACK_CLIENT_ID", level: "optional", description: "OAuth" },
      { key: "SLACK_CLIENT_SECRET", level: "optional", description: "OAuth" },
      { key: "SLACK_SIGNING_SECRET", level: "optional", description: "Slash commands" },
      { key: "SLACK_WEBHOOK_URL", level: "optional", description: "Legacy fallback" },
      { key: "SLACK_REDIRECT_URI", level: "optional" },
    ],
  },
  {
    name: "Integrations Security",
    description: "At-rest encryption of OAuth tokens",
    vars: [
      { key: "ENCRYPTION_KEY", level: "optional", description: "32-byte key: base64 (openssl rand -base64 32) or 64-char hex; absent = plaintext tokens" },
    ],
  },
  {
    name: "Cron",
    description: "Scheduled jobs",
    vars: [
      { key: "CRON_SECRET", level: "optional" },
    ],
  },
  {
    name: "Upstash Redis",
    description: "Rate limit + BullMQ",
    vars: [
      { key: "UPSTASH_REDIS_REST_URL", level: "required" },
      { key: "UPSTASH_REDIS_REST_TOKEN", level: "required" },
    ],
  },
  {
    name: "Paddle",
    description: "Billing",
    vars: [
      { key: "PADDLE_API_KEY", level: "required" },
      { key: "NEXT_PUBLIC_PADDLE_CLIENT_KEY", level: "required" },
      { key: "PADDLE_WEBHOOK_SECRET", level: "required" },
      { key: "PADDLE_ENV", level: "optional", description: 'Must be "sandbox" or "production" and match the client token prefix' },
    ],
  },
  {
    name: "Sentry",
    description: "Error monitoring (optional)",
    vars: [
      { key: "NEXT_PUBLIC_SENTRY_DSN", level: "optional" },
      { key: "SENTRY_AUTH_TOKEN", level: "optional" },
      { key: "SENTRY_ORG", level: "optional" },
      { key: "SENTRY_PROJECT", level: "optional" },
    ],
  },
  {
    name: "PostHog",
    description: "User-level funnels (optional)",
    vars: [
      { key: "NEXT_PUBLIC_POSTHOG_KEY", level: "optional" },
      { key: "NEXT_PUBLIC_POSTHOG_HOST", level: "optional" },
    ],
  },
];

export type CheckResult = {
  group: string;
  key: string;
  level: CheckLevel;
  status: "set" | "missing";
  description?: string;
};

export type CheckSummary = {
  results: CheckResult[];
  requiredSet: number;
  requiredMissing: number;
  optionalSet: number;
  optionalMissing: number;
  ok: boolean;
};

export type CheckEnvOptions = {
  /** Raw .env file content used for duplicate-key detection. */
  source?: string;
  /** File label used in duplicate diagnostics (defaults to ".env"). */
  sourceName?: string;
};

function collectSafetyIssues(env: NodeJS.ProcessEnv, options: CheckEnvOptions): EnvValidationIssue[] {
  const issues: EnvValidationIssue[] = [];
  if (options.source) {
    const sourceName = options.sourceName ?? ".env";
    for (const duplicate of findDuplicateEnvKeys(options.source)) {
      issues.push({
        key: duplicate.key,
        description: `Duplicate key in ${sourceName} at lines ${duplicate.lines.join(", ")}`,
      });
    }
  }
  issues.push(...validateClerkKeyPair(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, env.CLERK_SECRET_KEY));
  issues.push(...validatePaddleEnvironment(env.PADDLE_ENV, env.NEXT_PUBLIC_PADDLE_CLIENT_KEY));
  return issues;
}

function pushSafetyIssues(results: CheckResult[], issues: EnvValidationIssue[]): number {
  for (const issue of issues) {
    results.push({
      group: "SAFETY",
      key: issue.key,
      level: "required",
      status: "missing",
      description: issue.description,
    });
  }
  return issues.length;
}

export function checkEnv(env: NodeJS.ProcessEnv = process.env, options: CheckEnvOptions = {}): CheckSummary {
  const results: CheckResult[] = [];
  let requiredSet = 0;
  let requiredMissing = 0;
  let optionalSet = 0;
  let optionalMissing = 0;

  const safetyIssues = collectSafetyIssues(env, options);
  const prodHosts = ["ep-long-tooth-ap5os155-pooler.c-7.us-east-1.aws.neon.tech",
    "ep-long-tooth-ap5os155.c-7.us-east-1.aws.neon.tech"];
  const dbUrl = env.DATABASE_URL ?? env.DATABASE_URL_UNPOOLED ?? "";
  const pointsAtProd = prodHosts.some((h) => dbUrl.includes(h));
  if (pointsAtProd && env.NODE_ENV !== "production") {
    results.push({
      group: "SAFETY",
      key: "DATABASE_URL",
      level: "required",
      status: "missing",
      description: "REFUSED: local env points at the PRODUCTION database. Use a dev branch (see .env.example).",
    });
    requiredMissing += 1 + pushSafetyIssues(results, safetyIssues);
    return { results, requiredSet, requiredMissing, optionalSet, optionalMissing, ok: false };
  }

  for (const group of ENV_GROUPS) {
    for (const v of group.vars) {
      const value = env[v.key];
      const isSet = typeof value === "string" && value.trim().length > 0;
      const status: CheckResult["status"] = isSet ? "set" : "missing";
      results.push({
        group: group.name,
        key: v.key,
        level: v.level,
        status,
        description: v.description,
      });
      if (v.level === "required") {
        if (isSet) requiredSet += 1;
        else requiredMissing += 1;
      } else if (isSet) {
        optionalSet += 1;
      } else {
        optionalMissing += 1;
      }
    }
  }

  requiredMissing += pushSafetyIssues(results, safetyIssues);

  return {
    results,
    requiredSet,
    requiredMissing,
    optionalSet,
    optionalMissing,
    ok: requiredMissing === 0,
  };
}

const COLOR = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
} as const;

const SYMBOL = {
  set: "[OK]",
  missing: "[--]",
  optionalSet: "[..]",
  optionalMissing: "[  ]",
} as const;

function supportsColor(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR === "1") return true;
  return Boolean(process.stdout.isTTY);
}

function paint(s: string, code: string, enabled: boolean): string {
  if (!enabled) return s;
  return `${code}${s}${COLOR.reset}`;
}

function formatRow(result: CheckResult, color: boolean): string {
  const isRequired = result.level === "required";
  let symbol: string;
  let label: string;
  if (result.status === "set") {
    symbol = SYMBOL.set;
    label = paint("set", COLOR.green, color);
  } else if (isRequired) {
    symbol = SYMBOL.missing;
    label = paint("missing", COLOR.red, color);
  } else {
    symbol = SYMBOL.optionalMissing;
    label = paint("optional", COLOR.yellow, color);
  }
  const key = result.key.padEnd(38);
  const lvl = isRequired ? "req " : "opt ";
  return `  ${symbol} ${key} ${lvl} ${label}`;
}

export function formatReport(summary: CheckSummary, opts: { color?: boolean } = {}): string {
  const color = opts.color ?? supportsColor();
  const lines: string[] = [];

  const banner = paint("Gauge - environment check", `${COLOR.bold}${COLOR.cyan}`, color);
  lines.push(banner);
  lines.push("");

  let currentGroup = "";
  for (const r of summary.results) {
    if (r.group !== currentGroup) {
      currentGroup = r.group;
      lines.push("");
      lines.push(paint(currentGroup, `${COLOR.bold}${COLOR.blue}`, color));
    }
    lines.push(formatRow(r, color));
    if (r.group === "SAFETY" && r.description) {
      lines.push(`    ${paint(r.description, COLOR.red, color)}`);
    }
  }

  lines.push("");
  lines.push(paint("Summary", `${COLOR.bold}${COLOR.cyan}`, color));
  lines.push(
    `  required: ${paint(`${summary.requiredSet} set`, COLOR.green, color)}, ` +
      paint(`${summary.requiredMissing} missing`, COLOR.red, color),
  );
  lines.push(
    `  optional: ${paint(`${summary.optionalSet} set`, COLOR.green, color)}, ` +
      paint(`${summary.optionalMissing} unset`, COLOR.yellow, color),
  );

  if (summary.ok) {
    lines.push("");
    lines.push(paint("All required env vars are set.", `${COLOR.bold}${COLOR.green}`, color));
  } else {
    lines.push("");
    lines.push(
      paint(
        `${summary.requiredMissing} required env var(s) missing. ` +
          "See .env.example for the full list.",
        `${COLOR.bold}${COLOR.red}`,
        color,
      ),
    );
  }

  return lines.join("\n") + "\n";
}

function main(): number {
  const envPath = '.env.local';
  config({ path: envPath });
  const source = existsSync(envPath) ? readFileSync(envPath, 'utf8') : undefined;
  const summary = checkEnv(process.env, { source, sourceName: envPath });
  process.stdout.write(formatReport(summary));
  return summary.ok ? 0 : 1;
}

if (require.main === module) {
  process.exit(main());
}
