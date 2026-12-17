# Gauge

Turn sales call recordings into structured notes, action items, and
CRM-ready summaries in under 60 seconds.

**Production:** https://usegauge.vercel.app
**Marketing:** https://usegauge.com (custom domain — not yet attached)
**Repo:** https://github.com/Poilsarr/sales-call-notes

---

## What it does

1. **Upload** an MP3 / WAV / M4A, **record** in browser, or pipe a
   Google Meet call through our Chrome extension.
2. **Whisper** transcribes with auto speaker labels (Groq-hosted
   `whisper-large-v3` by default; 99+ languages; Deepgram diarization).
3. **`gpt-4o-mini` analysis** extracts summary, action items, key
   decisions, MEDDIC/BANT/SPIN scorecard, competitor mentions.
4. **Push** to Slack, HubSpot, Salesforce, Microsoft Teams, Zapier,
   or any custom webhook.

Free tier: 300 transcription minutes/mo, no credit card.
Pro: $9/mo. Business: $29/mo. Enterprise: custom.

---

## Stack

- **Frontend:** Next.js 15 (App Router), React 19, Tailwind
- **Backend:** Next.js API routes, Node.js, BullMQ + Redis
- **DB:** Postgres (Neon) + Prisma
- **Auth:** Clerk (sessions + magic links + SSO)
- **Storage:** Vercel Blob (audio kept for 90 days on paid plans)
- **AI:** Groq `whisper-large-v3` transcription (primary) + `gpt-4o-mini` analysis (Groq overflow fallback)
- **Payments:** Paddle (subscription billing)
- **Realtime:** Server-Sent Events (live transcription)
- **Observability:** Sentry (errors) + Vercel Analytics (perf)
- **CI:** GitHub Actions — lint, build, test, Lighthouse preview,
  nightly Lighthouse against prod, post-deploy smoke

---

## Repo layout

```
/                    — public marketing site (home, pricing, features, demo,
                       changelog, roadmap, no-bot, vs/*, share/[id])
/app                 — auth-gated dashboard + recording app
/api                 — REST API (87 route files, see /api-docs)
/onboarding          — post-signup activation (upload → transcribe → analyze)
/dashboard, /team,
/settings, /billing  — auth-gated team/workspace pages
/admin               — allowlisted admin surface
/extension           — Chrome extension landing page + manifest link
/extension/          — Chrome extension source (Manifest v3)
/public              — static assets, manifest, robots, sitemap, sw.js
/src/lib             — shared utilities (auth, prisma, cache, secrets)
/src/services        — business logic (transcription, analysis, CRM, Slack, webhooks)
/src/test            — unit/integration tests (Vitest; 186 files, ~1,590 tests)
/e2e                 — Playwright tests (auto-skipped without Clerk creds)
/docs/roadmap        — LEVEL_*.md product specs + DEVELOPMENT_FRONTIER.md
/scripts             — k6 load test + convert script + extension icon generator
/.github/workflows   — ci.yml, lighthouse.yml, lighthouse-prod-nightly.yml, post-deploy-smoke.yml
```

See `CLAUDE.md` for the full agent handoff (workflow conventions,
Vercel stall recovery, hard rules, per-page access).

---

## Local dev

Requires Node 20+, Postgres (or Neon free tier), Redis (or Upstash free tier),
a Clerk dev account, an OpenAI key, and optionally Paddle / Groq.

```bash
git clone https://github.com/Poilsarr/sales-call-notes
cd sales-call-notes
npm install
cp .env.example .env.local   # then fill in keys
npx prisma generate
npx prisma db push
npx vitest run               # ~1,590 tests
REDIS_HOST=disabled REDIS_PORT=0 npx next dev
```

Production build:
```bash
REDIS_HOST=disabled REDIS_PORT=0 npx next build
REDIS_HOST=disabled REDIS_PORT=0 npx next start -p 3100
```

---

## Testing

- **Unit:** `npx vitest run` — 186 files, ~1,590 tests
- **E2E:** `npx playwright test` — auto-skipped without `E2E_TEST_USER_*` env
- **Load:** `BASE_URL=https://usegauge.vercel.app k6 run scripts/load-test.js`
  - Live prod measurement (2026-12-09): home p95 = 154ms, demo p95 = 122ms,
    error rate 0% over 60s × 5 RPS (see `scripts/.proof-loadtest.json`)

---

## Deploys

Every PR auto-deploys to a preview URL via Vercel.
Production deploys when PR is merged to `main`.
A nightly workflow runs Lighthouse against production
(`.github/workflows/lighthouse-prod-nightly.yml`).

The "Vercel context" status check on PRs sometimes hangs in
"PENDING" indefinitely even after deploy succeeds. Recovery:
merge `main` into the PR branch + retry `gh pr merge --admin --squash`.
See `CLAUDE.md` for the full recipe.

---

## Security posture

- All API routes auth-gated via Clerk middleware except
  `/api/health`, `/api/paddle/webhook`, `/api/webhooks/*`
  (signature-verified), `/api/v1/*` (API-key auth), `/api/leads`,
  `/api/billing/price-ids`, `/api/cron/*` (`CRON_SECRET`), `/api/slack/*`,
  `/api/webhooks/clerk`, and `/api/extension/download`.
- 87 route files, all protected as above.
- CSP set in middleware (currently `unsafe-inline` on scripts
  for Clerk — see `docs/security/todo-csp-nonce.md`).
- Rate limit middleware on top of explicit per-route limits.
- GDPR export tokens are HMAC-signed with `EXPORT_TOKEN_SECRET`.
- Sentry captures unhandled exceptions server-side only;
  client responses never leak raw `error.message`.

Report vulnerabilities to `security@usegauge.com`.

---

## Status

See `docs/roadmap/DEVELOPMENT_FRONTIER.md` for the live product status.
Per-level feature specs live in `docs/roadmap/levels/LEVEL_0.md` …
`LEVEL_6.md`.

External blockers (require user's keys / accounts):
- OpenAI quota (real AI transcripts fall back to Groq when exhausted)
- pyannote/Deepgram (real diarization)
- Paddle live price IDs (live checkout)
- Zoom/Meet/Teams dev accounts (meeting bot)
- Clerk Enterprise tier (SSO)
- Neon paid backups (automated backups)

---

## License

MIT. See [LICENSE](./LICENSE).
© 2026 Gauge.