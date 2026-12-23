# ROCKSOLID-E2E — Extension dashboard bug + end-to-end product hardening

Date: 2026-12-22. Orchestrator: main session. Pattern: explore wave (4 agents, done) →
this plan → execute wave (4 workers, disjoint files) → verifier agent (separate) →
judge agent (separate) → owner review. One concern per commit; gate = tsc/eslint/vitest/build.

## Evidence summary (explore wave, file:line in agent reports)

Main bug: extension → `/sign-in?redirect_url=/app/record?liveSessionId=ext-meeting-*&source=extension`
→ Clerk timeout card. Extension URL building, middleware redirect, `/app/record` handling are CORRECT.
Root cause is Clerk origin rejection on `usegauge.vercel.app` (see Phase 0) + extension
conflating API-key-valid with web-session-valid (fixable in code, Worker A).

## Phase 0 — OWNER / dashboard-only (no code can fix; blocks the reported bug)

Do these in dashboards, then tell the orchestrator; verifier re-checks what it can via code/curl:

1. **Clerk (production instance):** Domains → register satellite domain `usegauge.vercel.app`
   for the FAPI/custom domain `clerk.havegauge.in` — OR serve prod from `app.havegauge.in`
   (which curl-verifies OK) and update `NEXT_PUBLIC_APP_URL`, extension constants, Vercel domain.
   Evidence: `docs/roadmap/DEVELOPMENT_FRONTIER.md:46` — `/v1/client` 400 `origin_invalid`
   for vercel.app origin, 200 for app.havegauge.in.
2. Verify deployed SHA ≥ `3f95ee7`; prod `/sign-in` response CSP contains `clerk.havegauge.in`
   in script/connect/frame/img directives.
3. Verify Vercel env pair: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (pk_live_…havegauge.in…) and
   `CLERK_SECRET_KEY` are the SAME Clerk instance (`src/middleware.ts:7-16`).
4. **Paddle:** `PADDLE_*_PRICE_ID`s set and matching $9/$29 products, `NEXT_PUBLIC_PADDLE_CLIENT_KEY`
   same environment, `PADDLE_WEBHOOK_SECRET` set, webhook subscribed to
   past_due/paused/refunded in addition to current events.
5. **Salesforce:** decide — provide `SALESFORCE_CLIENT_SECRET` if the connected app is
   confidential, else rely on Worker D's PKCE refresh (`refresh_token` grant with public client).
6. **Deepgram:** confirm `DIARIZATION_PROVIDER=deepgram` + `DEEPGRAM_API_KEY` in prod
   (else diarization is heuristic — Worker B now flags this in responses).

## Phase 1 — Code P0s (execute wave)

Shared constraints for ALL workers:
- Preserve the pre-existing dirty tree (video-pipeline arc): additive LinkedIn/X in
  `src/app/api/integrations/route.ts` + `src/lib/integrations/token-refresh.ts`, CSP
  `media-src …public.blob.vercel-storage.com` in `src/middleware.ts`. Never revert/stage
  unrelated files. Edit only your assigned files (+ your own new tests).
