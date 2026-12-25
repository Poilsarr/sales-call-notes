/* Gauge - Service worker (Part 3B, slim).
 *
 * The worker NEVER holds audio state: recording lives in the offscreen
 * document (MV3 kills workers after ~30s; MediaStream cannot survive that),
 * and captions live in chrome.storage.local. This file only:
 *   1. relays START/STOP_RECORDING (side panel) -> offscreen document,
 *   2. persists CAPTIONS_UPDATE / MEETING_END batches from content.js,
 *   3. runs the captions finalize POST with alarms for retry (alarms survive
 *      worker death; no setTimeout chains anywhere).
 * Finalize logic keeps the pre-3B shape (queueFinalize / retryPendingFinalize
 * with UPLOAD_BACKOFF_MS backoff), but authenticates with the pasted Bearer
 * key from chrome.storage.session instead of the Clerk cookie.
 */
import {
  buildFinalizeFormData,
  MAX_PENDING_CAPTIONS,
  MAX_RETRY_ATTEMPTS,
  MESSAGE_TYPES,
  buildFinalizeEndpoint,
  buildFinalizeTranscriptText,
  classifyUploadStatus,
  createLiveSessionId,
  exchangeSessionTokenForKey,
  exchangeSessionTokenForKeyDetailed,
  fetchSessionStatusDetailed,
  formatMomentTag,
  getApiKeyFromSession,
  getAppOrigin,
  getClerkSessionToken,
  nextBackoffDelay,
  normalizeCaptionBatch,
  recordUploadError,
  resolveCallPresentation,
  resolveFinalizeCall,
  setApiKeyInSession,
  setAppOrigin,
} from "./shared.js";

const STORAGE_DEFAULTS = {
  pendingCaptions: [],
  liveSessionId: null,
  liveMeetingTitle: "",
  lastMeetingSessionId: null,
  lastMeetingCaptions: [],
  lastMeetingTabId: null,
  uploadStatus: { state: "idle", at: 0 },
  authStatus: { state: "unknown", at: 0 },
  pendingRetries: 0,
  lastUploadAt: null,
  lastUploadError: null,
  recording: false,
  recordingAccount: null,
  recordingTabId: null,
  pendingBookmarks: [],
  lastAnalyzedCall: null,
};

const PENDING_FLUSH_KEY = "pendingFinalize";
const FINALIZE_RETRY_ALARM = "callnote_finalize_retry";
const OFFSCREEN_URL = "offscreen.html";

let inFlightFinalize = false;
let startingRecording = null;
let stoppingRecording = null;
let writingCaptions = Promise.resolve();

function sendRuntimeMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      resolve(response || (error ? { ok: false, error: error.message } : null));
    });
  });
}

function sendMeetingMessage(tabId, message) {
  if (!Number.isInteger(tabId)) return Promise.resolve(null);
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      void chrome.runtime.lastError;
      resolve(response || null);
    });
  });
}

function isMeetingTab(tab) {
  if (!Number.isInteger(tab?.id) || !tab.url) return false;
  try {
    const { protocol, hostname } = new URL(tab.url);
    return protocol === "https:" && (
      ["meet.google.com", "teams.microsoft.com", "teams.cloud.microsoft", "teams.live.com"].includes(hostname) ||
      hostname.endsWith(".zoom.us")
    );
  } catch {
    return false;
  }
}

function hasChrome() {
  return typeof chrome !== "undefined" && !!chrome.runtime;
}

async function getStored(keys) {
  if (!hasChrome() || !chrome.storage?.local) return { ...STORAGE_DEFAULTS };
  return new Promise((resolve) => {
    chrome.storage.local.get({ ...STORAGE_DEFAULTS, ...keys }, (data) => resolve(data));
  });
}

async function setStored(values) {
  if (!hasChrome() || !chrome.storage?.local) return;
  return new Promise((resolve) => {
    chrome.storage.local.set(values, resolve);
  });
}

