/* Gauge - Offscreen audio capture (Part 3B).
 *
 * Owns the meeting-audio MediaRecorder at 32kbps Opus. Created lazily by the
 * service worker on the user's Record click and torn down on Stop, because
 * MV3 service workers are killed after ~30s and cannot hold a MediaStream.
 *
 * Flow: OFFSCREEN_START_AUDIO { streamId?, meetingTitle } -> getUserMedia on
 * the tab stream or microphone -> MediaRecorder timeslices
 * (CHUNK_TIMESLICE_MS) buffered in memory -> on stop: single Blob ->
 * POST /api/upload-url (Bearer) -> PUT presignedUrl with backoff ->
 * POST /api/analyze { blobUrl } (Bearer) -> OFFSCREEN_DONE { id, callUrl, analysisAvailable }.
 * Vercel Blob presigned PUTs are atomic, so "chunked" here means timesliced
 * capture + chunk-plan progress + per-attempt backoff (see shared.js).
 * If the Bearer backend is not reachable, emits OFFSCREEN_ERROR with
 * manual-upload instructions instead of failing silently.
 */
import {
  AUDIO_BITRATE_BPS,
  AUDIO_CONTENT_TYPE,
  AUDIO_MIME_TYPE,
  CHUNK_TIMESLICE_MS,
  MESSAGE_TYPES,
  buildAnalyzeEndpoint,
  buildBearerHeaders,
  buildManualUploadInstructions,
  buildUploadUrlEndpoint,
  fetchWithBackoff,
  readMinuteLimitError,
  resolveFinalizeCall,
} from "./shared.js";

let recorder = null;
let mediaStream = null;
let capturedStream = null;
let micStream = null;
let audioContext = null;
let slices = [];
let recording = false;
let meetingTitle = "";
let recordingOrigin = "";
let startedAt = 0;
let stoppedRecorder = null;
let pendingAudio = null;
let uploading = false;
let lastDownloadUrl = null;
let analyserInterval = null;
let micAnalyser = null;
let silentSince = null;

function hasChrome() {
  return typeof chrome !== "undefined" && !!chrome.runtime;
}

function send(message) {
  if (!hasChrome() || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(message, () => { void chrome.runtime.lastError; });
  } catch (error) {
    console.warn("[Gauge:offscreen] send failed", error);
  }
}

function reportProgress(loadedBytes, totalBytes, chunkCount) {
  send({
    type: MESSAGE_TYPES.OFFSCREEN_CHUNK,
    loadedBytes,
    totalBytes,
    chunkCount,
    meetingTitle,
  });
}

function pickMimeType() {
  try {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(AUDIO_MIME_TYPE)) {
      return AUDIO_MIME_TYPE;
    }
  } catch {
    // fall through to the default
  }
  return "";
}

async function acquireStream(streamId) {
  if (!navigator?.mediaDevices) throw new Error("media devices unavailable");
  if (streamId) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
          },
        },
        video: false,
      });
      if (stream && stream.getAudioTracks().length > 0) {
        return { stream, source: "tab" };
      }
      stream?.getTracks().forEach((track) => track.stop());
    } catch (error) {
      console.debug("[Gauge:offscreen] tab stream unavailable, falling back to mic", error);
    }
  }

  // Fallback to microphone directly (never getDisplayMedia in offscreen document)
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    return { stream: mic, source: "mic" };
  } catch (micErr) {
    console.debug("[Gauge:offscreen] mic fallback notice:", micErr);
    const err = new Error("Unable to capture audio. Please ensure microphone permissions are granted.");
    err.needsMicPermission = true;
    throw err;
  }
}

