import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

type Message = { type: string; [key: string]: unknown };
type Sender = { tab?: { id: number; url: string; title?: string }; url?: string; origin?: string; frameId?: number };
type Listener = (message: Message, sender: Sender, reply: (result: any) => void) => unknown;

const origin = "http://localhost:3118";
const meeting = { id: 7, title: "Synthetic meeting", url: "https://meet.google.com/abc-defg-hij" };
const unrelated = { id: 12, url: "https://teams.cloud.microsoft/meeting" };
const firstCaption = { speaker: "Alex", text: "First caption.", timestamp: 1000 };
const lastCaption = { speaker: "Sasha", text: "Final caption.", timestamp: 2000 };

function storageArea(data: Record<string, unknown>) {
  return {
    get: (defaults: object, callback?: (values: object) => void) => {
      const values = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [
        key, Object.hasOwn(data, key) ? data[key] : fallback,
      ]));
      return callback ? callback(values) : Promise.resolve(values);
    },
    set: (changes: object, callback?: () => void) => {
      Object.assign(data, changes);
      return callback ? callback() : Promise.resolve();
    },
  };
}

async function startWorker(offscreenStop = { ok: true, empty: false }) {
  vi.resetModules();
  const local: Record<string, any> = { appOrigin: origin };
  const session = { gaugeApiKey: "cn_test_synthetic_fixture" };
  let listener: Listener;
  let alarmListener: (alarm: { name: string }) => void;
  let notificationClick: (id: string) => void;
  const runtimeSend = vi.fn((message: Message, callback: (result?: object) => void) => {
    if (message.type === "OFFSCREEN_START_AUDIO") return callback({ ok: true, captureSource: "tab+mic" });
    if (message.type === "OFFSCREEN_STOP_AUDIO") return callback(offscreenStop);
    callback();
  });
  const tabSend = vi.fn((_tabId: number, message: Message, callback: (result?: object) => void) => {
    callback(message.type === "STOP_RECORDING" ? { captions: [lastCaption] } : {});
  });
  const notify = vi.fn((_id: string, _details: object, callback?: () => void) => callback?.());
  const openTab = vi.fn();
  const schedule = vi.fn();
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("chrome", {
    storage: { local: storageArea(local), session: storageArea(session) },
    offscreen: { hasDocument: async () => true },
    tabCapture: { getMediaStreamId: (_target: object, reply: (id: string) => void) => reply("fixture") },
    runtime: { sendMessage: runtimeSend, onMessage: { addListener: (handler: Listener) => { listener = handler; } } },
    tabs: {
      create: openTab,
      query: async () => [meeting],
      sendMessage: tabSend,
    },
    alarms: {
      create: schedule,
      clear: vi.fn(),
      onAlarm: { addListener: (handler: typeof alarmListener) => { alarmListener = handler; } },
    },
    notifications: {
      create: notify,
      onClicked: { addListener: (handler: typeof notificationClick) => { notificationClick = handler; } },
    },
  });
  await import("../../extension/background.js");

  function dispatch(message: Message, sender: Sender = {}) {
    return new Promise<any>((resolve) => {
      const keepOpen = listener(message, sender, resolve);
      if (!keepOpen) resolve(null);
    });
  }
  return { local, dispatch, runtimeSend, tabSend, notify, openTab, network, schedule,
    fireAlarm: () => alarmListener({ name: "callnote_finalize_retry" }),
    clickNotification: (id: string) => notificationClick(id),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.getElementById("gauge-hud-root")?.remove();
  document.getElementById("gauge-consent-banner")?.remove();
});

