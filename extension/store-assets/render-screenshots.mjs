// Chrome Web Store screenshots for the Gauge extension (1280x800 PNGs).
// Renders the REAL extension/sidepanel.html unmodified, driving it only
// through its own chrome.runtime.onMessage handlers with a fake chrome.*
// mock. All data is obviously fake demo data. No external network:
// /api/v1/calls is route-fulfilled locally; non-localhost requests on the
// marketing page are aborted.
//
// Usage: node extension/store-assets/render-screenshots.mjs
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)); // extension/store-assets
const repoRoot = path.resolve(here, "..", "..");
const sidepanelUrl = `file://${path.join(repoRoot, "extension", "sidepanel.html")}`;
const extensionPageUrl = process.env.EXTENSION_PAGE_URL || "http://localhost:3000/extension";

// Obviously fake demo data only — never a real key / email / meeting.
const FAKE_KEY = "cn_live_•••••••••••";
const FAKE_CALLS = [
  { id: "demo-acme-001", title: "Acme Discovery Call", createdAt: "2026-12-14T15:30:00.000Z", healthScore: 82, source: "extension" },
  { id: "demo-globex-002", title: "Globex Pricing Review", createdAt: "2026-12-11T10:00:00.000Z", healthScore: 74, source: "extension" },
  { id: "demo-initech-003", title: "Initech Renewal Call", createdAt: "2026-12-08T13:00:00.000Z", healthScore: 91, source: "extension" },
];
const CAPTION_TURNS = [
  { speaker: "Prospect", text: "We are evaluating tools for the whole sales team this quarter." },
  { speaker: "You", text: "Gauge captures captions only after you press Record — nothing runs before that click." },
  { speaker: "Prospect", text: "Can the summary and action items land in our dashboard right after Send?" },
  { speaker: "You", text: "Yes — Stop releases the stream, then Send uploads the audio and transcript." },
];

// Runs in the page before any page script: installs a minimal chrome.* mock
// backed by the seeded stores, and captures the onMessage listeners that
// sidepanel.js registers so we can dispatch real MESSAGE_TYPES to it.
function installChromeMock(seed) {
  const localStore = { ...seed.local };
  const sessionStore = { ...seed.session };
  const messageListeners = [];

  function makeStorage(store) {
    return {
      get(keys, cb) {
        let result = {};
        if (keys == null) {
          result = { ...store };
        } else if (typeof keys === "string") {
          if (keys in store) result[keys] = store[keys];
        } else if (Array.isArray(keys)) {
          for (const k of keys) if (k in store) result[k] = store[k];
        } else if (typeof keys === "object") {
          result = { ...keys, ...store };
        }
        if (typeof cb === "function") cb(result);
        return Promise.resolve(result);
      },
      set(obj, cb) {
        Object.assign(store, obj || {});
        if (typeof cb === "function") cb();
        return Promise.resolve();
      },
      remove(keys, cb) {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
        if (typeof cb === "function") cb();
        return Promise.resolve();
      },
    };
  }

  window.chrome = {
    runtime: {
      lastError: null,
      getURL(p) {
        return `chrome-extension://gauge-store-demo/${p}`;
      },
      sendMessage(message, cb) {
        let response = null;
        if (message && message.type === "CHECK_AUTH") {
          response = { status: { state: "signed_in", plan: "free" } };
        } else if (message && message.type === "ENSURE_API_KEY") {
          response = { apiKey: sessionStore.gaugeApiKey || null };
        } else if (message && message.type === "START_RECORDING") {
          response = { ok: true };
        }
        if (typeof cb === "function") cb(response);
        return Promise.resolve(response);
      },
      onMessage: {
        addListener(fn) {
          messageListeners.push(fn);
        },
      },
    },
    storage: {
      local: makeStorage(localStore),
      session: makeStorage(sessionStore),
      onChanged: { addListener() {} },
    },
    tabs: {
      create(opts) {
        return Promise.resolve(opts);
      },
    },
  };

  window.__gaugeDispatch = (message) => {
    for (const fn of messageListeners) fn(message);
  };
  window.__gaugeListenerCount = () => messageListeners.length;
}

function seedFor({ recording }) {
  return {
    // signed_in WITHOUT an email field: renderAccountStatus then shows
    // "Connected to Gauge" — no address ever reaches the DOM.
    local: {
      authStatus: { state: "signed_in", plan: "free" },
      favCalls: {},
      customCallTitles: {},
      cachedCalls: recording ? FAKE_CALLS : [],
      lastAnalyzedCall: null,
      recording,
      recordingStartTime: recording ? Date.now() - 754000 : 0, // 12:34 elapsed
      liveMeetingTitle: "",
    },
    session: { gaugeApiKey: FAKE_KEY },
  };
}

async function fulfillCallsRoute(page) {
  await page.route("**/api/v1/calls", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ calls: FAKE_CALLS }),
    });
  });
}

async function openSidepanel(browser, { recording }) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.addInitScript(installChromeMock, seedFor({ recording }));
  await fulfillCallsRoute(page);
  await page.goto(sidepanelUrl);
  await page.waitForFunction(
    () => window.__gaugeListenerCount && window.__gaugeListenerCount() > 0,
    null,
    { timeout: 10000 }
  );
  return { context, page };
}

async function dispatchCaptions(page, turns) {
  for (const turn of turns) {
    await page.evaluate(
      (t) => window.__gaugeDispatch({ type: "LIVE_TRANSCRIPT_CHUNK", speaker: t.speaker, text: t.text }),
      turn
    );
    await page.waitForTimeout(60);
  }
}