async function startCapture({ streamId, meetingTitle: title, appOrigin }) {
  if (recording || uploading) return { ok: false, error: "Another recording is processing." };
  let streamInfo;
  try {
    streamInfo = await acquireStream(streamId);
  } catch (err) {
    return {
      ok: false,
      error: err.message || "Failed to acquire audio stream",
      needsMicPermission: Boolean(err.needsMicPermission),
    };
  }
  const rawStream = streamInfo.stream;
  const streamSource = streamInfo.source;

  meetingTitle = typeof title === "string" ? title.slice(0, 200) : "";
  recordingOrigin = appOrigin;
  slices = [];
  startedAt = Date.now();
  capturedStream = rawStream;
  let captureSource = streamSource;
  let recordStream = rawStream;

  if (streamSource === "tab") {
    // 1. Loopback rawStream to speakers so user can hear call participants.
    // 2. Mix user's microphone with tab audio so both sides of the call are recorded.
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        audioContext = new AudioCtx();
        void audioContext.resume().catch(() => {});
        const tabSource = audioContext.createMediaStreamSource(rawStream);
        tabSource.connect(audioContext.destination);

        try {
          if (navigator.mediaDevices?.getUserMedia) {
            micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const micSource = audioContext.createMediaStreamSource(micStream);
            micAnalyser = audioContext.createAnalyser();
            micAnalyser.fftSize = 64;
            micSource.connect(micAnalyser);
            const mixedDestination = audioContext.createMediaStreamDestination();
            tabSource.connect(mixedDestination);
            micSource.connect(mixedDestination);
            recordStream = mixedDestination.stream;
            captureSource = "tab+mic";
          }
        } catch (micErr) {
          console.debug("[Gauge:offscreen] Mic capture unavailable, recording tab audio only", micErr);
        }
      }
    } catch (audioCtxErr) {
      console.debug("[Gauge:offscreen] Web Audio setup failed, using raw stream", audioCtxErr);
    }
  } else {
    // Mic-only stream (e.g. testing in lobby or single speaker)
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        audioContext = new AudioCtx();
        void audioContext.resume().catch(() => {});
        const micSource = audioContext.createMediaStreamSource(rawStream);
        micAnalyser = audioContext.createAnalyser();
        micAnalyser.fftSize = 64;
        micSource.connect(micAnalyser);
      }
    } catch (audioCtxErr) {
      console.debug("[Gauge:offscreen] Mic analyzer setup notice", audioCtxErr);
    }
  }

  mediaStream = recordStream;

  try {
    const mimeType = pickMimeType();
    recorder = new MediaRecorder(mediaStream, {
      ...(mimeType ? { mimeType } : {}),
      audioBitsPerSecond: AUDIO_BITRATE_BPS,
    });
    recorder.ondataavailable = (event) => {
      if (event?.data && event.data.size > 0) {
        slices.push(event.data);
        const loaded = slices.reduce((sum, part) => sum + part.size, 0);
        reportProgress(loaded, loaded, slices.length);
      }
    };
    stoppedRecorder = new Promise((resolve) => {
      recorder.onstop = () => {
        resolve();
        if (recording) send({ type: "OFFSCREEN_CAPTURE_ENDED" });
      };
    });
    for (const track of capturedStream.getTracks()) {
      track.addEventListener("ended", () => {
        if (recording) send({ type: "OFFSCREEN_CAPTURE_ENDED" });
      }, { once: true });
    }
    recorder.start(CHUNK_TIMESLICE_MS);
    recording = true;
    startAudioHealthMonitor();
    return { ok: true, captureSource };
  } catch (error) {
    teardown();
    return { ok: false, error: error.message || "Failed to start the audio recorder." };
  }
}

function startAudioHealthMonitor() {
  if (analyserInterval) clearInterval(analyserInterval);
  silentSince = null;
  analyserInterval = setInterval(() => {
    if (!recording) return;
    let micLevel = 0;
    let frequencyData = [0, 0, 0, 0, 0, 0];
    let isMicSilent = false;

    if (micAnalyser) {
      const dataArray = new Uint8Array(micAnalyser.frequencyBinCount);
      micAnalyser.getByteFrequencyData(dataArray);

      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        sum += dataArray[i];
      }
      const avg = dataArray.length ? sum / dataArray.length : 0;
      micLevel = Math.min(100, Math.round((avg / 255) * 100));

      const binStep = Math.max(1, Math.floor(dataArray.length / 6));
      frequencyData = [0, 1, 2, 3, 4, 5].map((idx) => {
        const val = dataArray[idx * binStep] || 0;
        return Math.min(100, Math.round((val / 255) * 100));
      });

      if (micLevel < 3) {
        if (!silentSince) silentSince = Date.now();
        else if (Date.now() - silentSince > 10000) {
          isMicSilent = true;
        }
      } else {
        silentSince = null;
      }
    }

    send({
      type: MESSAGE_TYPES.AUDIO_HEALTH_UPDATE,
      micLevel,
      frequencyData,
      isMicSilent,
      elapsedSeconds: Math.floor((Date.now() - startedAt) / 1000),
    });
  }, 100);
}

async function stopCapture(transcript = "") {
  if (!recording) return { ok: true, empty: true };
  recording = false;
  try {
    if (recorder.state !== "inactive") recorder.stop();
    await stoppedRecorder;
  } finally {
    teardown();
  }

  const blob = new Blob(slices, { type: AUDIO_CONTENT_TYPE });
  slices = [];
  if (!blob.size) return { ok: true, empty: true };

  if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
  lastDownloadUrl = URL.createObjectURL(blob);
  pendingAudio = {
    blob,
    transcript,
    meetingTitle,
    origin: recordingOrigin,
    filename: `meeting-${new Date(startedAt || Date.now()).toISOString().replace(/[:.]/g, "-")}.webm`,
  };
  void uploadAudio();
  return { ok: true };
}

