# Gauge Chrome Extension — Local Testing & Development Guide

This guide walks through loading, testing, and debugging the Gauge Chrome Extension locally against your Next.js development server (`http://localhost:3000`).

---

## 1. Extension Architecture Overview

The Gauge Chrome Extension (Manifest V3) consists of five communicating layers:

1. **Background Service Worker (`background.js`)**: Manages session state, handles alarms, listens for keyboard commands, coordinates finalize retries, and synchronizes authentication.
2. **Offscreen Audio Capture (`offscreen.html` / `offscreen.js`)**: Records meeting audio in 32kbps Opus using tab audio and microphone capture without service worker timeout constraints.
3. **Side Panel (`sidepanel.html` / `sidepanel.js`)**: Primary user interface for recording controls, meeting bookmarks, recent call history, and account status.
4. **Popup (`popup.html` / `popup.js`)**: Quick status glance, record/stop toggle, and direct dashboard launch.
5. **Content Scripts**:
   - **`bridge.js`**: Injected into `http://localhost:*`, `http://127.0.0.1:*`, and `https://usegauge.vercel.app`. Automatically syncs active Clerk sessions and sets `appOrigin`.
   - **`content.js`**: Injected into Google Meet, Microsoft Teams, and Zoom. Scrapes live captions defensively via `[aria-live]` regions and renders the floating in-meeting recording HUD.

---

## 2. Prerequisites

- **Google Chrome** (v116+ recommended for Side Panel & Offscreen API support).
- **Node.js 24.x**.
- **Gauge Local Dev Server**: Running locally with:
  ```bash
  npm run dev
  ```
  Accessible at `http://localhost:3000`.

---

## 3. Step-by-Step Setup

### Step 1: Build the Extension Assets
Run the build script to generate extension icons and packaging bundles:
```bash
npm run build:extension
```
This produces:
- `dist/gauge-extension.zip`
- `dist/gauge-extension-local.zip`

### Step 2: Load Unpacked in Chrome
1. In Google Chrome, navigate to:
   ```text
   chrome://extensions
   ```
2. In the top-right corner, toggle **Developer mode** to **ON**.
3. Click the **Load unpacked** button in the top-left toolbar.
4. In the file dialog, choose the **`extension/`** folder inside this repository:
   ```text
   /path/to/sales-call-notes/extension
   ```
5. Confirm that **"Gauge - Meeting Notes"** appears in the extensions list with version `1.0.0`.
6. Click the Chrome **Extensions puzzle icon** in your toolbar and pin **Gauge** for quick access.

---

## 4. Zero-Friction Authentication (Bridge Sync)

The extension automatically routes all API calls to your local server without hardcoding production URLs:

1. In Chrome, open `http://localhost:3000`.
2. Sign in with your Clerk test account.
3. Once authenticated, `bridge.js` automatically:
   - Detects the session token (`__session` cookie).
   - Obtains an API key via `POST /api/v1/keys/exchange`.
   - Dispatches `AUTH_SYNC` with `appOrigin: "http://localhost:3000"`.
   - Background worker persists the origin and session credentials in memory (`chrome.storage.session`).
4. Click the **Gauge extension icon** in your toolbar:
   - The header displays your account email and plan badge (`FREE` or `PRO`).
   - If not signed in yet, click **"Connect Account"** or open `http://localhost:3000/extension/connect`.

---

## 5. Testing In-Meeting Caption & Audio Capture

### Starting a Meeting
1. Open a test Google Meet session:
   - Navigate to [https://meet.google.com/new](https://meet.google.com/new).
2. Ensure **Closed Captions** are turned on in Google Meet (press `c` or click the `CC` button on the bottom bar).

### Recording Controls
You can control recording through any of three interfaces:
- **Side Panel**: Right-click the extension icon -> "Open side panel", or click "Open Side Panel" from popup.
- **Keyboard Shortcut**: Press `Cmd+Shift+R` (macOS) or `Alt+Shift+R` (Windows/Linux) to toggle recording.
- **In-Meeting HUD**: Click the Gauge floating pill rendered inside Google Meet.

### Microphone Permission
- On the first recording attempt, if microphone access is required, the extension will automatically open `permission.html`.
- Click **"Grant Microphone Access"** and select **Allow**.

### Real-Time Validation
While recording:
- **Audio indicator**: Side panel shows animated mic input levels and bitrate (32kbps Opus).
- **Bookmarks**: Press `Cmd+Shift+B` or click **💡 Decision**, **🛡️ Objection**, **💰 Pricing**, or **✅ Action** in the side panel or in-meeting HUD.
- **Live captions**: In the terminal running `npm run dev`, verify incoming POST requests to:
  ```text
  POST /api/transcribe/live
  ```

### Stopping and Finalizing
1. Click **Stop** (or leave the Google Meet call).
2. Click **Send** in the side panel (or wait for auto-finalize on meeting disconnect):
   - The extension uploads the audio blob and captions to:
     ```text
     POST http://localhost:3000/api/transcribe
     POST http://localhost:3000/api/analyze
     ```
   - A Chrome system notification pops up when notes are ready: **"Gauge — Call Analysis Ready! ⚡"**.
   - Click the notification or click the new item under **"Recent calls"** in the side panel to view notes in `http://localhost:3000/app/calls/[id]`.

---

## 6. Inspecting Logs & Debugging

When testing locally, you can inspect each extension process independently:

### 1. Background Service Worker
- Open `chrome://extensions`.
- Under "Gauge - Meeting Notes", click the blue **`service worker`** link.
- DevTools Console displays:
  - `AUTH_SYNC` events and detected `appOrigin`.
  - Finalize retry attempts and alarm timers.
  - Recording start/stop relays to offscreen document.

### 2. Side Panel
- Open the Gauge Side Panel.
- Right-click anywhere in the panel and click **Inspect**.
- DevTools Console displays:
  - Key exchange details.
  - Recent calls fetch (`GET /api/v1/calls`).
  - Audio visualizer data and plan limit enforcement.

### 3. Offscreen Document (Audio MediaStream)
- Navigate to:
  ```text
  chrome://inspect/#other
  ```
- Look for `chrome-extension://<id>/offscreen.html` and click **inspect**.
- Displays `MediaRecorder` slice buffers, Web Audio API context state, and upload progress.

### 4. Meeting Content Script
- On your Google Meet tab (`meet.google.com`), open Chrome DevTools (`Cmd+Option+I`).
- In the Console tab, filter by `[Gauge]` or change the execution context from `top` to `Gauge - Meeting Notes`.
- Displays caption observer mutations and aria-live node detections.

---

## 7. Dynamic Port Support

The extension is configured to support development servers on any local port without manifest modification:
- `http://localhost:*/*`
- `http://127.0.0.1:*/*`

Whether Next.js runs on port `3000`, `3003`, or `3100`, opening the web app on that port auto-updates `appOrigin` via `bridge.js` so subsequent extension actions route to that exact server instance.

---

## 8. Verification Commands

Run before submitting code changes:

```bash
# 1. Run extension unit tests
REDIS_HOST=disabled REDIS_PORT=0 npx vitest run src/test/extension-bridge.test.ts src/test/extension-page.test.tsx

# 2. Check TypeScript types
npx tsc --noEmit

# 3. Package local extension distribution
npm run build:extension

# 4. Verify manifest against MV3 rules
node scripts/package-extension.mjs
```
