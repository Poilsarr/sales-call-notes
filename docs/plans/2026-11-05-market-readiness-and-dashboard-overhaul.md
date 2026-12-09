# Market Readiness & Dashboard Overhaul — Master Implementation Plan

> **Execution Directive:** Strictly run and test in **local development mode** (`http://localhost:3000`). Under NO circumstances deploy to Vercel production or push unverified live builds until full local QA verification passes.
>
> **Multi-Agent Orchestration:** Each sequential phase is assigned to a dedicated specialized subagent to maximize velocity, prevent cross-domain context pollution, and eliminate regressions.

**Goal:** Transform Gauge into a market-ready, friction-free sales intelligence platform by fixing the onboarding file-drop activation leak, unifying the fragmented navigation shell, making the dashboard accessible on mobile (responsive drawer), harmonizing dark-mode design tokens across all gated pages, and verifying the Chrome Extension locally.

**Architecture:** 
1. **Activation Pipeline:** Wire the `/onboarding` step 1 file-drop to real-time client-side upload and transcription (`/api/transcribe` + `/api/analyze`), bridging the gap between signup and immediate value.
2. **Unified Navigation Shell:** Standardize all gated routes (`/app/*`, `/dashboard`, `/team`, `/billing`, `/settings`, `/integrations`) under a coherent shell with responsive drawer navigation (`AppSidebar` collapse on `< 1024px`).
3. **Design System & Contrast:** Harmonize `/integrations` into the obsidian dark design language (`doppel-outer-dark`, `linear-surface`) and elevate WCAG contrast on metadata/badges.
4. **Extension Local Verification:** Package and validate the Chrome Extension (MV3) audio capture and bridge authentication against local dev origin.
5. **Zero-Error Local Gatekeeper:** Enforce 100% passing tests, 0 TypeScript compile errors, and a clean local production build.

**Tech Stack:** Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, Lucide React, Clerk Auth, Neon Postgres (Prisma), Vitest.

---

## Dedicated Agent Fleet Configuration

| Agent Role | Subagent Name | Scope & Authority |
|---|---|---|
| **Agent 1** | `agent-onboarding-activation` | Fixes `/onboarding` file drop upload, connects client to `/api/transcribe` & `/api/analyze`, displays transcription progress, routes to `/app/calls/[id]`. |
| **Agent 2** | `agent-shell-navigation` | Refactors `AppSidebar` with mobile slide-over drawer + hamburger button; unifies layout across `/app/*`, `/dashboard`, `/team`, `/billing`, `/settings`, and `/integrations`. |
| **Agent 3** | `agent-design-a11y` | Dark theme conversion for `/integrations`; WCAG AA contrast fixes; ARIA labels on stat cards & filters; fixes broken call links in `/dashboard`. |
| **Agent 4** | `agent-extension-local` | Builds & validates Chrome extension (MV3), verifies offscreen document + tabCapture, tests `bridge.js` auth sync with `http://localhost:3000`. |
| **Agent 5** | `agent-qa-gatekeeper` | Runs full Vitest suite (180+ files), runs `npx tsc --noEmit`, performs `npx next build` local test, validates zero deployment policy. |

---

## Phase 1: Zero-Leak Activation Engine (The Post-Signup "Aha!" Moment)
**Owner:** `agent-onboarding-activation`  
**Objective:** Eliminate the onboarding fakeout where users drop an audio file and get dumped onto an empty dashboard with 0 calls.

### Task 1.1: Wire File Upload & Transcription in `/onboarding`
* **File:** `src/app/onboarding/page.tsx`
* **Issue:** Step 1 captures `file.name` in component state, but clicking "Continue" just advances the step indicator and drops the file completely.
* **Implementation:**
  1. Add an `uploading` and `processingStage` state (`idle` | `uploading` | `transcribing` | `analyzing` | `done`).
  2. In Step 1, when a user selects an audio file, provide an explicit "Transcribe & Summarize" trigger.
  3. Wire upload to `/api/transcribe` (multipart/form-data) using Web Audio compression helper `compressAudio` from `@/lib/audio-compress` if `file.size > 4MB`.
  4. On successful transcription, invoke `/api/analyze` with the returned transcript.
  5. Store the resulting `call.id`.
* **Step 1.1 Verification:**
  - Test file drop with a sample 1-minute audio file.
  - Verify network tab shows `POST /api/transcribe` and `POST /api/analyze`.

### Task 1.2: Add Live Progress Indicator & Dynamic Transition
* **File:** `src/app/onboarding/page.tsx`
* **Implementation:**
  1. Render `TranscriptionProgress` from `@/components/transcription-progress` in Step 1 while processing.
  2. In Step 2 ("Ready"), dynamically display the generated call title and quick summary preview instead of static generic text.
  3. Update "Go to dashboard" button to route directly to `/app/calls/${callId}` (if created) or `/app` with toast notification: `"Your first call has been processed!"`.
