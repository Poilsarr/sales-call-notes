# Changelog

All notable changes to Gauge are recorded here. Format follows
[Keep a Changelog](https://keepachangelog.com/). Versions correspond
to merge points on `main`.

## [Unreleased]

### Added
- **Market-readiness deploy (2026-12-09).** Onboarding step-1 fakeout killed — real file upload → `/api/analyze` with live progress and direct route to the new call. Unified `AppShell`/`AppSidebar` (mobile drawer) across gated routes; Admin link gated via `/api/admin/session` allowlist. Middleware CSP gains `cdn.paddle.com` (script-src), `*.paddle.com` (frame-src), `clerk-telemetry.com` + Vercel Blob hosts (connect-src). Sitemap phantom routes removed (21 URLs, regression guard). k6/bundle proofs refreshed; `refresh-bundle-proof.sh` truncation bug fixed. Gates: tsc 0 errors, `next build` exit 0, vitest 1590/1591 (sole failure: dead provider keys — rotation pending). (324dc72, e376664)
- **Next.js 15.5.23 + React 19 migration** — App Router async APIs, Suspense, flat ESLint config, Node 22 pins. (NEXT15 arc, `766be05`)
- **Transcription hardening** — Groq-first `whisper-large-v3` for short calls, long-audio chunking (ffmpeg-static, 20MB chunks, 10s overlap), 32kbps Opus recording, Deepgram diarization cutover, authenticated audio proxy. (`c8606cf`, `107f1cc`, `195c895`)
- **Chrome extension overhaul** — MV3 rewrite with side panel, background recording, ambient meeting HUD, live speech-recognition captions, Bearer-key upload/analyze, `/extension/connect` auth bridge, store packaging + listing. (`8f13a62`, `4bd843e`, `e4bb54c`, `1724176`)
- **Intelligence V2** — rival watchlist, living visuals (radar/heatmap/river/treemap), deterministic MEDDPICC/BANT deal-risk engine, competitor-mention extraction. (`0c92875`, `00071c9`)
- **BYOK support** — users supply own OpenAI/Groq keys (Pro+), resolver + settings UI + test coverage. (`4ae9e25`)
- **Call renaming** — nullable `title` column, PATCH write path, rename UI on list + detail, title-aware search/CSV/RAG. (`368d297`, `cdb705e`, `7636a72`)
- **Semantic recall search** — dashboard search over call embeddings with honest fallbacks. (`3768731`)
- **Recall paste-link meeting bot** — paste a Zoom/Meet/Teams link, bot joins and records; per-meeting Slack digest. (`fd59930`)
- **Admin surface** — allowlisted `/admin` page + `GET /api/admin/users`, Clerk webhook sync, public `GET /api/billing/price-ids`. (#177, `0730e49`)
- **Lead capture + attribution** — `POST /api/leads`, exit-intent email modal, PostHog identify/pageview enrichment, footer form, 9 EmailLead UTM fields. (#164–165, #176)
- **Support chatbot + PostHog analytics** — floating widget in root layout, `lib/support-bot.ts` FAQ matcher, native `<dialog>` panel. (#156–157)
- **HMAC-signed webhook outbox** — retry + dispatch worker, DB migration for outbox tables. (`3c5562e`, `162656e`)
- **`/vs/gong` comparison page** and single-source `generateMetadata` for all `/vs/*` pages. (`a11d07a`, `3befcdc`)
- **Homepage visual batches A–E** — obsidian proof/workflow/telemetry bands, persona showcase, product-duo section, `/pricing` + `/extension` cinematic rebuilds (install conveyor, demo filmstrip, light duo band). (`673e78a`–`b8f61b6`)

### Fixed
- **Security audit 26→0** — dependency overrides (postcss, sharp, vite/esbuild, clerk), debug-oracle routes 404 in production, `.env` permissions. (`23736ee`, `f9a925f`–`0bfe585`)
- **Cross-tenant / IDOR vectors** closed in swarm audit; detail-route `audioUrl` leak fixed, blob trust fail-closed, private blobs. (`ba8b8b5`, `81765d1`, `90d1386`)
- **AI chat entitlement** — Pro-gated `ai_chat`, case-insensitive `getPlan` (DB stores UPPERCASE tiers). (`c0220b8`, `87de6ec`)
- **Auth redirect intent** — signed-in bounce to `/sign-in` preserves `redirect_url`; team 401s only bounce on confirmed sign-out. (#163, `bdaef31`)
- **Calendar NO_TEAM** — teamless users get 200 + onboarding state instead of 400. (#162, `863f2b8`)
- **Salesforce PKCE guard** — client-ID-only configuration check (no secret required). (#161, `b8cdd11`)
- **CRM connect dead-end removed** — direct OAuth Connect on `/integrations`, no settings redirect loop. (#160, `d1c99cc`)
- **Extension 429 cascade** — auth-ping write-loop fix, request coalescing, `Retry-After` backoff, local calls cache; assorted auth-clobbering/caption-extraction fixes. (`e6db908`, `948ef6c`, `9c41b71`)
- **Persona autoplay touch freeze** — pause-on-hover removed (synthetic `mouseenter` on touch Safari froze the cycle). (`18c856a`)
- **Paddle webhook spam** — 404→200 dead-letter, `event_id` dedup, non-destructive FREE fallback. (`ee4b211`)
- **GATE 0 proof freshness** — k6/OpenAI proof refreshes and CI gate-alignment fixes. (`9121ef1`, `33b8e0a`, `e376664`)

### Security
- **GDPR export download token bypass (CVE-class).** The validator
  accepted any 4-segment token of the form `exp_<ms>_<hash>_<userId>`
  as long as the expiry and userId matched — never verifying the
  hash. A malicious caller who knew a victim userId could mint a
  token and download the victim's full export. Now HMAC-SHA256
  signed with `EXPORT_TOKEN_SECRET`, constant-time verified, fails
  closed. (#97)
- **500 error messages no longer leak internal details.** New
  `src/lib/safe-error.ts` helpers (`safeErrorResponse`,
  `logServerError`, `withSafeError`) standardize the pattern of
  server-side log + generic public message. Applied to
  `/api/analyze` first; 19 other routes remain on the old
  pattern but are auth-gated. (#98)

## [PRs #88-#100] — 2026-06-21 → 2026-06-25

### Added
- **PWA installable.** Service worker + `/offline` fallback. Users
  on Chrome / Safari iOS can install Gauge as a stand-alone
  app. (#95)
- **Chrome Web Store launch prep.** Privacy + terms updated with
  extension data flow. New `/extension` landing page. Google Meet
  status on `/integrations` changed from "Coming Soon" to "Live". (#94)
- **Cross-call search.** `/api/calls` and `/api/history` accept
  `?q=` and search across filename, transcript, and summary.
  UI re-fetches on input with % and _ sanitized. (#96)
- **Transcription language picker.** `/app/record` exposes 13
  languages + auto-detect on both upload and record forms. Whisper
  Large V3 already supported 99 languages; the UI control was the
  missing piece. (#92)
- **Transcript snippet sharing.** Click two segments in
  TranscriptViewer to select a range; click "Copy snippet" to
  copy a formatted quote with timestamps + speakers to clipboard.
  Same UX value as Fireflies's soundbites, without the audio
  persistence dependency. (#93)
- **Zapier end-to-end.** `/integrations/zapier` setup page +
  `WebhookService.trigger()` now fires on every analyzed call.
  WebhookPayload extended with Zapier-friendly fields
  (summary, actionItems, competitors, etc). (#91)
- **Weekly digest cron endpoint.** `/api/cron/weekly-digest` with
  Bearer `CRON_SECRET` auth. (#88)

### Changed
- **Pricing tiers unified.** "Start free" / "Contact sales" copy
  applied to all plan CTAs; monthly/annual toggle with 17% discount;
  6-question FAQ accordion; conversion disclosure. (#77)
- **Footer globalized.** SiteFooter now lives in `layout.tsx`,
  visible on every public page. (#80)
- **SiteFooter upgraded to 5 columns.** Brand + Product + Use
  cases + Resources + Legal + status pill. (#75)
- **Pricing comparison table.** 10 rows on `/features` showing
  Gauge vs Otter vs Fireflies. (#73)
- **Home hero upgraded to 2-col with live product preview card**
  (LIVE SUMMARY, dialog chips, action items, stats row). (#74)
- **Home "wedge" section** now shows a 3-card live alert feed
  (Acme/Gong, Vandelay/Otter, Pinnacle/Fireflies). (#76)
- **Home "How it works" 4-step section + closing CTA banner** added
  before the footer. (#72)
- **Nightly Lighthouse run against production** (cron
  `0 6 * * *`). Catches perf regressions on merged code that the
  PR-time workflow misses. (#82, #88)
- **k6 perf budget refreshed against live prod** (2026-06-24).
  Home p95 = 345ms (target 400ms), demo p95 = 285ms (target
  300ms), /api/calls p95 = 82ms, error rate 0% over 60s × 5 RPS.
  (#88)

### Fixed
- **Dashboard zero-state banner** for users with no calls. New
  sign-up CTA → `/app/record`. (#90)
- **HubSpot/Salesforce "Env Vars" button** now uses the same
  primary orange style as Teams/Slack "Connect" buttons, with
  label "Add credentials". (#83)
- **Webhook TODO closed honestly.** `/api/webhooks/hubspot` no
  longer claims "dispatch to CRM-sync worker" without one — the
  comment now explains the shape mismatch (HubSpot event ≠
  crmSyncQueue input) and points at AuditLog as the durable
  trigger. (#88)
- **`/api/analyze` 500 errors** now return generic message
  instead of leaking `error.message` (which could include DB
  credentials from connection strings). (#98)

### Documentation
- **CLAUDE.md** added as agent-handoff doc covering stack,
  workflow, Vercel stall recovery, hard rules, per-page access,
  external-blocked list, test commands. (#85)
- **DEVELOPMENT_FRONTIER.md refreshed** through PR #80. (#81)
- **Per-level LEVEL_*.md files** now have a status banner mirroring
  the master table. (#89)
- **Top-level README.md** added with stack, layout, dev, testing,
  deploy, security posture. (#99)
- **`robots.txt` + dynamic `sitemap.xml`** (14 public routes). (#87)

### Infrastructure
- **Lighthouse workflow** graceful fallback when Vercel bot is
  silent (uses `https://usegauge.com`), thresholds tightened to
  90/95/90/95. (#82)
- **SEO scaffolding**: robots.txt, sitemap.xml, signed-in e2e
  smoke test (skipped without Clerk creds). (#87)
- **Webhook trigger wired** into the analyze route — was defined
  but never called. Every analyzed call now fires `call.analyzed`
  to all registered webhooks. (#91)
- **GDPR export worker** uses HMAC-signed tokens (was sha256 of
  payload, which leaked validation semantics). (#97)

---

## Earlier versions

See git log + `docs/roadmap/DEVELOPMENT_FRONTIER.md` for the
pre-#88 history.