// Auth-split: API-key validity and web-session validity are tracked
// separately (additive fields on authStatus; old stored shapes without
// them read as "not proven" — null-safe by design).
//   apiKeyValid    — a cn_live_/cn_test_ key validated this refresh
//   webSessionValid — a Clerk __session cookie exchanged successfully
//                     (or AUTH_SYNC arrived from the signed-in web page)
// state stays "signed_in" when EITHER is proven (captures upload via the
// API key). The website checks its session when opening the dashboard.
// A definitively rejected key/session clears signed_in; a transient
// network failure preserves previously proven flags without granting new
// ones. Identical statuses are not rewritten (popup listens to storage).
async function refreshAuthStatus() {
  const stored = await getStored({ authStatus: { state: "unknown" } });
  const prev = stored.authStatus || {};
  let apiKey = await getApiKeyFromSession();

  let apiKeyValid = false;
  let webSessionValid = false;
  let networkFailed = false;
  let plan = prev.plan || "free";
  let email = prev.email || "";
  let userId = prev.userId || "";

  // 1. Validate the stored API key (definitive rejection vs network blip).
  if (apiKey) {
    const { session, networkError } = await fetchSessionStatusDetailed(apiKey);
    if (session && session.authenticated) {
      apiKeyValid = true;
      plan = (session.plan || plan).toLowerCase();
      email = session.user?.email || email;
      userId = session.user?.id || "";
    } else if (networkError) {
      networkFailed = true;
    }
  }

  // 2. Attempt Clerk-cookie exchange — the only path that proves a web
  //    session (and mints/refreshes the API key).
  const clerkToken = await getClerkSessionToken();
  if (clerkToken) {
    const { data: exchange, networkError } = await exchangeSessionTokenForKeyDetailed(clerkToken);
    if (exchange && (exchange.raw || exchange.user)) {
      webSessionValid = true;
      apiKeyValid = true;
      apiKey = exchange.raw || clerkToken;
      await setApiKeyInSession(apiKey);
      plan = (exchange.plan || plan).toLowerCase();
      email = exchange.user?.email || email;
      userId = exchange.user?.id || "";
    } else if (networkError) {
      networkFailed = true;
    }
  }

  // 3. Total network failure with nothing freshly proven: preserve the
  //    previously proven flags/state (offline capture), grant nothing new.
  if (networkFailed && !apiKeyValid && !webSessionValid) {
    if (prev.state === "signed_in" && (prev.webSessionValid === true || prev.apiKeyValid === true)) {
      return prev;
    }
    if (prev.state === "signed_in" && prev.email) {
      // Legacy stored shape (pre-split): key was proven at some point but
      // the web session was never proven — do not upgrade it to web-valid.
      const status = { state: "signed_in", plan, email, apiKeyValid: true, webSessionValid: false, at: Date.now() };
      await setStored({ authStatus: status });
      return status;
    }
  }

  // 4. Either credential proven this refresh → signed in (flags say which).
  if (apiKeyValid || webSessionValid) {
    const status = { state: "signed_in", plan, email, userId, apiKeyValid, webSessionValid, at: Date.now() };
    const unchanged =
      prev.state === status.state &&
      prev.plan === status.plan &&
      prev.email === status.email &&
      prev.userId === status.userId &&
      prev.apiKeyValid === status.apiKeyValid &&
      prev.webSessionValid === status.webSessionValid;
    if (!unchanged) await setStored({ authStatus: status });
    return unchanged ? prev : status;
  }

  // 5. No valid key and no valid web session (definitive rejections, or
  //    nothing stored at all) → needs sign-in. Never preserve signed_in
  //    on API-key validation failure alone.
  const status = { state: "needs_sign_in", plan: "free", email: "", apiKeyValid: false, webSessionValid: false, at: Date.now() };
  const unchanged =
    prev.state === status.state && prev.apiKeyValid === false && prev.webSessionValid === false;
  if (!unchanged) await setStored({ authStatus: status });
  return unchanged ? prev : status;
}

// --- Offscreen lifecycle (lazy: only on the user's Record click) ---
async function ensureOffscreenDocument() {
  if (!hasChrome() || !chrome.offscreen) return false;
  try {
    if (typeof chrome.offscreen.hasDocument === "function") {
      if (await chrome.offscreen.hasDocument()) return true;
    }
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["USER_MEDIA", "BLOBS"],
      justification:
        "Record meeting-tab audio at 32kbps Opus after the user clicks Record. No capture runs otherwise.",
    });
    return true;
  } catch (error) {
    console.warn("[Gauge] offscreen setup failed", error);
    return false;
  }
}

