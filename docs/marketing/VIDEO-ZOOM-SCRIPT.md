# Gauge — "Zoom" Silent Studio Film v2 (Script + Spec)

> **Deliverable:** one 25s silent film, NEW concept/script/visuals, big easy
> type (owner feedback: previous type strained eyes). Ends on the **real
> Gauge logo** (`public/gauge-logo.png`). Then wired into the website hero.
> Supersedes `VIDEO-NEW-SCRIPT.md` (14:22 Line) and the VO demos.
> **Gate:** owner pick before publish. Claims vs `plans.ts`.

---

## Concept — "ONE LINE. ONE ALERT."

A zoom-in evidence story. The camera starts wide (a long transcript wall),
punches into ONE highlighted sentence, then pulls back to reveal the alert
already in Slack — all in five huge-type beats. Nothing smaller than 44px
lands on screen. One idea per beat. Reads at arm's length / on a phone.

| # | Time | Visual | On-screen text (exact, ≥44px) |
|---|------|--------|-------------------------------|
| 1 | 0–5s | Wide transcript wall (blurred gray lines) zooms toward one gold line | `ONE LINE CHANGES THE DEAL` |
| 2 | 5–10s | Punch-in: the line fills the frame | “we’re also looking at **Gong**.” |
| 3 | 10–15s | Alert card slams center-frame (dark card, gold accent) | `IN SLACK — BEFORE YOUR FOLLOW-UP` |
| 4 | 15–20s | Three mega-words stack (summary / owners / scorecard) | `SUMMARY · OWNERS · SCORECARD` |
| 5 | 20–23s | Flat price lands huge | `$9/mo FLAT — NOT PER SEAT` |
| 6 | 23–25s | **Real Gauge logo** (hexagon mark, `public/gauge-logo.png`) + wordmark | `GAUGE — Know the moment. Start free.` |

## Palette & type (NEW)

- **Ink navy** `#0B1026` (ground) / **paper white** `#FFFFFF` text /
  **signal gold** `#FFC24B` (highlight only) / **vermilion** `#FF5A2E`
  (alert only) / muted lavender-gray `#9AA3C7` (secondary, ≥44px only).
- Type: **Geist** (local `@font-face` from vendored woff2 — new to film) +
  Geist Mono for timestamps. Headlines 120–190px, body never below 44px,
  line-height 1.15+, letter-spacing −0.02em. One idea per screen.

## Full on-screen script

1. `ONE LINE CHANGES THE DEAL`
2. “we're also looking at **Gong**.”
3. `IN SLACK — BEFORE YOUR FOLLOW-UP`
4. `SUMMARY · OWNERS · SCORECARD`
5. `$9/mo FLAT — NOT PER SEAT`
6. `GAUGE — Know the moment. Start free.`

## Captions

**LinkedIn:**
```
One line changes the deal.

"we're also looking at Gong." — said once, fourteen minutes in.

Gauge catches it: exact quote, speaker, timestamp, straight into Slack before your follow-up lands. Plus the summary, owners, and scorecard.

No bot joins your call. Start free — 300 minutes, no card. Pro is $9/mo flat, not per seat.

Demo (sample data): https://usegauge.vercel.app/demo

#SalesCalls #CompetitiveIntelligence #BuildInPublic
```

**X:**
```
One line changes the deal:

"we're also looking at Gong."

Gauge puts the exact quote in Slack before your follow-up lands. No bot joins. Summary, owners, scorecard — done.

Start free → https://usegauge.vercel.app/demo
```

## Website integration

- File: `public/videos/gauge-zoom-25s.mp4` (1920×1080, silent, faststart, <5MB)
- Poster: `public/videos/gauge-zoom-poster.jpg` (logo end-card frame)
- Captions: `public/videos/gauge-zoom-captions.vtt` (5 cues, beat-aligned)
- Wiring: `hero-scrubbable-video.tsx` defaults (`HERO_SCRUBBABLE_VIDEO_SRC`
  fallback + poster + duration/loops + scrub lines) repointed; env override
  `NEXT_PUBLIC_DEMO_VIDEO_URL` unchanged. Tests updated in the same commit.
- Music bed: generated pulse (ffmpeg synths), −16 LUFS.