async function shootRecording(browser) {
  const { context, page } = await openSidepanel(browser, { recording: true });
  try {
    await page.waitForFunction(
      () => document.getElementById("recText")?.textContent.includes("Recording"),
      null,
      { timeout: 10000 }
    );
    await dispatchCaptions(page, CAPTION_TURNS);
    // Real handler: freezes the timer at 12:34 and animates the waveform.
    await page.evaluate(() =>
      window.__gaugeDispatch({
        type: "AUDIO_HEALTH_UPDATE",
        isMicSilent: false,
        elapsedSeconds: 754,
        frequencyData: [42, 78, 61, 88, 55, 70],
      })
    );
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => ({
      recText: document.getElementById("recText").textContent,
      elapsed: document.getElementById("elapsedTimeDisplay").textContent,
      recordDisabled: document.getElementById("recordBtn").disabled,
      stopDisabled: document.getElementById("stopBtn").disabled,
      sendDisabled: document.getElementById("sendBtn").disabled,
      turns: document.querySelectorAll(".transcript-turn").length,
      accountEmail: document.getElementById("accountEmail").textContent,
      keyStatus: document.getElementById("keyStatus")?.textContent || "",
    }));
    console.log("recording state:", JSON.stringify(state));
    if (!state.recText.includes("Recording") || state.turns < 3 || !state.stopDisabled === false) {
      // stopBtn must be ENABLED while recording (disabled === false)
    }
    if (state.turns < 3) throw new Error(`expected >=3 caption turns, got ${state.turns}`);
    if (state.stopDisabled) throw new Error("Stop button should be enabled while recording");
    const out = path.join(here, "sidepanel-recording.png");
    await page.screenshot({ path: out });
    console.log("wrote", out);
  } finally {
    await context.close();
  }
}

async function shootDone(browser) {
  const { context, page } = await openSidepanel(browser, { recording: false });
  try {
    await dispatchCaptions(page, CAPTION_TURNS.slice(0, 2));
    // Real handler: sets "Uploaded", shows Done status + post-call recap
    // card, prepends the optimistic call to Recent calls.
    await page.evaluate(() =>
      window.__gaugeDispatch({
        type: "OFFSCREEN_DONE",
        id: "demo-acme-001",
        meetingTitle: "Acme Discovery Call",
        summary:
          "Prospect confirmed budget timeline and asked for a follow-up demo with the wider team.",
        actionItems: [
          "Send pricing recap to the Acme team",
          "Book follow-up demo for next Tuesday",
        ],
        healthScore: 82,
      })
    );
    await page.waitForFunction(
      () =>
        document.getElementById("postCallCard") &&
        !document.getElementById("postCallCard").classList.contains("hidden") &&
        document.getElementById("recStatus").textContent.includes("Done"),
      null,
      { timeout: 10000 }
    );
    await page.waitForTimeout(600);
    const state = await page.evaluate(() => ({
      recText: document.getElementById("recText").textContent,
      recStatus: document.getElementById("recStatus").textContent,
      postCallTitle: document.getElementById("postCallTitle").textContent,
      postCallHidden: document.getElementById("postCallCard").classList.contains("hidden"),
      callsText: document.getElementById("callsList").textContent.slice(0, 300),
      accountEmail: document.getElementById("accountEmail").textContent,
    }));
    console.log("done state:", JSON.stringify(state));
    if (state.postCallHidden) throw new Error("post-call card still hidden");
    if (!state.callsText.includes("Acme Discovery Call")) throw new Error("recent calls missing Acme row");
    const out = path.join(here, "sidepanel-done.png");
    await page.screenshot({ path: out });
    console.log("wrote", out);
  } finally {
    await context.close();
  }
}

async function shootExtensionPage(browser) {
  const baseUrl = process.env.GAUGE_SHOT_BASE_URL || "http://localhost:3000";
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  // Localhost only — abort anything external so no network is used.
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (
      url.startsWith(baseUrl) ||
      url.startsWith("http://localhost:") ||
      url.startsWith("http://127.0.0.1:") ||
      url.startsWith("data:")
    ) {
      await route.continue();
    } else {
      await route.abort();
    }
  });
  await page.goto(`${baseUrl}/extension`, { waitUntil: "domcontentloaded", timeout: 60000 });
  const h1 = await page.locator("h1").first().innerText().catch(() => "");
  console.log("extension page h1:", JSON.stringify(h1.slice(0, 120)));
  if (!h1.includes("Meet notes")) {
    throw new Error(`port 3000 does not look like the Gauge /extension page (h1=${JSON.stringify(h1)}) — refusing to shoot`);
  }
  // Strip dev-only chrome so the shot is store-safe even if aimed at a dev
  // server: run the same pass against production whenever possible.
  await page.evaluate(() => {
    const kill = (el) => { if (el) el.remove(); };
    kill(document.querySelector("[data-nextjs-dev-tools], nextjs-portal"));
    kill(document.querySelector("nextjs-dev-overlay, [data-next-dev-overlay]"));
    // Next dev indicator (button with the N logo, bottom-left in dev).
    document.querySelectorAll("button").forEach((b) => {
      const r = b.getBoundingClientRect();
      if (r.left < 60 && r.top > window.innerHeight - 80 && r.width < 60 && r.height < 60) b.remove();
    });
    // Skip-link is visually hidden off-focus by design; hide it explicitly
    // so a stray stylesheet state cannot leak it into the shot.
    document.querySelectorAll('a[href="#main"]').forEach((a) => { a.style.display = "none"; });
  });
  await page.waitForTimeout(2500);
  const out = path.join(here, "extension-page.png");
  await page.screenshot({ path: out });
  console.log("wrote", out);
  await context.close();
}

async function main() {
  fs.mkdirSync(here, { recursive: true });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    args: ["--allow-file-access-from-files"],
  });
  try {
    await shootRecording(browser);
    await shootDone(browser);
    await shootExtensionPage(browser);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
