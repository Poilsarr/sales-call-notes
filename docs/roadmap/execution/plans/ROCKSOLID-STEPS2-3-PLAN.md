# ROCKSOLID Steps 2–3 — converged execution plan

**Date:** 2026-12-23 · **Supersedes for Steps 2–3:** [ROCKSOLID-HANDOFF.md](ROCKSOLID-HANDOFF.md) Resume plan §2–3 (lines 66–77)
**Sources:** 4-explorer wave (`ses_d5bfe2ef5ffeenm9KPsUu0fp77` auth/billing, `ses_d5bfe2ef4ffeZ8gOJiKNKb79dm` CRM, `ses_d5bfe2ef4ffdaQfWUfFvorNNXJ` recording/Recall, `ses_d5bfe2ef3ffepr7dDL7vj0JLkk` quota/retention) + orchestrator path verification. Step 1 (extension hotfix) already shipped as `4867d8c`; nothing below is committed yet.

## Verified disputed paths (orchestrator-confirmed)

| Claim | Verdict |
|---|---|
| `src/services/queue.ts` | **Exists** (76 lines, 6 BullMQ queues `:29-34`; `enqueueDataExport:71-76`). But only ONE live caller in `src/` (`api/user/export/route.ts:25`); `enqueueTranscription/Analysis/Score/Enrich/CrmSync` have **zero callers** — pipeline runs inline. `enqueueCrmSync` puts raw `accessToken` in job payload (`:64-65`). |
| `src/services/worker.ts` (consumer) | **Never imported/run** anywhere (`src/`, `scripts/`, `vercel.json`); no long-lived process on Vercel. Even GDPR export enqueue has no production consumer (download route rebuilds on demand, `api/user/export/download/route.ts:66-67`). `analysis-score`/`analysis-enrich` queues have no workers; `user-delete` worker (`worker.ts:207`) has no queue. |
| Diarization module | **`src/services/ai/diarization.ts`** — not `src/lib/…`. `DiarizationService:26`, Deepgram-only (`nova-2`, `diarize:true`); sole caller `api/analyze/route.ts:344`, gated on `DIARIZATION_PROVIDER=deepgram` + `DEEPGRAM_API_KEY` (`:338-340`), pause-gap fallback otherwise. Captions + Recall paths hardcode `"fallback"` and write zero Speaker rows; there is no `api/import` route. |
| `buildUserExport` | `src/lib/gdpr-export.ts:15`, owner-scoped, includes archived calls. Wired from worker (`worker.ts:170`) and download route (`download/route.ts:67`). |

## Decisions taken (owner said "go" with recommended defaults, 2026-12-23)

1. **D-QUOTA = B** — rolling visible retention only: never hard-block; keep most-recent 5 visible, archive oldest, restorable; retire the monthly-count promise. (Explorer 4 recommendation: matches `call-retention.ts`, archived UI, FAQ "archived — never deleted"; smallest honest change.) Revisit if owner prefers A/C.
2. **D-QUEUE = retire** — delete `src/services/queue.ts` + `src/services/worker.ts` (dead BullMQ paths, token-in-payload `enqueueCrmSync`); rewire GDPR export to work without a worker (synchronous token issuance; download route already rebuilds on demand).
3. **D-RECALL-ACK = 503 on transient failure** — let Svix redeliver; keep BotSession `pending` + error persisted. (Persist-and-ack sweeper deferred.)
4. **D-LIVE-PADDLE** — sandbox orphan cleanup remains owner-side; runbook corrected (`PADDLE_ENV=production`, not `live`/unset).

## Decisions needed from owner (gate Wave 1)