- No schema migrations in this phase unless your assigned fix is impossible without one;
  if so, STOP that item, document in your report (don't half-migrate).
- No new corpses: don't leave the dead queue/worker question half-wired (Phase 2 item).
- Run your scoped tests before returning; report exact commands + results.
- `git diff -- <your files>` sanity-check before finishing; report changed files list.

### Worker A — Auth surface, middleware, extension auth, dashboard small defects
Files: `src/middleware.ts`, `src/app/welcome/page.tsx`, `extension/popup.js`,
`extension/background.js`, `extension/shared.js` (only if needed), `src/app/app/calls/page.tsx`,
`src/app/api/history/route.ts`, `src/app/settings/page.tsx` (only the :364 href),
`src/components/transcript-viewer.tsx` (only download button), tests under `src/test/`
(middleware/extension/calls — new files named `*.rocksolid.test.*` or extend existing
extension/middleware tests; do NOT edit tests owned by other workers if avoidable — prefer new files).

Fixes:
1. Middleware divergence P0: `isPublicApi` must include anonymous-but-verified endpoints so
   matcher doesn't 401 them first: `POST /api/leads`, `POST /api/slack/events`,
   `POST /api/slack/commands`, `GET /api/user/export/download` (HMAC token in-route),
   `GET /api/extension/download` (no auth in-route by design). Keep matcher exclusions consistent.
2. Remove format-only bearer bypass for HTML page requests (keep for `/api/*` where
   per-route `resolveRequestUser` validates against DB). Add `/admin`, `/onboarding`,
   `/welcome` to matcher+protected set appropriately; `/welcome` signed-out → redirect to
   sign-in instead of infinite syncing. Rate-limit or gate `POST /api/pricing-preview`
   (matcher-excluded): require Clerk session or rate-limit via existing `checkRateLimit`.
3. Extension auth-split P1: `popup.js` must await `CHECK_AUTH` before deciding (don't skip
   on cached `signed_in`); `background.js` must NOT preserve web `signed_in` on
   network-failure/API-key-validation only — separate `apiKeyValid` from `webSessionValid`;
   when web session invalid, Dashboard button → `buildSignInUrl(buildLiveRecordUrl(...))`.
4. Calls search P1: remove client-side filename-only re-filter (trust server transcript
   search), debounce input, add `take/skip` pagination to `history/route.ts` + Load-more
   (bound the unbounded full-transcript findMany; select only needed fields if schema allows).
5. P2 quick: settings `:364` `/user-profile` → correct route; transcript-viewer download
   button gets a real handler (download transcript text) or disabled-with-tooltip — prefer real.

### Worker B — Pipeline honesty: captions→Call, recall import, degraded analysis, diarization flag
Files: `src/app/api/transcribe/route.ts`, `src/app/api/analyze/route.ts`,
`src/services/ai/analysis.ts`, `src/app/api/webhooks/recall/route.ts`, `src/services/recall.ts`
(only if needed), `src/services/ai/transcription-v2.ts` (only chunking error clarity),
new tests `src/test/rocksolid-pipeline.test.ts` (+ recall/captions cases).

Fixes:
1. Captions path P0: when transcribe route receives caption text for a session, create a real
   `Call` row (user resolved as route already does), run the existing analysis service on the
   transcript, persist summary/etc. with existing schema fields only, return the REAL db call
   id. Extension must stop fabricating `callId=sessionId` and only notify "Analysis Ready"
   when the response contains a real call id + `analysisAvailable:true` in the honest sense
   below. (Extension files are Worker A's — coordinate via this contract: transcribe response
   keeps `{transcript, source, sessionId}` and ADDS `{callId, analysisAvailable}`; Worker A
   reads the plan for the contract. If analysis throws, still create the Call with transcript
   and `analysisAvailable:false` — honest partial success, never fake success.)
2. Recall webhook P0: on completed bot with `transcriptUrl`, fetch it (bounded timeout),
   extract text tolerantly (plain text / JSON transcript shapes), create Call, run analysis
   same as above, link bot→call if schema has a field (else store transcript on bot record
   surface). Do NOT default unknown statuses to `"done"`. Fetch/parse failure → leave bot in
   a visible non-done state + log; never mark done without a Call.
3. Degraded analysis P0: JSON-parse failure in `analysis.ts` must throw (not `{}`→zeroed
   defaults disguised as real). Route-level degradation: persist Call but response
   `analysisAvailable:false` + `analysisDegraded:true` (replace hardcoded `true`).
   Keep exported function signatures compatible for other callers (grep callers first).
4. Diarization P2-in-this-phase: `finally` unlink temp wav; response gains
   `diarization: "live" | "fallback"` so fallback heuristic is never silent.
5. Auto-CRM surfacing: in analyze auto-sync block, set `crmSynced` on success (same field
   manual path sets), collect per-provider errors into response `crmErrors: string[]`
   (don't fail the call). Keep CRM service signatures unchanged (Worker D owns them).
6. Non-WAV >25MB: keep hard fail but make it an explicit typed error/message
   (`TRANSCRIPTION_FILE_TOO_LARGE_UNCONVERTED`) surfaced in response — real transcode-chunk
   is Phase 2.

### Worker C — Billing webhook lifecycle, usage-count bug, price-ID guards, paid gates
Files: `src/app/api/paddle/webhook/route.ts`, `src/app/api/billing/route.ts`,
`src/app/api/billing/cancel/route.ts`, `src/lib/entitlements.ts`, `src/lib/plans.ts`
(only guard/exports), `src/app/api/calls/[id]/sync-crm/route.ts` (plan gate only),
`src/app/api/team/route.ts` (owner seat check + transaction), `src/components/pricing-client.tsx`
(render-crash → error state only), `src/app/pricing/page.tsx` (only price-id injection),
new tests `src/test/rocksolid-billing.test.ts`.

Fixes:
1. Webhook swallow P0: do not return 200 when processing throws — return 500 so Paddle
   retries; ensure a recorded-but-failed event does NOT dedup-block the retry (record after
   success, or delete/mark-failed on catch — within existing schema; no migration).
   Dedup key must not drop plan changes: include plan/status in dedup comparison so
   Pro→Business `active` upgrade processes.
2. Lifecycle P0: handle `past_due` (grace: keep plan, set status flag fields that exist;
   no instant FREE downgrade), `paused`, `resumed`/`activated`, `transaction.refunded`
   (→ FREE + revoke API keys if a revoke helper/field exists in schema; else documented).
   Cancel must find user by subscription id OR custom data fallback.
3. Usage count P0: `billing/route.ts` count by DB user id (resolve Clerk→DB user first),
   not Clerk id. Fix `entitlements.ts` upload/minute checks to take server-derived usage.
4. Price IDs P0: call `assertPriceIdsConfigured()` in the checkout-creation path
   (`POST /api/billing` and/or pricing page server component) so missing IDs fail loudly
   server-side; pricing-client render-throw → captured error state UI; checkout validates
   non-empty priceId before opening Paddle.
5. Paid gates P0: `sync-crm` route requires CRM plan feature (find exact feature key in
   `plans.ts`; use existing `checkFeatureAccess`); remove auto-create-team bypass or gate it
   by owner plan. Team invite: check OWNER's plan + wrap count-then-create in `$transaction`.
6. Cancel P1: don't fabricate local +30d ignoring Paddle response — use Paddle's
   `currentPeriodEndsAt` from response when present; don't set status=canceled immediately
   if period-end is in future (status stays active-until-period-end semantics using existing
   fields). Self-downgrade to free must also call Paddle cancel (or be removed server-side).
7. API-key-after-downgrade P1: on cancel/refund webhook to FREE, revoke ApiKey rows
   (existing schema fields) if present.

### Worker D — CRM sync correctness: Salesforce refresh, HubSpot dedupe, Teams honesty, connect gates
Files: `src/lib/integrations/token-refresh.ts` (preserve dirty LinkedIn/X additions),
`src/app/api/integrations/route.ts` (preserve dirty additions; plan-gate connect endpoints),
`src/services/crm/hubspot.ts`, `src/services/crm/salesforce.ts`, `src/services/crm/teams.ts`,
`src/app/api/calls/[id]/sync-crm/route.ts` is Worker C's — DO NOT edit; you own the services.
New tests `src/test/rocksolid-crm.test.ts`.

Fixes:
1. SF refresh P0: PKCE public-client refresh must work WITHOUT client secret
   (`grant_type=refresh_token&client_id&refresh_token`); store `expiresAt` from callback
   `expires_in` when present; `refreshIntegrationToken` must attempt refresh when token
   expired-or-unknown-expiry-and-refresh-token-exists instead of returning stale forever
   (careful: don't break HubSpot/Google paths; preserve LinkedIn/X dirty code).
2. HubSpot P1: search contact by email before create (reuse if found); associate created
   Deal to Contact (HubSpot v4 associations or `associations` param — use API your code
   already calls); missing-email → explicit error, never junk `"Contact Name"`/`""` contact.
   Surface provider status+body in thrown error message (prefix `HubSpot:`).
3. Salesforce P1: remove non-standard `Opportunity.ContactId`; after Opportunity create,
   POST `OpportunityContactRole` linking Contact. Surface provider errors likewise.
4. Teams P1: Planner task requires `planId` — read from integration config if stored, else
   env `TEAMS_PLANNER_PLAN_ID`; if absent throw explicit `Teams Planner not configured
   (planId missing)` instead of guaranteed Graph 400. Wire `refreshIntegrationToken` for
   teams in sync path if the existing helper allows without touching Worker C's route —
   if it requires route changes, document instead.
5. Connect gates P0 (integrations route only): OAuth connect initiation for
   hubspot/salesforce/teams/slack requires the matching plan feature via Worker C's
   entitlements contract — use `checkFeatureAccess(user, feature)` already imported/existing
   in codebase; find exact feature keys in `plans.ts`. If a provider has no feature key,
   gate hubspot/salesforce/teams on the CRM feature, slack on existing slack feature if any.

## Phase 2 — documented deferrals (judge must NOT pass these as done)
- Async queue/worker resurrection vs deletion decision (`queue.ts`/`worker.ts` dead code).
- Full minute-limit enforcement in analyze/upload-url (needs duration metadata pre-upload).
- Non-WAV >25MB chunked transcription without ffmpeg.
- Schema migrations: `PaddleEvent.processedAt`, subscription `periodEnd/graceUntil`,
  unique paddleSubscriptionId, plan/status enums.
- Orphan presigned-blob cleanup cron; Deepgram label-containment hit-rate verification
  (needs live creds); Enterprise/SSO is marketing-only until Clerk Enterprise.

## Gates (verifier agent, separate from workers)
`npx tsc --noEmit`, `npx eslint` on changed files, `npx vitest run` (full),
`npx next build`. Plus curl checks if a local server is run: signed-out
`POST /api/leads` NOT 401-from-middleware, `/sign-in` on localhost loads Clerk form.
Verifier does NOT trust worker reports; re-runs everything, diffs per-file ownership.

## Judge criteria
Pass requires: all Phase-1 P0 items implemented with tests, gates green, no dirty-tree
clobbering, no fake-success paths remaining (captions/recall/degraded), Phase 0 checklist
handed to owner verbatim. Fail → fallback worker dispatched with judge's defect list.
