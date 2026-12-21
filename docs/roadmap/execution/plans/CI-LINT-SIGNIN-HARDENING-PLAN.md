# CI-LINT + SIGNIN-HARDENING — everything end-to-end (2026-12-22)

Follow-up to CLERK-CSP-CUSTOM-DOMAIN (2d331b3, live). Two single-concern
commits, sequential pushes. Working tree has unrelated user WIP (video
pipeline etc.) — executors touch only their assigned files; commits stage
only their hunks/files.

## Commit 1 — fix(lint): ignore vendored demo assets

CI/Awaken red since d2794c9: `npm run lint` (`eslint .`, ci.yml:70-79,
awaken.yml:34-45) reports 8 `react-hooks/rules-of-hooks` errors, all in
vendored `demos/gauge-aftercall-3d/assets/three.module.js` (Three.js's
internal `useMultisampledRTT`) + 1 warning in `three.core.js`. Identical
failure verified on parent af6f945 — pre-existing, unrelated to 2d331b3.

Fix: add `"demos/**/assets/**"` to `ignores` in `eslint.config.mjs:12`.
Covers all six tracked vendored files (three.* + gsap.min.js copies) and
future ones; every JS file under demos/ lives in an assets/ dir, so zero
first-party code loses lint coverage. Expected post-fix: `eslint .`
exits 0 with only 6 pre-existing unrelated warnings (img-element ×3,
exhaustive-deps, no-head-element in .agents template, anonymous-export).

## Commit 2 — fix(auth): sign-in/sign-up load-timeout error state

Both pages gate rendering on Clerk `useAuth().isLoaded` with no escape:
sign-in `page.tsx:82-97`, sign-up analogous. Any future ClerkJS load
failure (CSP regression, CDN outage, blocked third party) reproduces the
2026-12-21 infinite pulse-skeleton hang silently.

Fix (both pages, minimal, mirroring existing structure; refined by
explore wave 2026-12-22):
- `CLERK_LOAD_TIMEOUT_MS = 10_000` + `useState` timedOut + `useEffect`
  timer active only while `!isLoaded` (cleared on load/unmount). Render
  condition stays `timedOut && !isLoaded` so a late Clerk resolve always
  wins over the error card (self-healing, no error flash).
- On timeout while still `!isLoaded`: error card inside the existing
  gate, same page chrome, styled like `AlreadySignedInCard`
  (`role="alert"`, red icon): heading "This is taking longer than usual",
  "We couldn't load the sign-in form. Check your connection and try
  again." (sign-up noun swaps), orange primary "Try again" button →
  `window.location.reload()` (dashboard/page.tsx precedent).
- Already-signed-in branch, skeleton, Suspense fallback otherwise
  unchanged. No shared-shell extraction (files intentionally duplicate).

Tests: text-pin regression file (repo pattern) asserting both pages
contain the timeout copy, the 10_000ms timer, cleanup, and reload retry;
existing suites must stay green. Behavioral proof: Playwright locally
with Clerk JS route blocked → timeout card appears ~10s; plus prod E2E
post-deploy with healthy Clerk.

## Gate + ship + E2E

- Per commit: tsc, targeted tests, full vitest for commit 2, `next build`,
  `npx eslint .` exit 0 (commit 1 and after).
- Push each commit sequentially to main; standing verification agent
  watches CI/Awaken for each SHA.
- After commit 2 deploy: browser E2E (Playwright, prod
  usegauge.vercel.app/sign-in + /sign-up): real Clerk form fields render
  (not skeleton) within seconds, no CSP violations in console. No
  credentials submitted.
- Owner-only residual: if E2E still fails post-deploy, check Clerk
  dashboard production instance allowed origins include
  `https://usegauge.vercel.app` (not settable from this repo).
- Frontier row update with commit 2.
