# CLERK-CSP-CUSTOM-DOMAIN — sign-in skeleton hang (prod fix)

Date: 2026-12-21 · Route: `/sign-in`, `/sign-up` on usegauge.vercel.app

## Root cause (live-proven, 2026-12-21)

- Prod `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is `pk_live_…` encoding FAPI host
  `clerk.havegauge.in$` (base64 suffix). Page loads
  `https://clerk.havegauge.in/npm/@clerk/clerk-js@5/dist/clerk.browser.js`.
- That host is alive: JS 200 (`clerk-js@5.128.3`), `/v1/environment` 200,
  `instance_environment_type: production`, app "Gauge".
- Middleware CSP (`src/middleware.ts:109-131`) allowlists Clerk only as
  `*.clerk.com` / `*.clerk.accounts.dev`. `clerk.havegauge.in` matches
  neither in `script-src`, `connect-src`, `frame-src`, or `img-src`.
- Browser blocks `clerk.browser.js` → `<SignIn>` never hydrates → app's SSR
  `animate-pulse` skeleton (`aria-label="Loading sign in form"`) hangs forever.
- Same failure class as the 2026-08-16 Turnstile fix (`b46f84b`): CSP
  hardcoded to Clerk's *default* domains breaks when Clerk runs on a
  custom frontend-API domain. `/` is unaffected (no CSP header there);
  `/api/health` 200.

## Fix (one concern: CSP Clerk origin)

In `src/middleware.ts` only:

1. Add `clerkFrontendOrigin()` helper: derive FAPI host from
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (strip `pk_live_`/`pk_test_`,
   base64-decode with padding normalization, strip trailing `$`/path,
   hostname-validate), return `https://<host>`. Any failure → fall back to
   `https://clerk.havegauge.in` (current prod FAPI host).
2. Add the origin (deduped against the hardcoded fallback) to:
   `script-src`, `connect-src`, `frame-src`, `img-src`.
3. Keep every existing origin/directive byte-identical otherwise.

Deriving from the key prevents recurrence on the next domain/instance
change; the hardcoded fallback keeps prod working even if env decoding
ever fails at the edge.

## Tests

Extend `src/test/middleware-csp-clerk-captcha.test.ts` (existing text-pin
pattern) — pin: derivation helper present, fallback host present, and
`clerk.havegauge.in` referenced for script/connect/frame directives.

## Gate + ship

- `npx tsc --noEmit`, targeted vitest file, full `npx vitest run`,
  `npx next build` — then verify built app's `/sign-in` CSP header
  contains `clerk.havegauge.in` in all four directives.
- Single-concern commit; push; confirm Vercel prod deploy; re-probe
  `curl -sI https://usegauge.vercel.app/sign-in` for the fixed CSP.
  (Note: user must hard-refresh / new tab — old cached HTML still
  references the blocked script under the old CSP.)
- Update `docs/roadmap/DEVELOPMENT_FRONTIER.md` Recently Shipped row.