* **Step 1.2 Verification:**
  - Run `npx vitest run src/test/onboarding.test.ts` (or create unit test `src/app/onboarding/page.test.tsx`).

---

## Phase 2: Unified Navigation Shell & Mobile Drawer
**Owner:** `agent-shell-navigation`  
**Objective:** Replace the jarring split between left sidebar (`/app/*`) and top nav (`/dashboard`, `/team`, `/billing`, `/settings`, `/integrations`), and ensure mobile usability.

### Task 2.1: Add Responsive Mobile Drawer to `AppSidebar`
* **Files:**
  - `src/components/app-sidebar.tsx`
  - `src/app/app/layout.tsx`
* **Issue:** `AppSidebar` is fixed `w-64` with no mobile drawer or toggle button.
* **Implementation:**
  1. In `src/components/app-sidebar.tsx`, support an `isOpen` state and mobile slide-over container (`fixed inset-y-0 left-0 z-50 transform transition-transform duration-300 md:relative md:translate-x-0`).
  2. Add backdrop overlay on mobile when `isOpen` is true (`fixed inset-0 bg-black/60 z-40 md:hidden`).
  3. In `src/app/app/layout.tsx`, render a sticky top bar on mobile (`flex md:hidden items-center justify-between p-4 bg-linear-surface border-b border-linear-secondary`) containing the Gauge logo and a Hamburger icon (`Menu` from `lucide-react`) to toggle the sidebar.
* **Step 2.1 Verification:**
  - Resize browser viewport to 375px (iPhone width).
  - Verify main content is full-width by default, tapping hamburger opens drawer, tapping backdrop closes drawer.

### Task 2.2: Harmonize Gated Routes into Sidebar Navigation
* **Files:**
  - `src/app/dashboard/page.tsx`
  - `src/app/integrations/page.tsx`
  - `src/app/team/page.tsx`
  - `src/app/billing/page.tsx`
  - `src/app/settings/page.tsx`
* **Issue:** These pages render standalone `<Nav />` (top navbar) instead of the application sidebar, causing a disorienting shell swap.
* **Implementation:**
  1. Create a shared gated layout wrapper `src/components/gated-layout.tsx` (or route group) that embeds `AppSidebar` and top mobile header consistently.
  2. For `/dashboard`, change page heading from "Dashboard" to "Analytics & Intelligence" to cleanly differentiate it from `/app` ("Call Dashboard").
  3. Remove the top `<Nav />` on authenticated views in these pages when viewed by signed-in users, or integrate `AppSidebar` consistently.
* **Step 2.2 Verification:**
  - Navigate from `/app` -> `/dashboard` -> `/team` -> `/integrations` -> `/settings`.
  - Verify sidebar remains fixed and persistent without jumping navigation shells.

---

## Phase 3: Design Cohesion & Accessibility (WCAG AA Hardening)
**Owner:** `agent-design-a11y`  
**Objective:** Eliminate light-mode flashbangs, fix broken links, and elevate contrast & accessibility compliance.

### Task 3.1: Dark Mode Transformation for `/integrations`
* **Files:**
  - `src/components/integrations-page-client.tsx`
  - `src/app/integrations/page.tsx`
* **Issue:** `/integrations` renders with `bg-white text-gray-900`, creating a jarring white flashbang when accessed from the dark dashboard.
* **Implementation:**
  1. Replace `bg-white text-gray-900` with `bg-linear-black text-white`.
  2. Update integration cards from `doppel-outer` / `bg-white` to `doppel-outer-dark` / `doppel-inner-dark` with `bg-linear-surface` and subtle border `border-linear-secondary`.
  3. Ensure all text colors use high-contrast dark palette (`text-zinc-200`, `text-zinc-400`, accent `#F26522`).
* **Step 3.1 Verification:**
  - Visually inspect `/integrations` in dark mode.
  - Run `npx vitest run src/components/integrations-page-client.test.tsx`.

### Task 3.2: Accessibility (A11y) & WCAG AA Contrast Audit
* **Files:**
  - `src/app/app/page.tsx`
  - `src/components/bento-stats.tsx`
  - `src/app/dashboard/page.tsx`
* **Issue:** Low contrast on `text-zinc-500` / `text-zinc-600` on dark backgrounds; missing ARIA attributes.
* **Implementation:**
  1. Upgrade secondary metadata text from `text-zinc-500` (ratio < 3.5:1) to `text-zinc-400` (ratio > 4.8:1) to pass WCAG AA.
  2. Add `aria-label` to each `StatCard` (e.g. `aria-label="Total Calls: 24 in the last 30 days"`).
  3. Add `role="region"` and accessible titles to recent calls and calendar widgets.
* **Step 3.2 Verification:**
  - Inspect contrast with Lighthouse or browser accessibility audit tools.

