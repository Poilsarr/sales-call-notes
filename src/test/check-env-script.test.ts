import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';

import {
  checkEnv,
  findDuplicateEnvKeys,
  formatReport,
  parseClerkKey,
  validateClerkKeyPair,
  validatePaddleEnvironment,
  type CheckSummary,
} from '../../scripts/check-env';

const clerkKey = (prefix: 'pk' | 'sk', mode: 'live' | 'test', host: string) =>
  `${prefix}_${mode}_${Buffer.from(`${host}$`).toString('base64').replace(/=+$/, '')}`;

const REQUIRED_KEYS = [
  'DATABASE_URL',
  'NEXT_PUBLIC_APP_URL',
  'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY',
  'CLERK_SECRET_KEY',
  'OPENAI_API_KEY',
  'GROQ_API_KEY',
  'HUBSPOT_CLIENT_ID',
  'HUBSPOT_CLIENT_SECRET',
  'SALESFORCE_CLIENT_ID',
  'SALESFORCE_CLIENT_SECRET',
  'TEAMS_CLIENT_ID',
  'TEAMS_CLIENT_SECRET',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'PADDLE_API_KEY',
  'NEXT_PUBLIC_PADDLE_CLIENT_KEY',
  'PADDLE_WEBHOOK_SECRET',
];

const buildEnv = (overrides: Record<string, string | undefined>): NodeJS.ProcessEnv => {
  const env: Record<string, string | undefined> = {};
  for (const key of REQUIRED_KEYS) {
    if (!(key in overrides)) {
      env[key] = `value-${key}`;
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) continue;
    env[k] = v;
  }
  return env as NodeJS.ProcessEnv;
};

const summarize = (s: CheckSummary) => ({
  requiredSet: s.requiredSet,
  requiredMissing: s.requiredMissing,
  optionalSet: s.optionalSet,
  optionalMissing: s.optionalMissing,
  ok: s.ok,
});