1. **D-QUOTA (Step 3):** A = monthly hard cap only · B = rolling visible retention only (recommended by explorer 4: matches `call-retention.ts`, archived UI, FAQ "archived — never deleted"; smallest honest change) · C = both. Today the code is a broken mix: monthly quota helpers (`checkFeatureAccess("upload_audio")`, `isAtCallLimit`) have **zero production callers**, `enforceCallRetention` runs only on analyze, archived flags never reset at month boundary, upgrade never bulk-unarchives — contradicting `pricing-client.tsx:46`.
2. **D-QUEUE:** retire `worker.ts` + dead queues (recommended) vs stand up a long-lived worker host. Blocks Recall durable-ack design and GDPR export consumer question.
3. **D-RECALL-ACK:** 503-on-transient-failure (let Svix retry) vs persist-and-ack + cron sweeper over `BotSession` pending rows.
4. **D-LIVE-PADDLE:** sandbox orphan cleanup (`user_3DhX…`, `user_3DyG…`, handoff:39) before live switch; fix runbook — code requires `PADDLE_ENV=production` exactly (`src/lib/paddle.ts:13`), **not** `live`/unset as handoff:40 says.

## Wave 0 — owner credentials/infra (blocks all live proof)

| Gate | Needed | Why / hazard |
|---|---|---|
| Clerk matched `pk_live`+`sk_live` pair + dedicated test user, on isolated env | Local `.env.local` effective pair is `pk_test` (line 11) + `sk_live` = guaranteed login failure; **local `DATABASE_URL` is the prod Neon pooler — never run auth journeys against it.** Use a Neon branch/test DB. |
| Paddle sandbox on staging (not prod webhook/DB) | Sandbox products/prices, test card, dashboard force pause/resume/past-due/refund. |
| HubSpot / Salesforce / Teams / Slack sandboxes | HubSpot pipeline must contain `appointmentscheduled` (`crm/hubspot.ts:151`) + transcript email; SF PKCE public-client dev org respecting validation rules; Teams work/school tenant + `Tasks.ReadWrite` consent + Planner plan; Slack test workspace. Prod `ENCRYPTION_KEY` must be set or integration tokens store plaintext (`config-crypto.ts:17-27`). |
| Recall isolated workspace | `RECALL_API_KEY`, webhook dest `www.havegauge.in/api/webhooks/recall`, test meeting. Native deliveries are Svix-signed — current handler is plain HMAC (`services/recall.ts:205-221`) and will 401 them. |
| Real Meet/Zoom/Teams + Deepgram prod env | Synthetic recording E2E; confirm `DIARIZATION_PROVIDER=deepgram`+key set in target env or diarization silently falls back. |

## Wave 1 — code-now (no credentials), 4 disjoint workers

### W1 Auth/billing hardening
- **C1** Env-pair validator in `scripts/check-env.ts` (presence-only today `:184-205`): duplicate-key detection, `pk_*/sk_*` prefix + decoded FAPI-host equality, `PADDLE_ENV`↔token-prefix agreement, prod-DB-host refusal. Would have caught `.env.local:2,3,11`.
- **C2** Sign-up redirect parity: sign-up ignores params (`sign-up/page.tsx:147` hardcoded `/app`); pricing sends `?redirect=/pricing` (`pricing-client.tsx:235`) into the void. Parse safe `redirect_url` like sign-in (`:34-40`); fix caller param name; preserve through `/app` layout backstop (`app/layout.tsx:11`).
- **C3** Entitlement reconciliation: `/api/billing/sync` is DB-read-only — one missed webhook = permanently stuck. Extract shared `applySubscriptionState`, fetch subscription by stored id in sync (+/or cron sweep), reuse stale guard (`webhook/route.ts:176-185`).
- **C4** Paused/refunded dead-end: checkout 409s any non-canceled sub (`checkout/route.ts:36-41`) → mailto (`billing/page.tsx:219-225`). Allow re-checkout for paused/refunded; surface resume/update-payment; note resume-after-pause leaves revoked keys revoked.
- **C5** `transaction.payment_failed` subscribed but unhandled (receipted no-op) — handle (audit, rely on past_due) or unsubscribe.
- **C6** Serializable `P2034` retry wrapper for team invite + webhook (`team/route.ts:219` generic 500 today).
- **C7** E2E journeys in `e2e/gated-pages.spec.ts`: add `/app`, `/app/record` return, already-signed-in, sign-out, legacy-host. Wire `E2E_TEST_USER_*` in CI after Wave 0.