async function getTabStreamId(tabId) {
  // Chrome grants tab capture after the user invokes the extension on this tab.
  try {
    if (!hasChrome() || !chrome.tabCapture?.getMediaStreamId) return undefined;
    if (!Number.isInteger(tabId)) return undefined;
    return await new Promise((resolve) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
        if (chrome.runtime?.lastError) resolve(undefined);
        else resolve(streamId || undefined);
      });
    });
  } catch {
    return undefined;
  }
}

async function presentSavedCall(message, tabId) {
  const origin = await getAppOrigin();
  const { callId, callUrl, analysisAvailable } = resolveCallPresentation(message, origin);
  if (!callId) return false;
  const lastAnalyzedCall = {
    id: callId,
    callUrl,
    analysisAvailable,
    meetingTitle: message.meetingTitle,
    summary: analysisAvailable ? message.summary || "" : "",
    actionItems: analysisAvailable ? message.actionItems || [] : [],
    healthScore: analysisAvailable ? message.healthScore ?? null : null,
    at: Date.now(),
  };
  await setStored({
    lastAnalyzedCall,
    uploadStatus: { state: "finalized", at: Date.now() },
    lastUploadAt: Date.now(),
    lastUploadError: null,
    lastAudioUploadError: null,
  });
  if (chrome.notifications?.create) {
    chrome.notifications.create(`gauge-call-${callId}`, {
      type: "basic",
      iconUrl: "icon128.png",
      title: analysisAvailable ? "Gauge — Call Analysis Ready" : "Gauge — Call Saved",
      message: analysisAvailable
        ? `${message.meetingTitle || "Sales Call"} notes are ready to view.`
        : `${message.meetingTitle || "Sales Call"} was saved. Click to open the call.`,
      priority: 2,
    }, () => { void chrome.runtime.lastError; });
  }
  await sendMeetingMessage(tabId, { type: MESSAGE_TYPES.MEETING_FINALIZE_SUCCESS, call: lastAnalyzedCall });
  return true;
}

async function retryPendingFinalize() {
  if (inFlightFinalize) return;
  inFlightFinalize = true;
  try {
    const stored = await getStored({ [PENDING_FLUSH_KEY]: null });
    const pending = stored[PENDING_FLUSH_KEY];
    if (!pending) return;
    const { sessionId, meetingTitle, captions, tabId } = pending;
    const transcript = buildFinalizeTranscriptText(captions);
    const origin = await getAppOrigin();
    const apiKey = await getApiKeyFromSession();
    const attempts = (pending.attempts || 0) + 1;
    let failure = "needs_reauth";
    let errorText = "Connect Gauge to save your captions, then retry Send.";
    if (apiKey) {
      await setStored({ uploadStatus: { state: "finalizing", at: Date.now() } });
      try {
        const response = await fetch(buildFinalizeEndpoint(origin), {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: buildFinalizeFormData({ sessionId, meetingTitle, transcript, captions }),
        });
        const result = await response.json().catch(() => null);
        if (response.ok) {
          const presentation = resolveFinalizeCall(result, origin);
          if (await presentSavedCall({ ...result, ...presentation, meetingTitle }, tabId)) {
            await setStored({ [PENDING_FLUSH_KEY]: null });
            await chrome.alarms.clear(FINALIZE_RETRY_ALARM);
            return;
          }
        }
        failure = response.ok ? "unconfirmed" : classifyUploadStatus(response.status);
        errorText = result?.error || (response.ok ? "Gauge did not confirm a saved call." : `Caption upload failed (${response.status}).`);
        if (result?.code === "MINUTE_LIMIT_EXCEEDED") failure = "client_error";
      } catch {
        failure = "network_error";
        errorText = "Could not reach Gauge to save captions.";
      }
    }

    await setStored({ [PENDING_FLUSH_KEY]: { ...pending, attempts } });
    await recordUploadError(null, failure, errorText);
    if (["server_error", "network_error", "rate_limited"].includes(failure) && attempts < MAX_RETRY_ATTEMPTS) {
      await chrome.alarms.create(FINALIZE_RETRY_ALARM, {
        delayInMinutes: Math.max(nextBackoffDelay(attempts - 1) / 60000, 0.5),
      });
    }
    void sendMeetingMessage(tabId, { type: "MEETING_FINALIZE_FAILED", message: errorText });
  } finally {
    inFlightFinalize = false;
  }
}

