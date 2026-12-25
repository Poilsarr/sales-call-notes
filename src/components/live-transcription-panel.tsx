"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Radio, Waves } from "lucide-react";

import type { LiveTranscriptionEvent } from "@/lib/live-transcription-bus";

type TranscriptEntry = Pick<Extract<LiveTranscriptionEvent, { type: "transcript" }>, "text" | "timestamp" | "isFinal">;

type LiveTranscriptionPanelProps = {
  active: boolean;
  sessionId: string;
  extensionSource?: boolean;
};

export function LiveTranscriptionPanel({ active, sessionId, extensionSource = false }: LiveTranscriptionPanelProps) {
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "ended" | "error">(
    active ? "connecting" : "idle",
  );
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);

  // Reset local view state when the active/sessionId props change. Adjusted
  // during render (not in an effect) so there's no stale-frame flash between
  // the prop change and the reset.
  const [prevActive, setPrevActive] = useState(active);
  const [prevSessionId, setPrevSessionId] = useState(sessionId);
  const [prevExtensionSource, setPrevExtensionSource] = useState(extensionSource);
  if (prevActive !== active || prevSessionId !== sessionId || prevExtensionSource !== extensionSource) {
    setPrevActive(active);
    setPrevSessionId(sessionId);
    setPrevExtensionSource(extensionSource);
    setStatus(active ? "connecting" : "idle");
    setEntries([]);
  }

  useEffect(() => {
    if (!active) return;

    if (extensionSource) {
      const origin = window.location.origin;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      function requestSnapshot() {
        window.postMessage({ type: "gauge:extension-live-request", sessionId }, origin);
        if (!timeout) {
          timeout = setTimeout(() => {
            setStatus("error");
            setEntries([]);
            timeout = undefined;
          }, 5000);
        }
      }
      function receiveSnapshot(event: MessageEvent) {
        if (event.source !== window || event.origin !== origin ||
            event.data?.type !== "gauge:extension-live-snapshot" || event.data.sessionId !== sessionId) return;
        const snapshot = event.data.snapshot;
        clearTimeout(timeout);
        timeout = undefined;
        if (snapshot?.state === "connected" && Array.isArray(snapshot.entries)) {
          setStatus("connected");
          setEntries(snapshot.entries.slice(-50));
        } else if (snapshot?.state === "ended") {
          setStatus("ended");
          clearInterval(poll);
        } else {
          setStatus("error");
          setEntries([]);
        }
      }
      window.addEventListener("message", receiveSnapshot);
      const poll = setInterval(requestSnapshot, 3000);
      requestSnapshot();
      return () => {
        window.removeEventListener("message", receiveSnapshot);
        clearInterval(poll);
        clearTimeout(timeout);
      };
    }

    const eventSource = new EventSource(
      `/api/transcribe/live?sessionId=${encodeURIComponent(sessionId)}`,
    );

    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as LiveTranscriptionEvent;

        if (payload.type === "connected") {
          setStatus("connected");
          return;
        }

        if (payload.type === "transcript") {
          setStatus("connected");
          setEntries((current) => [...current, payload].slice(-50));
        }
      } catch {
        setStatus("error");
      }
    };

    eventSource.onerror = () => {
      setStatus("error");
      eventSource.close();
    };

    return () => {
      eventSource.close();
    };
  }, [active, sessionId, extensionSource]);

  const statusLabel = useMemo(() => {
    if (status === "connected") return "Connected";
    if (status === "connecting") return "Connecting";
    if (status === "ended") return "Recording ended";
    if (status === "error") return extensionSource ? "Unavailable" : "Connection lost";
    return "Idle";
  }, [status, extensionSource]);

  return (
    <div className="doppel-outer-dark">
      <div className="doppel-inner-dark p-6 space-y-4 min-h-[320px]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.16em] text-white/35 mb-2">
              <Waves className="w-3.5 h-3.5" />
              Live Transcription
            </div>
            <h2 className="text-lg font-medium text-white">Caption stream</h2>
            <p className="text-sm text-zinc-400 mt-1">
              {extensionSource
                ? "Captions from the Gauge extension in this browser."
                : "Streaming text from the live transcription session in real time."}
            </p>
          </div>

          <div
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] ${
              status === "connected"
                ? "bg-emerald-500/10 text-emerald-400"
                : status === "error"
                  ? "bg-red-500/10 text-red-400"
                  : "bg-white/5 text-white/50"
            }`}
          >
            {status === "connecting" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Radio className="w-3.5 h-3.5" />
            )}
            {statusLabel}
          </div>
        </div>

        <div className="rounded-2xl border border-white/5 bg-black/20 p-4">
          <div className="text-[11px] uppercase tracking-[0.16em] text-white/30 mb-2">
            Session
          </div>
          <div className="font-mono text-xs text-white/65 break-all">{sessionId}</div>
        </div>

        {!active ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] p-6 text-sm text-zinc-500">
            Start a live session to stream captions here.
          </div>
        ) : entries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] p-6 text-sm text-zinc-500">
            {status === "ended"
              ? "This extension recording has ended."
              : extensionSource && status === "error"
                ? "Open the live transcript from Gauge while recording in this browser and signed in to the same account."
                : "Waiting for transcript segments from the active session."}
          </div>
        ) : (
          <div className="space-y-3 max-h-[360px] overflow-y-auto pr-1">
            {entries.map((entry, index) => (
              <div key={`${entry.timestamp}-${index}`} className="rounded-2xl bg-white/[0.03] p-4 border border-white/5">
                <div className="flex items-center justify-between gap-4 mb-2">
                  <span
                    className={`text-[11px] uppercase tracking-[0.16em] ${
                      entry.isFinal ? "text-emerald-400" : "text-yellow-400"
                    }`}
                  >
                    {entry.isFinal ? "Final" : "Interim"}
                  </span>
                  <span className="text-[11px] text-white/30">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                <p className="text-sm text-white/80 leading-relaxed">{entry.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