### W2 Recording / Recall / diarization
- **R1** Svix verification + native payload contract (`webhooks/recall/route.ts`, `services/recall.ts:205-221`): `svix-id/timestamp/signature`, `whsec_` base64 HMAC; map native event → artifact retrieval by ID via Recall API. Keep legacy HMAC as transition fallback.
- **R2** Durable ack per D-RECALL-ACK: today transient failures ack **200** (`recall/route.ts:309-315`) which suppresses redelivery — no queue/cron sweeper exists.
- **R3** Recall idempotency: add `Call.recallBotSessionId String? @unique` + migration, P2002-converge (mirror `captionSessionKey`, `transcribe/route.ts:206-215`); retire `tags` check-then-create race (`recall/route.ts:171-198`, `Call.tags` has no unique constraint).
- **R4** `createBot` delivery config (`services/recall.ts:63-67` sends only `{meeting_url, bot_name, metadata}`) — include recording/transcript config so the expected artifact exists.
- **R5** Caption speaker retention (new finding): `normalizeCaptionBatch` (`extension/shared.js:115-124`) and `buildFinalizeTranscriptText` (`:193-199`) drop `speaker`; captions branch writes no Speaker rows (`transcribe/route.ts:184-205`). Mirror `offscreen.js:398-400`; same for Recall word runs (`services/recall.ts:144-157`).
- **R6** Queue fate per D-QUEUE: delete dead queues/worker + token-in-payload `enqueueCrmSync`, or wire real producers/consumer. Also fix/wire GDPR export consumer or drop the queue path (download rebuilds on demand anyway).