async function startRecording(message = {}, tab) {
  if (startingRecording) return startingRecording;
  startingRecording = beginRecording(message, tab).finally(() => { startingRecording = null; });
  return startingRecording;
}

async function beginRecording(message, tab) {
  const stored = await getStored({ [PENDING_FLUSH_KEY]: null });
  if (stored.recording) return { ok: false, error: "A meeting is already recording." };
  if (stoppingRecording || stored.uploadStatus?.state === "finalizing") {
    return { ok: false, error: "Wait for the current recording to finish uploading." };
  }
  if (stored[PENDING_FLUSH_KEY]) {
    return { ok: false, error: "Finish sending the previous meeting’s captions first." };
  }
  const target = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!isMeetingTab(target)) return { ok: false, error: "Open a Google Meet, Teams, or Zoom meeting to record." };
  if (!await ensureOffscreenDocument()) return { ok: false, error: "Could not prepare audio capture." };
  const streamId = await getTabStreamId(target.id);
  const meetingTitle = (message.meetingTitle || target.title || "").slice(0, 200);
  const appOrigin = await getAppOrigin();
  const result = await sendRuntimeMessage({ type: MESSAGE_TYPES.OFFSCREEN_START_AUDIO, streamId, meetingTitle, appOrigin });
  if (!result?.ok) {
    if (result?.needsMicPermission) {
      await chrome.tabs.create({ url: chrome.runtime.getURL("permission.html") });
    }
    return result || { ok: false, error: "Could not start audio capture." };
  }

  const sessionId = createLiveSessionId(meetingTitle);
  await setStored({
    recording: true,
    recordingTabId: target.id,
    recordingStartTime: Date.now(),
    recordingAccount: stored.authStatus?.state === "signed_in" && stored.authStatus.userId
      ? { origin: appOrigin, userId: stored.authStatus.userId }
      : null,
    liveSessionId: sessionId,
    liveMeetingTitle: meetingTitle,
    pendingCaptions: [],
    pendingBookmarks: [],
    lastMeetingCaptions: [],
    lastMeetingTabId: target.id,
    uploadStatus: { state: "idle", at: Date.now() },
    lastUploadError: null,
    lastAudioUploadError: null,
    captureSource: result.captureSource,
  });
  void sendMeetingMessage(target.id, { type: MESSAGE_TYPES.START_RECORDING, sessionId, captureSource: result.captureSource });
  return { ...result, sessionId };
}

async function rememberCaptions(message, sender) {
  const stored = await getStored({});
  if (!stored.recording || message.sessionId !== stored.liveSessionId || (isMeetingTab(sender.tab) && sender.tab.id !== stored.recordingTabId)) return false;
  const batch = normalizeCaptionBatch(message.captions || [], stored.liveMeetingTitle, stored.liveSessionId);
  await setStored({ pendingCaptions: stored.pendingCaptions.concat(batch).slice(-MAX_PENDING_CAPTIONS) });
  return true;
}

async function stopRecording(message = {}, sender = {}) {
  if (stoppingRecording) return stoppingRecording;
  stoppingRecording = finishRecording(message, sender).finally(() => { stoppingRecording = null; });
  return stoppingRecording;
}

