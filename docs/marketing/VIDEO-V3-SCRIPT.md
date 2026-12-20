# Gauge — "The Call After the Call" · 30s Silent Film v3 (LOCKED SCRIPT)

> Owner pick 2026-12-20: Concept A. Website UNTOUCHED (original hero stays).
> Standalone content only. Zero voiceover. New concept/script/scenes.
> Claims verified vs `src/lib/plans.ts`; demo data labeled in captions.

---

## Locked script (30s, big type, one idea per beat)

| # | Time | Visual | On-screen text (exact) |
|---|------|--------|------------------------|
| 1 | 0–6s | Near-black. A single status pill. Silence bar drains. | `CALL ENDED` → `THE WORK HASN'T` |
| 2 | 6–12s | Three empty outline placeholders stack in, dashed | `WHO OWNS THE FOLLOW-UP?` |
| 3 | 12–20s | Placeholders fill one by one: summary lines, owner chips + dates, draft email card | `SUMMARY · OWNERS · DRAFT — DONE` |
| 4 | 20–25s | Filled record slides right into a CRM chip (Pro-labeled) | `IN YOUR CRM — BEFORE THE NEXT CALL` |
| 5 | 25–30s | Real Gauge logo (white variant) lockup | `GAUGE — Start free. 300 minutes, no card.` |

**Full on-screen script:**
1. `CALL ENDED` / `THE WORK HASN'T`
2. `WHO OWNS THE FOLLOW-UP?`
3. `SUMMARY · OWNERS · DRAFT — DONE`
4. `IN YOUR CRM — BEFORE THE NEXT CALL`
5. `GAUGE — Start free. 300 minutes, no card.`

**Design system (new templates, v2 readability rules kept):**
- Ground: ink navy `#0B1026`; paper `#FFFFFF`; signal gold `#FFC24B`;
  vermilion `#FF5A2E` (beat 4 accent only); muted `#9AA3C7` (≥44px only).
- Type: Geist + Geist Mono, local `@font-face`. Headlines 84–150px,
  nothing under 44px except 22–24px mono kickers at high contrast.
- Scenes: status-pill open, dashed placeholder queue → fill, CRM push rail,
  logo lockup. No transcript wall, no stamps, no pricing strike, no quote.

**Music:** generated pulse bed (ffmpeg synths), −16 LUFS / −1.5 TP.
Silent cut also delivered (autoplay-safe).

**Captions:**
- LinkedIn: "The call ended. The work didn't. …" (full text below)
- X: "Call ended. The work hasn't. …"

## LinkedIn caption

The call ended. The work didn't.

Who owns the follow-up? When is it due? Where's the draft?

That's the gap Gauge was built for. The moment a call ends, you get the summary, the action items with owners and dates, and the follow-up draft — ready to send, and on Pro, already in your CRM before the next call starts.

Start free: 300 minutes, no card. Pro is $9/mo flat — not per seat.

Demo (sample data): https://usegauge.vercel.app/demo

#SalesCalls #SalesEnablement #BuildInPublic

## X caption

Call ended. The work hasn't.

Who owns the follow-up? Gauge answers it — summary, owners + dates, draft follow-up, in your CRM on Pro.

Start free (300 min, no card) → https://usegauge.vercel.app/demo

## Validation gates (run in order)

1. `hyperframes check` — 0 errors (lint/runtime/layout/motion/contrast).
2. Render silent + music cuts → ffprobe (1920×1080, 30.0s, streams).
3. Loudness −16 LUFS / −1.5 TP (music cut).
4. Contact-sheet frames at 3/9/16/22/27s — eyeball legibility + logo.
5. Claim audit vs `plans.ts`; website untouched (hero files unchanged).