### Task 3.3: Fix Broken Call Links in `/dashboard`
* **File:** `src/app/dashboard/page.tsx`
* **Issue:** Recent calls table in `/dashboard` links to `href="/calls/${call.id}"` which produces a 404.
* **Implementation:**
  - Update all call item links to `href="/app/calls/${call.id}"`.
* **Step 3.3 Verification:**
  - Run unit test for `/dashboard` call links; confirm links target `/app/calls/*`.

---

## Phase 4: Chrome Extension Local Packaging & Bridge Validation
**Owner:** `agent-extension-local`  
**Objective:** Ensure the Chrome Extension works end-to-end locally with zero dependency on production endpoints.

### Task 4.1: Local Host Permissions & Config Audit
* **Files:**
  - `extension/manifest.json`
  - `extension/bridge.js`
  - `extension/sidepanel.js`
* **Issue:** Extension must communicate seamlessly with `http://localhost:3000` during development without SSL or origin errors.
* **Implementation:**
  1. Verify `manifest.json` includes `"http://localhost:3000/*"` and `"http://127.0.0.1:3000/*"` in `host_permissions` and content script matches.
  2. In `extension/bridge.js` and `extension/shared.js`, ensure `API_BASE` defaults to `window.location.origin` (so when running on `localhost:3000`, all calls route locally).
* **Step 4.1 Verification:**
  - Verify manifest syntax with `npx jsonlint extension/manifest.json` or schema validation script.

### Task 4.2: Extension Local Build & Pack Script
* **Files:**
  - `scripts/build-extension.sh` (or `package.json` script)
* **Implementation:**
  1. Add npm script `"build:extension": "bash scripts/generate-icons.sh && cd extension && zip -r ../dist/gauge-extension-local.zip . -x '*.DS_Store'"`
  2. Add developer instructions file `extension/LOCAL_TESTING.md` detailing how to load unpacked extension at `chrome://extensions` and test live caption capture on Google Meet.
* **Step 4.2 Verification:**
  - Run `npm run build:extension` and verify zip file creation in `dist/`.

---

## Phase 5: Local Quality Gate & Zero-Error Baseline Verification
**Owner:** `agent-qa-gatekeeper`  
**Objective:** Guarantee 100% test integrity and zero deployment risk.

### Task 5.1: Full Vitest Regression Suite Run
* **Action:**
  - Execute: `REDIS_HOST=disabled REDIS_PORT=0 npx vitest run`
  - Verify all 180+ test files pass (excluding the known 7-day age freshness proof checks).
* **Step 5.1 Gate:**
  - 0 test regressions.

### Task 5.2: TypeScript Strict Compilation Check
* **Action:**
  - Execute: `npx tsc --noEmit`
* **Step 5.2 Gate:**
  - 0 compile errors, 0 unused broken imports.

### Task 5.3: Production Build Simulation (Local Only)
* **Action:**
  - Execute: `REDIS_HOST=disabled REDIS_PORT=0 npx next build`
* **Step 5.3 Gate:**
  - Build must generate all static and dynamic pages with 0 errors.

### Task 5.4: Enforce Zero-Deployment Lock
* **Action:**
  - Verify no Vercel CLI deployments (`vercel --prod`) or auto-deploy git pushes are triggered.
  - The local development server (`npm run dev`) must be the only running environment for review.

---

## Execution Order & Dependency Graph

```mermaid
flowchart TD
    subgraph Phase 1: Activation
        T11["Task 1.1: Wire File Upload in /onboarding"] --> T12["Task 1.2: Add Live Progress & Call Route"]
    end

    subgraph Phase 2: Navigation Shell
        T21["Task 2.1: Responsive Mobile Drawer"] --> T22["Task 2.2: Harmonize Gated Routes & Sidebar"]
    end

    subgraph Phase 3: Design & A11y
        T31["Task 3.1: Dark Mode /integrations"] --> T32["Task 3.2: WCAG Contrast & ARIA Labels"]
        T32 --> T33["Task 3.3: Fix /dashboard Call Links"]
    end

    subgraph Phase 4: Chrome Extension
        T41["Task 4.1: Extension Local Host Permissions"] --> T42["Task 4.2: Build & Local Package Script"]
    end

    subgraph Phase 5: Quality Gate
        T51["Task 5.1: Vitest Regression Run"]
        T52["Task 5.2: tsc --noEmit Check"]
        T53["Task 5.3: Local next build"]
        T54["Task 5.4: Zero Deployment Lock Check"]
    end

    T12 --> T21
    T22 --> T31
    T33 --> T41
    T42 --> T51
    T51 --> T52 --> T53 --> T54
```

---

## Handoff & Next Steps

When ready to begin execution:
1. **Subagent 1 (`agent-onboarding-activation`)** will be dispatched first to fix the onboarding file upload pipeline.
2. Review checkpoints will be conducted locally after each phase before advancing.
3. No remote deployment will take place until the user explicitly confirms local testing.