describe("meeting recording lifecycle", () => {
  it("scopes capture to the selected meeting and sends all its captions with exactly one audio finalize", async () => {
    const worker = await startWorker();
    const { sessionId } = await worker.dispatch({ type: "START_RECORDING" });
    expect(worker.local.recordingTabId).toBe(meeting.id);
    expect(worker.runtimeSend).toHaveBeenCalledWith(
      { type: "OFFSCREEN_START_AUDIO", streamId: "fixture", meetingTitle: meeting.title, appOrigin: origin },
      expect.any(Function),
    );
    expect(worker.tabSend.mock.calls.map(([id, message]) => [id, message.type])).toEqual([[meeting.id, "START_RECORDING"]]);
    expect(await worker.dispatch({ type: "CHECK_MEETING_RECORDING" }, { tab: unrelated })).toEqual({ sessionId: null });
    expect(await worker.dispatch({ type: "CAPTIONS_UPDATE", sessionId, captions: [{ ...firstCaption, text: "Wrong meeting." }] }, { tab: unrelated })).toEqual({ ok: false });
    expect(await worker.dispatch({ type: "CAPTIONS_UPDATE", sessionId, captions: [firstCaption] }, { tab: meeting })).toEqual({ ok: true });

    await Promise.all([worker.dispatch({ type: "STOP_RECORDING" }), worker.dispatch({ type: "STOP_RECORDING" })]);
    expect(worker.local.recording).toBe(false);
    expect(worker.runtimeSend.mock.calls.filter(([message]) => message.type === "OFFSCREEN_STOP_AUDIO")).toEqual([
      [{ type: "OFFSCREEN_STOP_AUDIO", transcript: "Alex: First caption.\nSasha: Final caption." }, expect.any(Function)],
    ]);
    expect(worker.network).not.toHaveBeenCalled();
    expect(await worker.dispatch({ type: "ENSURE_API_KEY" })).toEqual({ apiKey: "cn_test_synthetic_fixture", appOrigin: origin });
  });

  it("retries a caption-only recording by the same session and shows a degraded saved call", async () => {
    const worker = await startWorker({ ok: true, empty: true });
    worker.network
      .mockResolvedValueOnce(Response.json({ error: "Offline" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ callId: "saved/call", analysisAvailable: false }));
    const { sessionId } = await worker.dispatch({ type: "START_RECORDING" });
    await worker.dispatch({ type: "MEETING_END", sessionId, captions: [lastCaption] }, { tab: meeting });
    expect(worker.schedule).toHaveBeenCalledWith("callnote_finalize_retry", { delayInMinutes: 0.5 });
    expect(worker.local.pendingFinalize.attempts).toBe(1);
    worker.fireAlarm();
    await vi.waitFor(() => expect(worker.local.pendingFinalize).toBeNull());

    expect(worker.network).toHaveBeenCalledTimes(2);
    for (const [url, options] of worker.network.mock.calls) {
      expect(url).toBe(`${origin}/api/transcribe`);
      expect(options.body.get("sessionId")).toBe(sessionId);
      expect(options.body.get("transcript")).toBe("Sasha: Final caption.");
    }
    expect(worker.local.lastAnalyzedCall).toMatchObject({
      id: "saved/call",
      callUrl: `${origin}/app/calls/saved%2Fcall`,
      analysisAvailable: false,
    });
    expect(worker.notify).toHaveBeenCalledWith("gauge-call-saved/call", expect.objectContaining({ title: "Gauge — Call Saved" }), expect.any(Function));
    worker.clickNotification("gauge-call-first/call");
    await vi.waitFor(() => expect(worker.openTab).toHaveBeenCalledWith({ url: `${origin}/app/calls/first%2Fcall` }));
  });

  it("shares a bounded live snapshot only with the recording account on the matching top-level app page", async () => {
    const worker = await startWorker();
    await worker.dispatch({
      type: "AUTH_SYNC",
      appOrigin: origin,
      apiKey: "cn_test_synthetic_fixture",
      user: { id: "fixture-owner" },
    });
    const { sessionId } = await worker.dispatch({ type: "START_RECORDING" });
    await worker.dispatch({
      type: "CAPTIONS_UPDATE",
      sessionId,
      captions: Array.from({ length: 55 }, (_, index) => ({ ...firstCaption, text: `Caption ${index}` })),
    }, { tab: meeting });

    const url = `${origin}/app/record?liveSessionId=${sessionId}&source=extension`;
    const requester = { url, origin, frameId: 0, tab: { id: 23, url } };
    const query = { type: "GET_EXTENSION_LIVE_SNAPSHOT", sessionId, userId: "fixture-owner" };
    const snapshot = await worker.dispatch(query, requester);
    expect(snapshot.state).toBe("connected");
    expect(snapshot.entries).toHaveLength(50);
    expect(snapshot.entries[0]).toEqual({ text: "Alex: Caption 5", timestamp: 1000, isFinal: true });

    for (const rejected of [
      await worker.dispatch({ ...query, userId: "other" }, requester),
      await worker.dispatch({ ...query, sessionId: "not-active" }, requester),
      await worker.dispatch(query, { ...requester, frameId: 1 }),
      await worker.dispatch(query, { ...requester, url: url.replace("/app/record", "/app/settings") }),
      await worker.dispatch(query, { ...requester, url: url.replace(origin, "http://localhost:9000") }),
      await worker.dispatch(query, { ...requester, url: url.replace("source=extension", "source=web") }),
    ]) {
      expect(rejected).toEqual({ state: "unavailable" });
    }

    await worker.dispatch({ type: "STOP_RECORDING" });
    expect(await worker.dispatch(query, requester)).toEqual({ state: "ended" });
  });

  it("keeps the first caption and its speaker when the content script stops", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<button aria-label="Leave call"></button><div aria-live="polite">Alex: First caption.</div>';
    let listener: Listener;
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: vi.fn(), onMessage: { addListener: (handler: Listener) => { listener = handler; } } },
    });
    const source = readFileSync("extension/content.js", "utf8");
    new Function(source)();
    listener!({ type: "START_RECORDING", sessionId: "fixture" }, {}, vi.fn());
    const reply = vi.fn();
    listener!({ type: "STOP_RECORDING" }, {}, reply);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({
      captions: [expect.objectContaining({ speaker: "Alex", text: "First caption." })],
    }));
  });
});
