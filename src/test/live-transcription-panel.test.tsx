import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveTranscriptionPanel } from "@/components/live-transcription-panel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("live transcription sources", () => {
  it("uses the local extension snapshot without opening SSE", () => {
    const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const sse = vi.fn();
    vi.stubGlobal("EventSource", sse);
    render(<LiveTranscriptionPanel active sessionId="ext-fixture" extensionSource />);
    expect(post).toHaveBeenCalledWith(
      { type: "gauge:extension-live-request", sessionId: "ext-fixture" },
      window.location.origin,
    );
    expect(sse).not.toHaveBeenCalled();

    function receive(sessionId: string, snapshot: object) {
      act(() => {
        window.dispatchEvent(new MessageEvent("message", {
          source: window,
          origin: window.location.origin,
          data: { type: "gauge:extension-live-snapshot", sessionId, snapshot },
        }));
      });
    }
    const snapshot = {
      state: "connected",
      entries: [{ text: "Alex: Local caption.", timestamp: 1000, isFinal: true }],
    };
    receive("different-session", snapshot);
    expect(screen.queryByText("Alex: Local caption.")).toBeNull();
    receive("ext-fixture", snapshot);
    expect(screen.getByText("Alex: Local caption.")).toBeInTheDocument();
    receive("ext-fixture", { state: "unavailable" });
    expect(screen.queryByText("Alex: Local caption.")).toBeNull();
    expect(screen.getByText("Unavailable")).toBeInTheDocument();
  });

  it("keeps the original web recorder SSE", () => {
    const close = vi.fn();
    const post = vi.spyOn(window, "postMessage");
    const connection = { close, onmessage: null, onerror: null };
    const sse = vi.fn(function () { return connection; });
    vi.stubGlobal("EventSource", sse);
    const { unmount } = render(<LiveTranscriptionPanel active sessionId="web/session" />);
    expect(sse).toHaveBeenCalledWith("/api/transcribe/live?sessionId=web%2Fsession");
    expect(post).not.toHaveBeenCalled();
    unmount();
    expect(close).toHaveBeenCalledOnce();
  });
});