async function finishRecording(message, sender) {
  const stored = await getStored({});
  if (!stored.recording) return { ok: true };
  if (isMeetingTab(sender.tab) && sender.tab.id !== stored.recordingTabId) return { ok: false, error: "This tab is not being recorded." };
  if (message.type === MESSAGE_TYPES.MEETING_END && message.sessionId !== stored.liveSessionId) return { ok: false };

  const finalBatch = message.type === MESSAGE_TYPES.MEETING_END
    ? message
    : await sendMeetingMessage(stored.recordingTabId, { type: MESSAGE_TYPES.STOP_RECORDING });
  await writingCaptions;
  const { pendingCaptions, lastMeetingCaptions } = await getStored({});
  const sessionId = stored.liveSessionId;
  const meetingTitle = finalBatch?.meetingTitle || stored.liveMeetingTitle;
  const captions = pendingCaptions
    .concat(normalizeCaptionBatch(finalBatch?.captions || [], meetingTitle, sessionId), lastMeetingCaptions)
    .slice(-MAX_PENDING_CAPTIONS);
  await setStored({
    recording: false,
    recordingTabId: null,
    liveSessionId: null,
    liveMeetingTitle: "",
    pendingCaptions: [],
    lastMeetingSessionId: sessionId,
    lastMeetingCaptions: captions,
    uploadStatus: { state: "finalizing", at: Date.now() },
  });
  void sendRuntimeMessage({ type: MESSAGE_TYPES.RECORDING_STATUS, recording: false, finalizing: true });
  const job = { sessionId, meetingTitle, captions, tabId: stored.recordingTabId };
  const result = await sendRuntimeMessage({
    type: MESSAGE_TYPES.OFFSCREEN_STOP_AUDIO,
    transcript: buildFinalizeTranscriptText(captions),
  });
  if (result?.ok && !result.empty) return result;
  if (captions.length) {
    await setStored({ [PENDING_FLUSH_KEY]: job });
    await retryPendingFinalize();
  } else if (!result?.ok) {
    await recordUploadError(null, "capture_error", result?.error || "Audio capture was unavailable.");
  } else {
    await setStored({ uploadStatus: { state: "idle", at: Date.now() } });
    void sendRuntimeMessage({ type: MESSAGE_TYPES.OFFSCREEN_DONE, empty: true });
    void sendMeetingMessage(job.tabId, { type: "MEETING_FINALIZE_FAILED", message: "Nothing was captured." });
  }
  return result || { ok: false, error: "Audio capture was unavailable." };
}

