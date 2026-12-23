import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const popup = join(process.cwd(), "extension/popup.html");
const productionOrigin = "https://www.havegauge.in";
const legacyOrigin = "https://usegauge.vercel.app";

async function openPopup(local: Record<string, unknown>) {
  vi.resetModules();
  const markup = new DOMParser().parseFromString(readFileSync(popup, "utf8"), "text/html");
  document.body.innerHTML = markup.body.innerHTML;
  const createTab = vi.fn();
  const sendMessage = vi.fn(); // Web navigation must work while CHECK_AUTH is pending.
  vi.stubGlobal("chrome", {
    runtime: { sendMessage },
    tabs: { create: createTab, query: (_query: unknown, reply: (tabs: unknown[]) => void) => reply([]) },
    storage: {
      local: {
        get: (defaults: object, reply: (data: object) => void) => reply({ ...defaults, ...local }),
        set: (values: object, reply: () => void) => {
          Object.assign(local, values);
          reply();
        },
      },
      onChanged: { addListener: vi.fn() },
    },
  });
  await import("../../extension/popup.js");
  return createTab;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("extension popup navigation", () => {
  it.each([
    { lastMeetingSessionId: "ext-finished-1", authStatus: { state: "needs_sign_in" } },
    { recording: true, liveSessionId: "ext-live-1", authStatus: { state: "signed_in", apiKeyValid: true } },
  ])("opens the dashboard from both controls with state %j", async (data) => {
    const stored = { appOrigin: legacyOrigin, ...data };
    const createTab = await openPopup(stored);

    document.getElementById("openApp")!.click();
    document.getElementById("headerSettings")!.click();

    await vi.waitFor(() => expect(createTab.mock.calls).toEqual([
      [{ url: `${productionOrigin}/app` }],
      [{ url: `${productionOrigin}/app` }],
    ]));
    expect(stored.appOrigin).toBe(productionOrigin);
  });

  it("opens the current live transcript on the configured local origin", async () => {
    const origin = "http://localhost:3003";
    const stored = { appOrigin: origin, recording: true, liveSessionId: "ext-live+1" };
    const createTab = await openPopup(stored);
    const liveTranscript = document.getElementById("viewLiveTranscript")!;
    await vi.waitFor(() => expect(liveTranscript).not.toHaveClass("hidden"));
    liveTranscript.click();

    await vi.waitFor(() => expect(createTab).toHaveBeenCalledWith({
      url: `${origin}/app/record?liveSessionId=ext-live%2B1&source=extension`,
    }));
    expect(stored.appOrigin).toBe(origin);
  });

  it("hides the live transcript action after recording ends", async () => {
    const createTab = await openPopup({ recording: false, liveSessionId: "ext-stale-1" });
    const liveTranscript = document.getElementById("viewLiveTranscript")!;
    expect(liveTranscript).toHaveClass("hidden");
    liveTranscript.click();
    await Promise.resolve();
    expect(createTab).not.toHaveBeenCalled();
  });
});
