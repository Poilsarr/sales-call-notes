# Gauge — "The 14:22 Line" · Brand-New Silent Studio Film (Script + Spec)

> **Deliverable:** one 30s silent, text/music-driven studio film (1920×1080),
> built from scratch — new concept, new script, new scenes. No voiceover.
> Supersedes the VO demos in `docs/marketing/video-vo/` (kept, not deleted).
> **Gate:** owner pick before any publish. Claims verified vs `plans.ts`.

---

## The new concept

**"The 14:22 Line"** — a kinetic-type evidence film. One fictional call. One
missed sentence. The film treats the transcript like evidence: the line is
found, timestamped, and pushed to the deal room — while the rep is still on
the call. No narrator; the type *is* the voice. Paper/off-black/vermilion
editorial grade (new palette, distinct from the mgmt film's cream/teal).

**Why this is new:** no Three.js ribbon/radar, no tape-and-cards, no VO,
no reused scenes. New type system (huge condensed numerals), new evidence
UI (timestamp rail, quote extraction, alert stack), new 30s arc.

| # | Time | Scene | On-screen text (exact) |
|---|------|-------|------------------------|
| 1 | 0–4s | BLACK. A single timestamp types on: `00:14:22`. Clock ticks. | `00:14:22` |
| 2 | 4–9s | The line extracts from a dim transcript — highlighted word by word. | “we’re also looking at **Gong**.” |
| 3 | 9–14s | Verdict card slams in over the quote. | `RIVAL NAMED — MISSED BY EVERYONE` |
| 4 | 14–20s | Alert stack fans out (Slack / CRM / battlecard). | `EXACT QUOTE · SPEAKER · TIMESTAMP → SLACK` |
| 5 | 20–24s | Scorecard ticks up (MEDDIC/BANT bars). | `SUMMARY · ACTION ITEMS · SCORECARD` |
| 6 | 24–28s | Pricing strike: vague per-seat math crossed out, flat price lands. | `NO PER-SEAT MATH — $9/mo FLAT` |
| 7 | 28–30s | Logo lockup + CTA. | `GAUGE — Know the moment a competitor enters the deal.` |

**Full on-screen script (silent film — text carries 100%):**
1. `00:14:22`
2. “we're also looking at **Gong**.”
3. `RIVAL NAMED — MISSED BY EVERYONE`
4. `EXACT QUOTE · SPEAKER · TIMESTAMP → SLACK`
5. `SUMMARY · ACTION ITEMS · SCORECARD`
6. `NO PER-SEAT MATH — $9/mo FLAT`
7. `GAUGE — Know the moment a competitor enters the deal.`

**Music:** minimal pulse bed generated with ffmpeg (low sine pulse + filtered
noise swell, ducked under nothing — there is no VO). −16 LUFS / −1.5 TP.

**Honesty labels:** every frame is a demo render (fictional Acme call, mock
Slack/CRM cards). Caption must say "demo render" when posted.

---

## Captions (pair with the film)

**LinkedIn:**
```
14:22 into the call, the prospect said it once:

"we're also looking at Gong."

Nobody wrote it down. That's the whole problem Gauge exists to solve.

Upload, record, or capture from Meet — no bot ever joins. Gauge returns the summary, action items, and scorecard, and the second a competitor is named, the exact quote lands in Slack.

Start free: 300 minutes. Pro: $9/mo flat, not per seat.

Demo (sample data): https://usegauge.vercel.app/demo

#SalesCalls #CompetitiveIntelligence #BuildInPublic
```

**X:**
```
00:14:22 — "we're also looking at Gong."

Said once. Missed by everyone.

That's the line Gauge was built to catch — exact quote, speaker, timestamp, straight into Slack.

No bot joins your call. Start free: https://usegauge.vercel.app/demo
```

## Production spec

- Canvas 1920×1080, 30fps, 30s exactly. H.264 High yuv420p + faststart.
- Motion: transform/opacity only, one paused GSAP timeline, seek-safe.
- Type: Geist (local/system stack in-file), mono timestamps.
- Palette: paper #F5F0E6 → new ink #111114, vermilion #E8442E kept as the
  single alert color; everything else grayscale + one gold highlight.
- Validation: `hyperframes check` 0 errors → render → ffprobe (duration,
  streams) → loudness −16 LUFS → contact-sheet frames at each beat.