if (hasChrome() && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;

    if (message.type === MESSAGE_TYPES.CHECK_AUTH) {
      refreshAuthStatus()
        .then((status) => sendResponse?.({ type: MESSAGE_TYPES.AUTH_STATUS, status }))
        .catch(() => sendResponse?.({ type: MESSAGE_TYPES.AUTH_STATUS, status: { state: "unknown" } }));
      return true;
    }

    if (message.type === MESSAGE_TYPES.AUTH_SYNC) {
      (async () => {
        if (message.appOrigin) {
          await setAppOrigin(message.appOrigin);
        }
        // AUTH_SYNC only arrives from the signed-in web page, so it proves
        // a web session; the API key is valid only if one was supplied or
        // successfully exchanged from the Clerk cookie just now.
        let apiKeyValid = false;
        if (message.apiKey) {
          await setApiKeyInSession(message.apiKey);
          apiKeyValid = true;
        } else {
          const clerkToken = await getClerkSessionToken();
          if (clerkToken) {
            try {
              const exchange = await exchangeSessionTokenForKey(clerkToken);
              if (exchange?.raw) {
                await setApiKeyInSession(exchange.raw);
                apiKeyValid = true;
              }
            } catch {}
          }
        }
        const stored = await getStored({ authStatus: {} });
        const existingAuth = stored.authStatus || {};
        const plan = (message.plan || existingAuth.plan || "free").toLowerCase();
        const email = message.user?.email || existingAuth.email || "";
        const status = {
          state: "signed_in",
          plan,
          email,
          userId: typeof message.user?.id === "string" ? message.user.id : "",
          apiKeyValid: apiKeyValid || existingAuth.apiKeyValid === true,
          webSessionValid: true,
          at: Date.now(),
        };
        await setStored({
          authStatus: status,
        });
        sendResponse?.({ ok: true, status });
      })().catch((err) => {
        sendResponse?.({ ok: false, error: err?.message });
      });
      return true;
    }

    if (message.type === "GET_EXTENSION_LIVE_SNAPSHOT") {
      (async () => {
        if (!sender.tab || sender.frameId !== 0 || !sender.url) return { state: "unavailable" };
        const url = new URL(sender.url);
        const origin = await getAppOrigin();
        const trustedOrigin = url.origin === "https://www.havegauge.in" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
        if (!trustedOrigin || url.origin !== origin || (sender.origin && sender.origin !== origin) ||
            url.pathname !== "/app/record" || url.searchParams.get("source") !== "extension" ||
            !message.sessionId || url.searchParams.get("liveSessionId") !== message.sessionId) {
          return { state: "unavailable" };
        }

        const stored = await getStored({});
        const owner = stored.recordingAccount;
        if (owner?.origin !== origin || !owner.userId || owner.userId !== message.userId ||
            stored.authStatus?.state !== "signed_in" || stored.authStatus.userId !== owner.userId) {
          return { state: "unavailable" };
        }
        if (!stored.recording || stored.liveSessionId !== message.sessionId) return { state: "ended" };
        return {
          state: "connected",
          entries: stored.pendingCaptions.slice(-50).map((caption) => ({
            text: caption.speaker ? `${caption.speaker}: ${caption.text}` : caption.text,
            timestamp: Date.parse(caption.timestamp),
            isFinal: true,
          })),
        };
      })().then(sendResponse).catch(() => sendResponse({ state: "unavailable" }));
      return true;
    }

    if (message.type === "CHECK_MEETING_RECORDING") {
      getStored({}).then((stored) => sendResponse({
        sessionId: sender.tab?.id === stored.recordingTabId && stored.recording ? stored.liveSessionId : null,
      })).catch(() => sendResponse({ sessionId: null }));
      return true;
    }
    if (message.type === MESSAGE_TYPES.CAPTIONS_UPDATE) {
      writingCaptions = writingCaptions
        .then(() => rememberCaptions(message, sender))
        .catch((error) => console.warn("[Gauge] Failed to retain captions", error));
      writingCaptions.then((ok) => sendResponse({ ok: Boolean(ok) }));
      return true;
    }

    if (message.type === "ENSURE_API_KEY") {
      (async () => {
        let key = await getApiKeyFromSession();
        if (!key) {
          const clerkToken = await getClerkSessionToken();
          if (clerkToken) {
            try {
              const exchange = await exchangeSessionTokenForKey(clerkToken);
              key = exchange?.raw || clerkToken;
              if (key) await setApiKeyInSession(key);
            } catch {
              key = clerkToken;
              await setApiKeyInSession(key);
            }
          }
        }
        sendResponse?.({ apiKey: key || null, appOrigin: await getAppOrigin() });
      })().catch(() => sendResponse?.({ apiKey: null }));
      return true;
    }

    if (message.type === MESSAGE_TYPES.OPEN_PERMISSION_PAGE || message.type === "OPEN_PERMISSION_PAGE") {
      if (chrome.tabs?.create) {
        chrome.tabs.create({ url: chrome.runtime.getURL("permission.html") });
      }
      sendResponse?.({ ok: true });
      return false;
    }

    if (message.type === MESSAGE_TYPES.MIC_PERMISSION_GRANTED || message.type === "MIC_PERMISSION_GRANTED") {
      setStored({ micPermissionGranted: true }).catch(() => {});
      sendResponse?.({ ok: true });
      return false;
    }

    if (message.type === MESSAGE_TYPES.START_RECORDING) {
      startRecording(message, isMeetingTab(sender.tab) ? sender.tab : undefined)
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message.type === MESSAGE_TYPES.BOOKMARK_MOMENT) {
      (async () => {
        const stored = await getStored({ pendingBookmarks: [], lastMeetingCaptions: [] });
        if (!stored.recording || (isMeetingTab(sender.tab) && sender.tab.id !== stored.recordingTabId)) return;
        const bookmarks = stored.pendingBookmarks || [];
        const bookmark = {
          type: message.momentType || "decision",
          elapsedSec: message.elapsedSec || 0,
          timestamp: Date.now(),
        };
        bookmarks.push(bookmark);
        const tagText = formatMomentTag(bookmark.type, bookmark.elapsedSec);
        const markerCaption = {
          text: tagText,
          timestamp: Date.now(),
          isMarker: true,
        };
        const updatedCaptions = (stored.lastMeetingCaptions || []).concat([markerCaption]);
        await setStored({
          pendingBookmarks: bookmarks,
          lastMeetingCaptions: updatedCaptions,
        });
      })().catch(() => {});
      return false;
    }

    if (message.type === "OFFSCREEN_CAPTURE_ENDED") {
      stopRecording().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message.type === MESSAGE_TYPES.RECORDING_STATUS && message.finalizing && sender.url === chrome.runtime.getURL(OFFSCREEN_URL)) {
      setStored({ uploadStatus: { state: "finalizing", at: Date.now() } }).catch(() => {});
      return false;
    }

    if (message.type === MESSAGE_TYPES.OFFSCREEN_DONE && !message.empty) {
      getStored({}).then((stored) => presentSavedCall(message, stored.lastMeetingTabId))
        .catch((err) => console.warn("[Gauge] Failed to display saved call", err));
      return false;
    }

    if (message.type === MESSAGE_TYPES.OFFSCREEN_ERROR) {
      (async () => {
        const stored = await getStored({});
        await recordUploadError(null, "audio_upload_error", message.message);
        await setStored({ lastAudioUploadError: message });
        await sendMeetingMessage(stored.lastMeetingTabId, {
          type: "MEETING_FINALIZE_FAILED",
          message: "Open Gauge to retry upload.",
        });
      })().catch(() => {});
      return false;
    }

    if (message.type === "FORCE_FINALIZE_AUDIO") {
      (async () => {
        const stored = await getStored({ [PENDING_FLUSH_KEY]: null });
        if (stored.recording || stored.uploadStatus?.state === "finalizing") return { ok: false, error: "A recording is already processing." };
        if (stored[PENDING_FLUSH_KEY]) {
          await retryPendingFinalize();
          return { ok: true };
        }
        const result = await sendRuntimeMessage({ type: "OFFSCREEN_FORCE_FINALIZE" });
        return result || { ok: false, error: "No recording is available to retry." };
      })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message.type === MESSAGE_TYPES.STOP_RECORDING || message.type === MESSAGE_TYPES.MEETING_END) {
      stopRecording(message, sender)
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    return false;
  });

  chrome.tabs?.onRemoved?.addListener((tabId) => {
    getStored({}).then((stored) => {
      if (stored.recording && stored.recordingTabId === tabId) return stopRecording();
    }).catch(() => {});
  });

  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === FINALIZE_RETRY_ALARM) {
      retryPendingFinalize().catch((error) => {
        console.warn("[Gauge] Finalize retry failed", error);
      });
    }
  });

  if (hasChrome() && chrome.storage?.session?.setAccessLevel) {
    chrome.storage.session
      .setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" })
      .catch(() => {});
  }

  chrome.runtime.onInstalled?.addListener(() => {
    refreshAuthStatus().catch(() => {});
    if (chrome.action?.getPopup && chrome.sidePanel?.setPanelBehavior) {
      chrome.action.getPopup({}).then((popup) => {
        if (!popup) return chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      }).catch(() => {});
    }
  });
  chrome.runtime.onStartup?.addListener(() => {
    setStored({ recording: false, recordingTabId: null, liveSessionId: null, captureSource: null })
      .then(() => refreshAuthStatus())
      .catch(() => {});
  });

  if (hasChrome() && chrome.cookies?.onChanged) {
    let cookieDebounceTimer = null;
    chrome.cookies.onChanged.addListener((changeInfo) => {
      const domain = changeInfo?.cookie?.domain || "";
      const name = changeInfo?.cookie?.name || "";
      if (
        name === "__session" ||
        domain.includes("havegauge.in") ||
        domain.includes("localhost") ||
        domain.includes("127.0.0.1")
      ) {
        if (cookieDebounceTimer) clearTimeout(cookieDebounceTimer);
        cookieDebounceTimer = setTimeout(() => {
          refreshAuthStatus().catch(() => {});
        }, 1500);
      }
    });
  }

  if (hasChrome() && chrome.commands?.onCommand) {
    chrome.commands.onCommand.addListener((command, tab) => {
      (async () => {
        const stored = await getStored({});
        if (command === "toggle-recording") {
          if (stored.recording) await stopRecording();
          else await startRecording({}, tab);
        } else if (command === "bookmark-moment" && stored.recording) {
          await sendMeetingMessage(stored.recordingTabId, { type: MESSAGE_TYPES.BOOKMARK_MOMENT, momentType: "decision" });
        }
      })().catch((error) => console.warn("[Gauge] Shortcut failed", error));
    });
  }

  if (hasChrome() && chrome.notifications?.onClicked) {
    chrome.notifications.onClicked.addListener(async (notificationId) => {
      const origin = await getAppOrigin();
      const callId = notificationId.startsWith("gauge-call-") ? notificationId.slice("gauge-call-".length) : "";
      if (callId) chrome.tabs.create({ url: `${origin}/app/calls/${encodeURIComponent(callId)}` });
    });
  }
}