### W3 CRM/OAuth idempotency + unification
- **M1** Retry protection (handoff:70 gate): stamp intermediate IDs immediately (HS deal, SF opportunity, Teams task) and/or per-provider ledger (schema `prisma:98-100` is single-record — HS+SF auto-loop overwrites). Today: fail-after-create retries duplicate on all three providers; no existing-stamp pre-check in `sync-crm/route.ts:51-101`. Add SF Contact search-before-create (mirror `hubspot.ts:75-76`).
- **M2** Fix worker auto-sync (`worker.ts:98-149`: no plan gate, results discarded, no stamp, call built without `id`) or delete Path B; add `teams` to analyze auto-sync loop (`analyze/route.ts:744-746` is HS/SF only) with plan gate.
- **M3** Per-provider plan gate on manual sync (`sync-crm/route.ts:32` ← `PROVIDER_FEATURE` map `integrations/route.ts:98-103`).
- **M4** 401→force-refresh→retry-once + refresh concurrency guard (`token-refresh.ts:41-80`; HS missing-`expiresAt` never refreshes `:43`).
- **M5** Teams Planner planId setter (ADMIN API preserving encrypted tokens; nothing sets `config.planId` today — only DB/`TEAMS_PLANNER_PLAN_ID` env, missing from `.env.example`/`check-env.ts`).
- **M6** Teams health probe replacing `not_supported` (`integrations/[id]/test/route.ts:111-118`); Slack manual-push plan gate (`api/slack/route.ts` has none); best-effort provider token revocation on disconnect (`integrations/route.ts:738-748`).
- **M7** Env/docs reconciliation: unread vars (`HUBSPOT_REDIRECT_URI`, `SALESFORCE_LOGIN_URL` vs code's `SALESFORCE_AUTH_URL`), `INTEGRATIONS.md` legacy host + missing `Tasks.ReadWrite`/`crm.objects.notes.write`, one canonical Teams flow (unified export vs dedicated callback).

### W4 Quota/retention + surfaces (after D-QUOTA)
- **Q1** Enforcement per option (explorer 4 §6 matrix): wire chosen meter pre-create into analyze, transcribe captions, Recall, `POST /api/calls`, `POST /api/history` (+`/api/v1/bots` if counted); retire/extend `enforceCallRetention` (`call-retention.ts:17-46`, today analyze-only `:841`). Copy fixes: `pricing-tiers.ts:27-36`, `pricing-client.tsx:41-46`, `billing/page.tsx:169-173`, `usage-limit-banner.tsx:38-45`.
- **Q2** Restoration: upgrade bulk-unarchive (webhook `paddle/webhook/route.ts:187-198` or lazy) + month-boundary behavior per option; align restore route meters.
- **Q3** Minutes/duration: persist `duration` on analyze create (absent today `analyze/route.ts:584-622`); enforce `minuteLimit`/`callDurationLimit` pre-transcription; define caption/Recall minute rule.
- **Q4** Register `/api/cron/retention` in `vercel.json:8-13` (only weekly-email digest is scheduled today); loop `PAGE_SIZE=50`; presigned-orphan blob sweep.
- **Q5** Surface fixes: `canManageCall` OWNER exclusion (`call-access.ts:28`, team page `team/page.tsx:218` vs hierarchy `rbac.ts:5-10`); archived-but-public shares (`share/[id]/page.tsx:41`); no Billing nav item (`app-sidebar.tsx:39-51`).

## Wave 2 — integrated local gates (orchestrator-run)
`git diff --check` → `npx tsc --noEmit` → `npx vitest run` → `npx next build` → extension `node --check` ×7 + `node scripts/package-extension.mjs` (only if extension touched). Per CLAUDE.md standing rule: dedicated verification agent on every commit/push, watch CI/Awaken for the SHA. Keep this release separate from the dirty video-pipeline arc (single-concern commits).

## Wave 3 — live sandbox proof (Wave 0 gates required)

| Journey | Acceptance (abridged; full lists in explorer reports) |
|---|---|
| Clerk | First sign-in lands on `redirect_url` target with real-email DB row; already-signed-in auto-redirects no loop; sign-out → `/app` 307s to sign-in; legacy host 307 preserves path+query. |
| Paddle | Sandbox checkout → plan persisted + gates flip UI **and** API; duplicate event deduped, stale event ignored; cancel-at-period-end/pause → FREE + keys revoked; past_due retains plan; approved-full refund → FREE; revoked key 401 with session still works; seat contention: one 200 + one clean 403; pre-fix event → `PADDLE_WEBHOOK_ORPHAN`, plan untouched. |
| CRM (per provider) | OAuth consent → encrypted Connected; force-expired token refreshes; manual + auto sync create exactly one record and `Call.crmRecordId` equals provider ID; fail-after-create retry = still exactly one record (M1 gate); downgrade → 403/skip; cross-workspace → 403/404. |
| Recording | Per platform: 2 named speakers → exactly one Call, `Name:` transcript lines, Speaker rows (audio path), playback/download works (paid), denied-mic guidance with no Call, mid-PUT kill → retry → still one Call, analysis-down → saved-not-"Analysis Ready". |
| Recall | Real bot (`mode:"recall"`, not `pending_manual`) → Svix delivery → one Call; parallel duplicate delivery → one Call; bad signature 401 zero writes; forced-500 fetch → retry path per D-RECALL-ACK, no manual DB edits. |
| Quota | Per D-QUOTA option: 6th call behavior **on every creation path**, month boundary, upgrade restoration (explorer 4 §6). |

Label every journey **local / mocked / sandbox / production** in the handoff checkpoint — mocked coverage (all current CRM/billing/recording tests) does not certify a live provider run.

## Wave 4 — ship
Single-concern PRs (UI / infra / test separation per CLAUDE.md), production as Step 1 pattern: clean release tree excluding video arc, `prisma migrate deploy` for R3/Q migrations, post-deploy smoke + downloaded-ZIP hash check if extension changes. Update `ROCKSOLID-HANDOFF.md` checkpoint + `DEVELOPMENT_FRONTIER.md` at each milestone.