function teardown() {
  if (analyserInterval) {
    clearInterval(analyserInterval);
    analyserInterval = null;
  }
  micAnalyser = null;
  silentSince = null;

  try {
    if (micStream) {
      for (const track of micStream.getTracks()) track.stop();
    }
  } catch {}
  micStream = null;

  for (const stream of new Set([capturedStream, mediaStream])) {
    stream?.getTracks().forEach((track) => track.stop());
  }
  capturedStream = null;
  mediaStream = null;

  try {
    if (audioContext && audioContext.state !== "closed") {
      void audioContext.close().catch(() => {});
    }
  } catch {}
  audioContext = null;

  recorder = null;
  stoppedRecorder = null;
  recording = false;
}

async function uploadAudio() {
  if (uploading || !pendingAudio) return;
  uploading = true;
  const { blob, filename, meetingTitle, transcript, origin } = pendingAudio;
  send({ type: MESSAGE_TYPES.RECORDING_STATUS, recording: false, finalizing: true });
  try {
    const result = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "ENSURE_API_KEY" }, (response) => {
        void chrome.runtime.lastError;
        resolve(response);
      });
    });
    if (!origin || result?.appOrigin !== origin) {
      throw new Error("Reconnect the Gauge site used when you started this recording.");
    }
    const apiKey = result.apiKey;
    if (!apiKey) throw new Error("Connect your Gauge account to upload the recording.");

    const uploadRes = await fetchWithBackoff(buildUploadUrlEndpoint(origin), {
      method: "POST",
      headers: buildBearerHeaders(apiKey),
      body: JSON.stringify({ filename, fileSize: blob.size, contentType: AUDIO_CONTENT_TYPE }),
    });
    if (!uploadRes.ok) {
      const failure = await uploadRes.json().catch(() => null);
      throw new Error(failure?.error || `Could not prepare audio upload (${uploadRes.status}).`);
    }
    const { presignedUrl, blobUrl } = await uploadRes.json();
    if (!presignedUrl || !blobUrl) throw new Error("Gauge did not return an audio upload URL.");

    const putRes = await fetchWithBackoff(presignedUrl, {
      method: "PUT",
      headers: { "Content-Type": AUDIO_CONTENT_TYPE },
      body: blob,
    });
    if (!putRes.ok) throw new Error(`Audio upload failed (${putRes.status}).`);

    const analyzeRes = await fetchWithBackoff(buildAnalyzeEndpoint(origin), {
      method: "POST",
      headers: buildBearerHeaders(apiKey),
      body: JSON.stringify({ blobUrl, filename, meetingTitle, transcript }),
    });
    if (!analyzeRes.ok) {
      const quotaError = await readMinuteLimitError(analyzeRes);
      const failure = await analyzeRes.json().catch(() => null);
      throw new Error(quotaError || failure?.error || `Analysis failed (${analyzeRes.status}).`);
    }

    const analysis = await analyzeRes.json();
    const { callId, callUrl, analysisAvailable } = resolveFinalizeCall(analysis, origin);
    if (!callId) throw new Error("The server did not confirm a saved call.");
    URL.revokeObjectURL(lastDownloadUrl);
    lastDownloadUrl = null;
    pendingAudio = null;
    send({
      type: MESSAGE_TYPES.OFFSCREEN_DONE,
      id: callId,
      callUrl,
      meetingTitle,
      analysisAvailable,
      summary: analysisAvailable ? analysis.summary || "" : "",
      actionItems: analysisAvailable ? analysis.actionItems || [] : [],
      healthScore: analysisAvailable ? analysis.healthScore ?? null : null,
    });
  } catch (error) {
    send({
      type: MESSAGE_TYPES.OFFSCREEN_ERROR,
      message: error?.message || "Upload failed",
      manual: buildManualUploadInstructions(),
      downloadUrl: lastDownloadUrl,
      filename,
    });
  } finally {
    uploading = false;
  }
}

if (hasChrome() && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;
    if (message.type === MESSAGE_TYPES.OFFSCREEN_START_AUDIO) {
      startCapture(message)
        .then((result) => sendResponse?.(result))
        .catch((error) =>
          sendResponse?.({ ok: false, error: error?.message || "capture failed" }),
        );
      return true;
    }
    if (message.type === MESSAGE_TYPES.OFFSCREEN_STOP_AUDIO) {
      stopCapture(message.transcript)
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message.type === "OFFSCREEN_FORCE_FINALIZE") {
      if (!pendingAudio || uploading || recording) {
        sendResponse({ ok: false, error: "No recording is ready to retry." });
      } else {
        void uploadAudio();
        sendResponse({ ok: true });
      }
      return false;
    }
    return false;
  });
}

export const __offscreenInternals = { pickMimeType };
