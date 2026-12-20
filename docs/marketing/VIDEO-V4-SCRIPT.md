# Gauge — "60 Seconds to Receipt" · 30s Silent Film v4 (ALL NEW)

> Owner brief (2026-12-20): everything new — new idea, new script, new
> animations, new graphics. No quote/alert/pricing-strike repeats.
> Website UNTOUCHED (original hero stays). Zero voiceover.

---

## Concept

**"60 Seconds to Receipt"** — a race against a giant countdown ring.
A raw audio file drops in at 0:60. In one continuous 30s sprint the ring
drains while the file transforms step by step: waveform → transcript →
scorecard → CRM record. At 0:00 the receipt stamps `DONE`. Speed is the
proof — nothing is claimed, everything is shown.

| # | Time | Visual | On-screen text |
|---|------|--------|----------------|
| 1 | 0–5s | Giant countdown ring `0:60` + a raw file chip drops in | `ONE FILE. SIXTY SECONDS.` |
| 2 | 5–11s | File chip morphs into a streaming transcript wall | `TRANSCRIPT — STREAMING` |
| 3 | 11–17s | Scorecard bars race to fill (BANT/MEDDIC) | `SCORECARD — SCORED` |
| 4 | 17–23s | Record card flies right into a CRM chip | `IN YOUR CRM — PRO` |
| 5 | 23–26s | Ring hits 0:00, DONE stamp slams | `DONE IN 60 — NOT 6 HOURS` |
| 6 | 26–30s | Real Gauge logo lockup | `GAUGE — Start free. 300 minutes, no card.` |

**Animation language (new):** SVG ring countdown (stroke-dashoffset arc),
chip morphs (scale/translate), streaming line reveals (staggered opacity),
bar races (scaleX), stamp slam (scale+rotate), fast cuts on the beat.
No Three.js, no ribbon/radar/orbs, no tape cards, no stamps-from-v1.

**Palette/type (new combo):** deep violet `#14092E` → indigo `#2A1560`
gradient glows, electric cyan `#22D3EE` accents, gold `#FFC24B` for DONE,
Geist/Geist Mono, headlines 96–150px, nothing under 44px except mono
kickers. Ring is the hero object, centered-left; text right-aligned.

**Claims (plans.ts-true):** transcription runs on free; scorecard + CRM
sync are Pro (labeled on screen beat 4). "60 seconds" is the film's
countdown device (demo render), not a latency guarantee — captions say so.

## Voiceover script (added 2026-12-20 per owner request)

**Style:** calm, confident male voice (mid-40s, radio-adjacent warmth, no hype).
Pace: ~130 wpm with natural pauses. Bold = emphasis. (pause) = beat breath.

| # | Time | Line |
|---|------|------|
| 1 | 0–5s | One file. Sixty seconds. (pause) Drop in a call recording. |
| 2 | 5–11s | Transcript **streaming** — who said what, **speaker by speaker**. |
| 3 | 11–17s | **Scored** against MEDDIC and BANT. **Automatically.** |
| 4 | 17–23s | And pushed straight into your **CRM** — before your next call starts. |
| 5 | 23–26s | Done in sixty. **Not six hours.** |
| 6 | 26–30s | Gauge. Start free — **three hundred minutes, no card.** |

**Full script (48 words, read verbatim):**
> One file. Sixty seconds. Drop in a call recording. Transcript streaming — who said what, speaker by speaker. Scored against MEDDIC and BANT. Automatically. And pushed straight into your CRM — before your next call starts. Done in sixty. Not six hours. Gauge. Start free — three hundred minutes, no card.

**Pronunciation:** MEDDIC = "MED-dik" · BANT = as written · CRM = letters "C-R-M" ·
Gauge = "gayj" (rhymes with "page").

**Recording specs:** quiet room, mic ~15–20cm, one clean take per line above
(slate each take "60s line 1…6"); WAV 48kHz preferred. Production will sync
to beats, duck music −7dB, normalize −16 LUFS / −1.5 TP (house spec).
AI sample alternative: macOS `say` (Daniel) or Kokoro `am_michael` — say the word and I'll render + mux it.

## Captions

**LinkedIn:**
```
Sixty seconds. One file. Zero notes written by hand.

That's the whole Gauge loop: drop in a call — transcript streams, scorecard scores it, and on Pro the record lands in your CRM before your next call starts.

Start free: 300 minutes, no card.

Demo (sample data): https://usegauge.vercel.app/demo

#SalesCalls #RevOps #BuildInPublic
```

**X:**
```
0:60 → 0:00.

One file in. Transcript, scorecard, CRM record out.

That's Gauge. Start free (300 min, no card) → https://usegauge.vercel.app/demo
```

## Production gates (sequential)

1. Script lock (this file) → 2. Build composition → 3. `hyperframes check`
0 errors → 4. Render silent + music cuts → 5. ffprobe/loudness/frames →
6. Deliver (website untouched).
