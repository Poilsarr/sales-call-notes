import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveCallPresentation, resolveFinalizeCall } from "../../extension/shared.js";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

const ORIGIN = "https://www.havegauge.in";
const BACKGROUND = read("extension/background.js");
const OFFSCREEN = read("extension/offscreen.js");
const POPUP = read("extension/popup.js");
const SIDEPANEL = read("extension/sidepanel.js");

describe("rocksolid extension finalize status: four cases (pure helpers)", () => {
  it("a. healthy analysis: real callId + analysisAvailable===true -> Analysis Ready state + detail link", () => {
    expect(resolveFinalizeCall({ callId: "call-1", analysisAvailable: true }, ORIGIN)).toEqual({
      callId: "call-1",
      callUrl: `${ORIGIN}/app/calls/call-1`,
      analysisAvailable: true,
    });
    expect(resolveCallPresentation({ id: "call-1", analysisAvailable: true }, ORIGIN)).toEqual({
      callId: "call-1",
      callUrl: `${ORIGIN}/app/calls/call-1`,
      analysisAvailable: true,
      state: "analysis-ready",
    });
  });

  it("b. saved call, degraded analysis: real callId + analysisAvailable===false -> saved state, link retained, no analysis claim", () => {
    expect(
      resolveCallPresentation({ callId: "call-2", analysisAvailable: false, analysisDegraded: true }, ORIGIN),
    ).toEqual({
      callId: "call-2",
      callUrl: `${ORIGIN}/app/calls/call-2`,
      analysisAvailable: false,
      state: "saved",
    });
    // analysisAvailable missing/undefined is also saved-only, never ready.
    expect(resolveCallPresentation({ callId: "call-2" }, ORIGIN).state).toBe("saved");
    expect(resolveCallPresentation({ callId: "call-2", analysisAvailable: "yes" }, ORIGIN).analysisAvailable).toBe(false);
  });

  it("c. direct fallback saved call: legacy id accepted, analysis forced off by caller shape", () => {
    // Offscreen fallback passes { ...fallbackData, analysisAvailable: false }.
    expect(resolveCallPresentation({ id: "call-3", analysisAvailable: false }, ORIGIN)).toMatchObject({
      callId: "call-3",
      callUrl: `${ORIGIN}/app/calls/call-3`,
      analysisAvailable: false,
      state: "saved",
    });
    // callId wins when present; empty-string callId falls back to a real id.
    expect(resolveFinalizeCall({ callId: "", id: "call-3b" }, ORIGIN).callId).toBe("call-3b");
    expect(OFFSCREEN).toContain("...fallbackData, analysisAvailable: false");
  });

  it("d. no real callId: sessionId/null/missing never fabricated into a call link or analysis claim", () => {
    for (const result of [
      { sessionId: "ext-meet-123", analysisAvailable: true },
      { callId: null, analysisAvailable: true },
      {},
      null,
      { callId: "   " },
      { callId: 123, analysisAvailable: true },
    ]) {
      expect(resolveCallPresentation(result as never, ORIGIN)).toEqual({
        callId: null,
        callUrl: "",
        analysisAvailable: false,
        state: "unconfirmed",
      });
    }
  });

  it("stored callUrl is ignored: presentation rebuilds the link from the real id only", () => {
    expect(
      resolveCallPresentation(
        { id: "call-4", analysisAvailable: false, callUrl: `${ORIGIN}/app/calls/ext-fabricated` },
        ORIGIN,
      ).callUrl,
    ).toBe(`${ORIGIN}/app/calls/call-4`);
    // A stored detail URL with no real id yields no detail link at all.
    expect(
      resolveCallPresentation({ sessionId: "ext-x", callUrl: `${ORIGIN}/app/calls/ext-x` }, ORIGIN).callUrl,
    ).toBe("");
  });
});

describe("rocksolid extension finalize status: presentation surfaces", () => {
  it("background OFFSCREEN_DONE resolves via the presentation helper and confirms honestly", () => {
    expect(BACKGROUND).toContain("resolveCallPresentation(message, origin)");
    expect(BACKGROUND).toContain("Gauge — Upload Not Confirmed");
    expect(BACKGROUND).not.toContain("String(message.id)");
    expect(BACKGROUND).not.toContain("result?.callId || sessionId");
  });

  it("background captions finalize keeps Worker-A honest three-way notifications", () => {
    expect(BACKGROUND).toContain("resolveFinalizeCall(result, origin)");
    expect(BACKGROUND).toContain('title: "Gauge — Transcript Saved"');
    expect(BACKGROUND).toContain('title: "Gauge — Transcript Uploaded"');
  });

  it("background notification click-through rebuilds the URL from the real id, else the calls list", () => {
    const click = BACKGROUND.slice(BACKGROUND.indexOf("chrome.notifications.onClicked"));
    expect(click).toContain("resolveCallPresentation(stored.lastAnalyzedCall, origin)");
    expect(click).not.toContain("migrateCallUrl(stored.lastAnalyzedCall.callUrl)");
  });

  it("popup recap uses the helper: saved-only wording, summary only when analysis is available", () => {
    expect(POPUP).toContain("resolveCallPresentation(lastCall)");
    expect(POPUP).toContain('"Call saved. Analysis is unavailable."');
    expect(POPUP).toContain("analysisAvailable && lastCall.summary");
    expect(POPUP).not.toContain("buildCallDetailUrl");
    expect(POPUP).not.toContain("migrateCallUrl(lastCall.callUrl)");
  });

  it("sidepanel post-call card uses the helper: unconfirmed vs saved vs analysis-ready, list fallback link", () => {
    expect(SIDEPANEL).toContain("resolveCallPresentation(callData)");
    expect(SIDEPANEL).toContain('"No call was confirmed by Gauge yet. Open Gauge to check your calls."');
    expect(SIDEPANEL).toContain('"Not Confirmed"');
    expect(SIDEPANEL).toContain("no saved call was confirmed");
    expect(SIDEPANEL).not.toContain("migrateCallUrl(callData.callUrl)");
  });

  it("offscreen completion refuses to announce success without a confirmed call", () => {
    expect(OFFSCREEN).toContain("resolveFinalizeCall(result)");
    expect(OFFSCREEN).toContain('throw new Error("The server did not confirm a saved call.")');
    expect(OFFSCREEN).not.toContain("buildCallDetailUrl(fallbackData");
  });
});
