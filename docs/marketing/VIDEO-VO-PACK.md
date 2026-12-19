# Gauge — Male VO Studio Film · Script & Production Pack

> **Deliverable:** TWO demos for owner selection (+ silent cuts for autoplay):
> 1. **35s mgmt film with male VO** (hero/LinkedIn/long-form) — from `hyperframes-gauge-mgmt-39s`
> 2. **15s social loop with male VO** (X/LinkedIn feed) — from `hyperframes-gauge-15s-loop`
> **Voice:** AI sample via macOS `say` (Daniel, en_GB premium male) + word-for-word
> record-it-yourself script. No real-person cloning. Kokoro note below.
> **Gate:** nothing publishes until (a) owner picks a cut, (b) demo data labeled.

---

## A. THE 35s FILM — "The Line You Never Heard" (with VO)

| # | Time | Visual (existing film) | VO line (male, calm/confident) |
|---|------|------------------------|-------------------------------|
| 1 | 0–8s | HOOK: "THE LINE YOU NEVER HEARD." + transcript card "we're also looking at Gong" — MISSED | "Every sales call holds the signal. Most teams miss it." |
| 2 | 8–16s | WHAT+HOW: Upload · Record · Meet — "no bot ever joins." | "Gauge captures the call — upload, browser record, or your Meet — with no bot ever joining." |
| 3 | 16–24s | NOTES: Summary + owners + dates + draft follow-up; CRM push | "You get the summary, the action items, and the follow-up draft — pushed straight to your CRM." |
| 4 | 24–31s | FLAG: Slack alert "we're also looking at Gong — Sarah Chen, 00:14:22" | "And the second a competitor is named, your deal room gets the exact quote, in Slack." |
| 5 | 31–35s | CLOSE: "Start free · 300 min · $9 flat" | "Gauge. Know the moment. Start free — three hundred minutes, no card." |

**Full VO script (record verbatim, ~35s at natural pace):**
> Every sales call holds the signal. Most teams miss it. Gauge captures the call — upload, browser record, or your Meet — with no bot ever joining. You get the summary, the action items, and the follow-up draft — pushed straight to your CRM. And the second a competitor is named, your deal room gets the exact quote, in Slack. Gauge. Know the moment. Start free — three hundred minutes, no card.

**Direction:** mid-40s, calm, confident, slight pause after "miss it." and before "in Slack." Radio-adjacent warmth, no hype voice.

## B. THE 15s LOOP — social cut (with VO)

| # | Time | Visual (existing loop) | VO line |
|---|------|-----------|---------|
| 1 | 0–3s | HOOK: "we're also looking at Gong" highlighted | "Your prospect just named your competitor." |
| 2 | 3–8s | MEET CAPTURE: extension captures, no bot | "Gauge caught it on the call — no bot ever joins." |
| 3 | 8–11.4s | NOTES: summary + action items land | "Summary, action items, scorecard — in seconds." |
| 4 | 11.4–15s | SIGNAL: Slack alert lands, loop resets | "The alert hits Slack before your follow-up lands. Gauge. Start free." |

**Full VO script (~15s):**
> Your prospect just named your competitor. Gauge caught it on the call — no bot ever joins. Summary, action items, scorecard — in seconds. The alert hits Slack before your follow-up lands. Gauge. Start free.

## C. Record-it-yourself pack (if you prefer your own voice)

- Record both scripts above in a quiet room, ~0.5m from mic, one take each (slate: "Gauge 35" / "Gauge 15").
- Send the files; production syncs them to the beats above, ducks music −7dB, normalizes −16 LUFS / −1.5 TP (house spec from the 30s demo).
- Timing map is beat-locked to the existing `data-start` scene cuts — no re-edit needed.

## D. Voice engine note

The house 30s demo used Kokoro-82M `am_michael` (local, free). Kokoro is **not installed** in this environment (`python3 -c "import kokoro"` fails) and installing model weights is out of scope for this run — so these demos use macOS `say` Daniel as the reviewable AI sample. Swap path: `pip install kokoro` + re-render the same WAVs through the same mux script; the film does not change. HeyGen TTS needs account sign-in (free OAuth allowance noted in media-use skill) — not used here.

## E. LinkedIn caption (pair with 35s film, first-comment CTA)

Your prospect named your competitor three times on the call.

By the time you sent the follow-up email, your team already knew — because the exact quote landed in Slack, with who said it and when.

That's Gauge: upload, record, or capture from Meet (no bot ever joins) → summary, action items, scorecard → competitor mention flagged to Slack the second it's said.

Start free: 300 minutes/month, no card. Pro is $9/mo flat — not per seat.

Demo (sample data): https://usegauge.vercel.app/demo

#SalesCalls #CompetitiveIntelligence #SalesEnablement #BuildInPublic

## F. X post (pair with 15s loop)

Your prospect just named your competitor mid-call.

Gauge pings Slack with the exact quote — before your follow-up email even lands.

No bot joins. Summary, action items, scorecard in seconds.

Start free (300 min/mo) → https://usegauge.vercel.app/demo

## G. Validation plan (run before this pack is called done)

1. `hyperframes check` on both projects (lint/runtime/layout/contrast) — fix errors before render.
2. Render both films; ffprobe: duration, streams (video+audio), loudness (integrated LUFS + true peak).
3. Contact-sheet frames at each beat boundary; eyeball text legibility + no clipped VO tails.
4. Claim audit: every number vs `plans.ts` (300 free / $9 flat / Pro-gated alerts), demo labeled, no Web Store claim.