describe('check-env script', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('CHECK_ENV_TEST_') || REQUIRED_KEYS.includes(key)) {
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  it('marks ok=true when every required var is set', () => {
    const summary = checkEnv(buildEnv({}));
    expect(summarize(summary)).toEqual({
      requiredSet: REQUIRED_KEYS.length,
      requiredMissing: 0,
      optionalSet: 0,
      optionalMissing: expect.any(Number),
      ok: true,
    });
  });

  it('reports missing required vars and ok=false when keys are absent', () => {
    const summary = checkEnv(
      buildEnv({
        OPENAI_API_KEY: undefined,
        GROQ_API_KEY: undefined,
      }),
    );

    const missing = summary.results.filter((r) => r.status === 'missing' && r.level === 'required');
    expect(missing.map((r) => r.key).sort()).toEqual(['GROQ_API_KEY', 'OPENAI_API_KEY']);
    expect(summary.requiredMissing).toBe(2);
    expect(summary.ok).toBe(false);
  });

  it('treats empty string as missing', () => {
    const summary = checkEnv(
      buildEnv({
        HUBSPOT_CLIENT_ID: '',
        HUBSPOT_CLIENT_SECRET: '   ',
      }),
    );

    const hubspot = summary.results.filter((r) => r.group === 'HubSpot');
    expect(hubspot.find((r) => r.key === 'HUBSPOT_CLIENT_ID')?.status).toBe('missing');
    expect(hubspot.find((r) => r.key === 'HUBSPOT_CLIENT_SECRET')?.status).toBe('missing');
    expect(summary.ok).toBe(false);
  });

  it('does not include unset optional vars in requiredMissing', () => {
    const summary = checkEnv(buildEnv({}));
    expect(summary.requiredMissing).toBe(0);
    expect(summary.optionalMissing).toBeGreaterThan(0);
    const unset = summary.results.filter(
      (r) => r.status === 'missing' && r.level === 'optional',
    );
    expect(unset.length).toBe(summary.optionalMissing);
  });

  it('groups results under their category', () => {
    const summary = checkEnv(buildEnv({}));
    const groups = new Set(summary.results.map((r) => r.group));
    expect(groups).toContain('Core');
    expect(groups).toContain('AI');
    expect(groups).toContain('HubSpot');
    expect(groups).toContain('Salesforce');
    expect(groups).toContain('Microsoft Teams');
    expect(groups).toContain('Slack');
  });

  it('validates GOOGLE_REDIRECT_URI as an optional var in the Google group', () => {
    const summary = checkEnv(buildEnv({}));
    const google = summary.results.filter((r) => r.group === 'Google (Calendar)');
    const redirect = google.find((r) => r.key === 'GOOGLE_REDIRECT_URI');
    expect(redirect?.level).toBe('optional');
    expect(redirect?.status).toBe('missing');
    const required = google.filter((r) => r.level === 'required').map((r) => r.key).sort();
    expect(required).toEqual(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
  });

  it('handles a fully empty env without throwing', () => {
    const summary = checkEnv({} as NodeJS.ProcessEnv);
    expect(summary.ok).toBe(false);
    expect(summary.requiredSet).toBe(0);
    expect(summary.requiredMissing).toBe(REQUIRED_KEYS.length);
  });

  it('reads from process.env when no argument is passed', () => {
    process.env.DATABASE_URL = 'postgres://test';
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.GROQ_API_KEY = 'gsk-test';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_xyz';
    process.env.CLERK_SECRET_KEY = 'sk_test_xyz';

    const summary = checkEnv();
    const db = summary.results.find((r) => r.key === 'DATABASE_URL');
    const hubspot = summary.results.find((r) => r.key === 'HUBSPOT_CLIENT_ID');
    expect(db?.status).toBe('set');
    expect(hubspot?.status).toBe('missing');
  });

  it('refuses the production DATABASE_URL in non-production envs', () => {
    const summary = checkEnv(
      buildEnv({
        DATABASE_URL: 'postgresql://user:pass@ep-long-tooth-ap5os155-pooler.c-7.us-east-1.aws.neon.tech/neondb?sslmode=require',
      }),
    );
    const db = summary.results.find((r) => r.key === 'DATABASE_URL');
    expect(db?.group).toBe('SAFETY');
    expect(db?.status).toBe('missing');
    expect(db?.description).toMatch(/PRODUCTION database/);
    expect(summary.requiredMissing).toBe(1);
    expect(summary.ok).toBe(false);
    expect(summarize(summary)).toEqual({
      requiredSet: 0,
      requiredMissing: 1,
      optionalSet: 0,
      optionalMissing: 0,
      ok: false,
    });
  });

  it('allows the production DATABASE_URL when NODE_ENV=production', () => {
    const summary = checkEnv(
      buildEnv({
        DATABASE_URL: 'postgresql://user:pass@ep-long-tooth-ap5os155-pooler.c-7.us-east-1.aws.neon.tech/neondb?sslmode=require',
        NODE_ENV: 'production',
      }),
    );
    expect(summarize(summary)).toEqual({
      requiredSet: REQUIRED_KEYS.length,
      requiredMissing: 0,
      optionalSet: 1,
      optionalMissing: expect.any(Number),
      ok: true,
    });
  });

  it('produces a printable report with status text for every var', () => {
    const summary = checkEnv(buildEnv({}));
    const report = formatReport(summary, { color: false });
    expect(report).toContain('environment check');
    expect(report).toContain('DATABASE_URL');
    expect(report).toContain('HUBSPOT_CLIENT_ID');
    expect(report).toContain('Summary');
  });

  it('ok=false report flags the missing count in the footer', () => {
    const summary = checkEnv(buildEnv({ SALESFORCE_CLIENT_ID: undefined }));
    const report = formatReport(summary, { color: false });
    expect(report).toMatch(/required env var\(s\) missing/);
  });

  it('ok=true report prints a green-style success line', () => {
    const summary = checkEnv(buildEnv({}));
    const report = formatReport(summary, { color: false });
    expect(report).toContain('All required env vars are set.');
  });

  it('documents SALESFORCE_AUTH_URL (only name code reads), never SALESFORCE_LOGIN_URL; SF redirect unused-by-code', () => {
    const summary = checkEnv(buildEnv({}));
    const sf = summary.results.filter((r) => r.group === 'Salesforce');
    const auth = sf.find((r) => r.key === 'SALESFORCE_AUTH_URL');
    expect(auth?.level).toBe('optional');
    expect(auth?.description).toMatch(/Only name code reads|only.*reads/i);
    expect(sf.find((r) => r.key === 'SALESFORCE_LOGIN_URL')).toBeUndefined();
    const redirect = sf.find((r) => r.key === 'SALESFORCE_REDIRECT_URI');
    expect(redirect?.description).toMatch(/Unused-by-code/i);

    // .env.example stays consistent with check-env.
    const example = fs.readFileSync('.env.example', 'utf8');
    expect(example).toMatch(/^SALESFORCE_AUTH_URL=/m);
    expect(example).not.toMatch(/^SALESFORCE_LOGIN_URL=/m);
    expect(example).toMatch(/SALESFORCE_REDIRECT_URI/);
    expect(example).toMatch(/Unused-by-code/);
    // Read-by-code override vars remain documented in both surfaces.
    for (const key of ['TEAMS_PLANNER_PLAN_ID', 'HUBSPOT_REDIRECT_URI', 'TEAMS_REDIRECT_URI']) {
      expect(example, `.env.example should document ${key}`).toContain(key);
      expect(
        summary.results.some((r) => r.key === key),
        `check-env should list ${key}`,
      ).toBe(true);
    }
  });

  it('exposes TEAMS_PLANNER_PLAN_ID and PADDLE_ENV as optional vars in their groups', () => {
    const summary = checkEnv(buildEnv({}));
    const teams = summary.results.find((r) => r.group === 'Microsoft Teams' && r.key === 'TEAMS_PLANNER_PLAN_ID');
    const paddleEnv = summary.results.find((r) => r.group === 'Paddle' && r.key === 'PADDLE_ENV');
    expect(teams?.level).toBe('optional');
    expect(paddleEnv?.level).toBe('optional');
  });

  it('finds duplicate env keys with 1-based line numbers and ignores comments', () => {
    const source = [
      'DATABASE_URL=postgres://one',
      '# NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=commented',
      'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_first',
      'OTHER_KEY=1',
      'export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_second',
    ].join('\n');
    expect(findDuplicateEnvKeys(source)).toEqual([
      { key: 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', lines: [3, 5] },
    ]);
  });

  it('flags duplicate keys in a source file and surfaces the line numbers in the report', () => {
    const summary = checkEnv(buildEnv({}), {
      source: 'FOO=1\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=a\nbar=2\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=b',
      sourceName: '.env.local',
    });
    const safety = summary.results.filter((r) => r.group === 'SAFETY');
    expect(safety).toHaveLength(1);
    expect(safety[0].key).toBe('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY');
    expect(safety[0].status).toBe('missing');
    expect(safety[0].description).toContain('Duplicate key in .env.local at lines 2, 4');
    expect(summary.ok).toBe(false);
    expect(summary.requiredMissing).toBe(1);
    expect(formatReport(summary, { color: false })).toContain('Duplicate key in .env.local at lines 2, 4');
  });

  it('decodes Clerk keys to their FAPI host and validates a matching pair', () => {
    expect(parseClerkKey(clerkKey('pk', 'live', 'clerk.havegauge.in'))).toEqual({
      kind: 'publishable', mode: 'live', host: 'clerk.havegauge.in',
    });
    expect(parseClerkKey('value-NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY')).toBeNull();
    expect(parseClerkKey('pk_test_xyz')).toBeNull();
    expect(validateClerkKeyPair(
      clerkKey('pk', 'live', 'clerk.havegauge.in'),
      clerkKey('sk', 'live', 'clerk.havegauge.in'),
    )).toEqual([]);
  });

  it('flags Clerk key mode and FAPI-host mismatches', () => {
    const modeMismatch = validateClerkKeyPair(
      clerkKey('pk', 'test', 'clerk.havegauge.in'),
      clerkKey('sk', 'live', 'clerk.havegauge.in'),
    );
    expect(modeMismatch).toHaveLength(1);
    expect(modeMismatch[0].description).toMatch(/prefix mismatch/i);

    const hostMismatch = validateClerkKeyPair(
      clerkKey('pk', 'test', 'proper-marten-70.clerk.accounts.dev'),
      clerkKey('sk', 'test', 'clerk.havegauge.in'),
    );
    expect(hostMismatch).toHaveLength(1);
    expect(hostMismatch[0].description).toMatch(/FAPI hosts differ/);
    expect(hostMismatch[0].description).toContain('proper-marten-70.clerk.accounts.dev');
    expect(hostMismatch[0].description).toContain('clerk.havegauge.in');

    const wrongKind = validateClerkKeyPair(
      clerkKey('sk', 'test', 'clerk.havegauge.in'),
      clerkKey('sk', 'test', 'clerk.havegauge.in'),
    );
    expect(wrongKind.some((issue) => issue.description.includes('must start with "pk_"'))).toBe(true);
  });

  it('integrates Clerk mismatch checks into checkEnv and marks ok=false', () => {
    const summary = checkEnv(buildEnv({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: clerkKey('pk', 'test', 'proper-marten-70.clerk.accounts.dev'),
      CLERK_SECRET_KEY: clerkKey('sk', 'live', 'clerk.havegauge.in'),
    }));
    const safety = summary.results.filter((r) => r.group === 'SAFETY');
    expect(safety.map((r) => r.description).join('\n')).toMatch(/prefix mismatch/i);
    expect(safety.map((r) => r.description).join('\n')).toMatch(/FAPI hosts differ/);
    expect(summary.ok).toBe(false);
  });

  it('skips Clerk pair validation for unparseable placeholder keys', () => {
    const summary = checkEnv(buildEnv({}));
    expect(summary.results.filter((r) => r.group === 'SAFETY')).toEqual([]);
    expect(summary.ok).toBe(true);
  });

  it('validates PADDLE_ENV against the client token prefix', () => {
    expect(validatePaddleEnvironment('sandbox', 'test_abc')).toEqual([]);
    expect(validatePaddleEnvironment('production', 'live_abc')).toEqual([]);
    expect(validatePaddleEnvironment(undefined, 'test_abc')).toEqual([]);
    expect(validatePaddleEnvironment('sandbox', 'value-placeholder')).toEqual([]);

    const liveInSandbox = validatePaddleEnvironment('sandbox', 'live_abc');
    expect(liveInSandbox).toHaveLength(1);
    expect(liveInSandbox[0].key).toBe('NEXT_PUBLIC_PADDLE_CLIENT_KEY');
    expect(liveInSandbox[0].description).toMatch(/PADDLE_ENV is "sandbox".*live_/);

    const testInProd = validatePaddleEnvironment('production', 'test_abc');
    expect(testInProd[0].description).toMatch(/PADDLE_ENV is "production".*test_/);

    const invalidEnv = validatePaddleEnvironment('live', 'live_abc');
    expect(invalidEnv[0].key).toBe('PADDLE_ENV');
    expect(invalidEnv[0].description).toMatch(/must be "sandbox" or "production"/);
  });

  it('integrates Paddle environment mismatch into checkEnv and keeps the production DB refusal', () => {
    const summary = checkEnv(buildEnv({
      PADDLE_ENV: 'production',
      NEXT_PUBLIC_PADDLE_CLIENT_KEY: 'test_fixture',
    }));
    const safety = summary.results.filter((r) => r.group === 'SAFETY');
    expect(safety).toHaveLength(1);
    expect(safety[0].description).toMatch(/PADDLE_ENV is "production".*test_/);
    expect(summary.ok).toBe(false);

    const prodDb = checkEnv(buildEnv({
      DATABASE_URL: 'postgresql://user:pass@ep-long-tooth-ap5os155-pooler.c-7.us-east-1.aws.neon.tech/neondb',
      PADDLE_ENV: 'production',
      NEXT_PUBLIC_PADDLE_CLIENT_KEY: 'test_fixture',
    }), {
      source: 'PADDLE_ENV=sandbox\nPADDLE_ENV=production',
      sourceName: '.env.local',
    });
    const prodSafety = prodDb.results.filter((r) => r.group === 'SAFETY');
    expect(prodSafety).toHaveLength(3);
    expect(prodSafety[0].description).toMatch(/PRODUCTION database/);
    expect(prodSafety.map((r) => r.description).join('\n')).toContain('Duplicate key in .env.local at lines 1, 2');
    expect(prodSafety.map((r) => r.description).join('\n')).toMatch(/PADDLE_ENV is "production".*test_/);
    expect(prodDb.requiredMissing).toBe(3);
    expect(prodDb.ok).toBe(false);
  });
});
