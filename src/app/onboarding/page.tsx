"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowRight, Upload, Check, Mic, Zap, FileAudio, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { TranscriptionProgress, type ProcessingStage } from "@/components/transcription-progress";
import { compressAudio } from "@/lib/audio-compress";
import { trackEvent } from "@/lib/analytics";

const ToasterHost = dynamic(() => import("@/components/toaster-host"), { ssr: false });

type Step = 0 | 1 | 2;

const STORAGE_KEY = "callnote_onboarding_step";
const CALL_ID_KEY = "callnote_onboarding_call_id";
const CALL_SUMMARY_KEY = "callnote_onboarding_call_summary";

export default function OnboardingPage() {
  const [step, setStep] = useState<Step>(0);
  const [hydrated, setHydrated] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [createdCallId, setCreatedCallId] = useState<string | null>(null);
  const [callSummary, setCallSummary] = useState<string | null>(null);
  const [processingStage, setProcessingStage] = useState<ProcessingStage>("idle");
  const [processingFileSizeMB, setProcessingFileSizeMB] = useState(5);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    setHydrated(true);
    const saved = Number(localStorage.getItem(STORAGE_KEY) || "0");
    if (saved === 1 || saved === 2) setStep(saved as Step);
    const savedCallId = localStorage.getItem(CALL_ID_KEY);
    if (savedCallId) setCreatedCallId(savedCallId);
    const savedSummary = localStorage.getItem(CALL_SUMMARY_KEY);
    if (savedSummary) setCallSummary(savedSummary);
  }, []);

  const advance = (targetStep?: Step) => {
    const next = targetStep ?? ((Math.min(step + 1, 2)) as Step);
    setStep(next);
    localStorage.setItem(STORAGE_KEY, String(next));
  };

  const markOnboarded = () =>
    fetch("/api/user", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hasOnboarded: true }),
      keepalive: true,
    }).catch(() => {});

  const finish = () => {
    localStorage.setItem(STORAGE_KEY, "2");
    markOnboarded();
    window.location.href = "/app";
  };

  const skip = () => {
    localStorage.setItem(STORAGE_KEY, "2");
    markOnboarded();
    window.location.href = "/app";
  };

  const viewCallNotes = () => {
    localStorage.setItem(STORAGE_KEY, "2");
    markOnboarded();
    if (createdCallId) {
      window.location.href = `/app/calls/${createdCallId}`;
    } else {
      window.location.href = "/app";
    }
  };

  const recordInBrowser = async () => {
    localStorage.setItem(STORAGE_KEY, "2");
    await markOnboarded();
    window.location.href = "/app/record";
  };

  const handleFileSelect = (file: File) => {
    setSelectedFile(file);
    setFileName(file.name);
    setProcessingError(null);
    trackEvent("onboarding_file_selected", {
      source: "onboarding_step1",
      file_size_bytes: file.size,
      mime_type: file.type || "unknown",
    });
    if (processingStage === "error") {
      setProcessingStage("idle");
    }
  };

  const handleUploadAndProcess = async () => {
    if (!selectedFile) return;

    const fileSizeMB = selectedFile.size / (1024 * 1024);
    if (fileSizeMB > 500) {
      toast.error(`File too large (${fileSizeMB.toFixed(1)}MB). Maximum is 500MB.`);
      return;
    }

    setProcessingFileSizeMB(fileSizeMB);
    trackEvent("upload_started", {
      source: "onboarding_step1",
      file_size_bytes: selectedFile.size,
    });
    setProcessingStage("uploading");
    setProcessingError(null);

    try {
      const BLOB_LIMIT_MB = 4;
      const initialUploadFile: Blob | File =
        fileSizeMB > 50 ? await compressAudio(selectedFile) : selectedFile;
      const multipartName =
        fileSizeMB > 50 ? (initialUploadFile as File).name : selectedFile.name;

      if (fileSizeMB <= BLOB_LIMIT_MB) {
        setProcessingStage("transcribing");
        const fd = new FormData();
        fd.append("file", initialUploadFile, multipartName);
        fd.append("template", "b2b-sales");

        const res = await fetch("/api/analyze", { method: "POST", body: fd });
        setProcessingStage("analyzing");
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Server error: ${res.status}`);

        const callId = data?.call?.id || data?.id;
        if (callId) {
          setCreatedCallId(callId);
          localStorage.setItem(CALL_ID_KEY, callId);
        }
        if (data?.summary) {
          const summaryStr =
            typeof data.summary === "string"
              ? data.summary
              : data.summary.executiveSummary || "";
          setCallSummary(summaryStr);
          if (summaryStr) localStorage.setItem(CALL_SUMMARY_KEY, summaryStr);
        }

        setProcessingStage("done");
        void markOnboarded();
        toast.success("Call analyzed successfully");
        setTimeout(() => {
          advance(2);
        }, 1000);
        return;
      }

      // Slow path: Presigned upload for files > 4MB
      let uploadFile: Blob | File = initialUploadFile;
      let uploadName = multipartName;

      const { presignedUrl, blobUrl, contentType: uploadContentType } = await fetch(
        "/api/upload-url",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: uploadName,
            contentType: uploadFile.type || selectedFile.type || "audio/mpeg",
            fileSize: uploadFile.size,
          }),
        }
      ).then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error || `Server error: ${r.status}`);
        return d;
      });

      if (!presignedUrl || !blobUrl) {
        throw new Error("Upload URL was not returned by server");
      }

      const putRes = await fetch(presignedUrl, {
        method: "PUT",
        body: uploadFile,
        headers: { "Content-Type": uploadContentType || uploadFile.type || "application/octet-stream" },
      });
      if (!putRes.ok) {
        throw new Error(`Audio upload failed (${putRes.status})`);
      }
      let finalBlobUrl = blobUrl;
      const putBody = await putRes.json().catch(() => null);
      if (putBody?.url) finalBlobUrl = putBody.url;

      setProcessingStage("transcribing");

      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          blobUrl: finalBlobUrl,
          template: "b2b-sales",
        }),
      });

      setProcessingStage("analyzing");

      const respContentType = res.headers.get("content-type");
      if (!respContentType || !respContentType.includes("application/json")) {
        throw new Error(`Server error: ${res.status} ${res.statusText}`);
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to process recording");

      const callId = data?.call?.id || data?.id;
      if (callId) {
        setCreatedCallId(callId);
        localStorage.setItem(CALL_ID_KEY, callId);
      }
      if (data?.summary) {
        const summaryStr =
          typeof data.summary === "string"
            ? data.summary
            : data.summary.executiveSummary || "";
        setCallSummary(summaryStr);
        if (summaryStr) localStorage.setItem(CALL_SUMMARY_KEY, summaryStr);
      }

      setProcessingStage("done");
      void markOnboarded();
      toast.success("Call analyzed successfully");
      setTimeout(() => {
        advance(2);
      }, 1000);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to process recording";
      setProcessingError(message);
      setProcessingStage("error");
      toast.error(message);
    }
  };

  const isProcessing =
    processingStage === "uploading" ||
    processingStage === "transcribing" ||
    processingStage === "analyzing";

  if (!hydrated) {
    // Skeleton layout matching the final page in obsidian dark theme to prevent CLS and white flashes.
    return (
      <main id="main" className="min-h-screen bg-linear-black text-white">
        <header className="border-b border-linear-secondary px-6 py-4 flex items-center justify-between">
          <span className="text-[13px] font-semibold tracking-tight text-white">Gauge</span>
          <span className="text-[12px] text-zinc-600">Skip onboarding</span>
        </header>
        <div className="max-w-xl mx-auto px-6 py-12" aria-hidden="true">
          <div className="flex items-center gap-2 mb-10">
            <div className="h-1 flex-1 rounded-full bg-zinc-800" />
            <div className="h-1 flex-1 rounded-full bg-zinc-800" />
            <div className="h-1 flex-1 rounded-full bg-zinc-800" />
          </div>
          <div className="h-5 w-24 rounded bg-zinc-800 animate-pulse mb-4" />
          <div className="h-10 w-3/4 rounded bg-zinc-800 animate-pulse mb-3" />
          <div className="h-4 w-full rounded bg-zinc-800/60 animate-pulse mb-2" />
          <div className="h-4 w-2/3 rounded bg-zinc-800/60 animate-pulse mb-8" />
          <div className="h-12 w-40 rounded-full bg-zinc-800 animate-pulse" />
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="min-h-screen bg-linear-black text-white selection:bg-[#F26522]/30 selection:text-white">
      <header className="border-b border-linear-secondary px-6 py-4 flex items-center justify-between bg-linear-black/80 backdrop-blur-md sticky top-0 z-10">
        <Link href="/" className="text-[13px] font-semibold tracking-tight text-white hover:text-white/80 transition-colors">
          Gauge
        </Link>
        <button onClick={skip} className="text-[12px] text-zinc-400 hover:text-white transition-colors">
          Skip onboarding
        </button>
      </header>

      <div className="max-w-xl mx-auto px-6 py-12">
        {/* Stepper */}
        <div className="flex items-center gap-2 mb-10" aria-label="Onboarding progress">
          {[0, 1, 2].map((s) => (
            <div
              key={s}
              className={`h-1 flex-1 rounded-full transition-all duration-300 ${
                s <= step ? "bg-[#F26522]" : "bg-zinc-800"
              }`}
            />
          ))}
        </div>

        {step === 0 && (
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#F26522]/10 text-[#F26522] border border-[#F26522]/20 text-[12px] font-medium mb-4">
              <Zap className="h-3.5 w-3.5" />
              Welcome
            </div>
            <h1 className="text-[clamp(1.75rem,4vw,2.5rem)] font-medium tracking-tight text-white mb-3">
              Get to your first call summary in 2 minutes.
            </h1>
            <p className="text-zinc-400 text-[15px] leading-relaxed mb-8">
              Three quick steps. We&apos;ll upload a sample call, run it through Whisper + GPT-4o, and show you
              what your AI-generated summary looks like. Skip anytime.
            </p>
            <button
              onClick={() => advance()}
              className="inline-flex items-center gap-2 px-5 py-3 bg-[#F26522] text-white text-[14px] font-medium rounded-full hover:bg-[#d8581e] transition-colors shadow-sm shadow-[#F26522]/20 active:scale-[0.98]"
            >
              Get started <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {step === 1 && (
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#F26522]/10 text-[#F26522] border border-[#F26522]/20 text-[12px] font-medium mb-4">
              <Upload className="h-3.5 w-3.5" />
              Step 1 of 2
            </div>
            <h1 className="text-[clamp(1.75rem,4vw,2.5rem)] font-medium tracking-tight text-white mb-3">
              Drop a sample call recording.
            </h1>
            <p className="text-zinc-400 text-[15px] leading-relaxed mb-8">
              MP3, M4A, or WAV. We transcribe with Whisper, then extract action items, decisions, and
              competitor mentions. Your file is yours — we never train a third-party model on it.
            </p>

            {processingStage !== "idle" && (
              <div className="mb-6">
                <TranscriptionProgress
                  stage={processingStage}
                  fileSizeMB={processingFileSizeMB}
                  errorMessage={processingError || undefined}
                  onDismiss={() => {
                    setProcessingStage("idle");
                    setProcessingError(null);
                  }}
                  onViewCall={createdCallId ? () => viewCallNotes() : undefined}
                />
              </div>
            )}

            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) handleFileSelect(f);
              }}
              className={`block border-2 border-dashed transition-all rounded-2xl p-8 sm:p-12 text-center cursor-pointer ${
                isDragging
                  ? "border-[#F26522] bg-[#F26522]/5"
                  : selectedFile
                    ? "border-zinc-700 bg-linear-surface/80"
                    : "border-zinc-800 hover:border-zinc-700 bg-linear-surface/40 hover:bg-linear-surface/60"
              }`}
            >
              <input
                type="file"
                accept="audio/*"
                className="sr-only"
                disabled={isProcessing}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileSelect(f);
                }}
              />
              {selectedFile ? (
                <>
                  <FileAudio className="h-8 w-8 text-[#F26522] mx-auto mb-3" />
                  <div className="text-[14px] text-white font-medium mb-1 truncate max-w-sm mx-auto">
                    {selectedFile.name}
                  </div>
                  <div className="text-[12px] text-zinc-400 mb-2">
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB • Ready to transcribe
                  </div>
                  <span className="text-[11px] text-zinc-500 underline">
                    Click or drop another file to change
                  </span>
                </>
              ) : (
                <>
                  <Upload className="h-8 w-8 text-zinc-500 mx-auto mb-3" />
                  <div className="text-[14px] text-zinc-300 font-medium mb-1">
                    Click to choose audio file or drag and drop
                  </div>
                  <div className="text-[12px] text-zinc-500">
                    MP3, WAV, or M4A up to 500MB
                  </div>
                </>
              )}
            </label>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                onClick={handleUploadAndProcess}
                disabled={!selectedFile || isProcessing}
                className="inline-flex items-center gap-2 px-5 py-3 bg-[#F26522] text-white text-[14px] font-medium rounded-full hover:bg-[#d8581e] transition-colors disabled:opacity-40 disabled:cursor-not-allowed shadow-sm shadow-[#F26522]/20 active:scale-[0.98]"
              >
                {isProcessing ? "Processing..." : "Upload & Transcribe"}
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void recordInBrowser()}
                disabled={isProcessing}
                className="inline-flex items-center gap-2 px-5 py-3 border border-linear-secondary bg-white/[0.02] text-zinc-300 hover:text-white hover:border-zinc-700 text-[14px] font-medium rounded-full transition-colors active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Mic className="h-4 w-4" /> Record in browser
              </button>
              <button
                onClick={() => advance(2)}
                disabled={isProcessing}
                className="text-[13px] text-zinc-500 hover:text-zinc-300 transition-colors ml-auto py-2"
              >
                Skip file upload
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[12px] font-medium mb-4">
              <Check className="h-3.5 w-3.5" />
              Ready
            </div>
            <h1 className="text-[clamp(1.75rem,4vw,2.5rem)] font-medium tracking-tight text-white mb-3">
              You&apos;re set. Welcome to Gauge.
            </h1>
            <p className="text-zinc-400 text-[15px] leading-relaxed mb-6">
              Your dashboard is ready. Upload a real call or pipe captions from Google Meet with our
              Chrome extension. Every call gets a Slack ping the second a competitor name shows up.
            </p>

            {createdCallId && (
              <div className="mb-8 rounded-2xl bg-linear-surface border border-linear-secondary p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#F26522]" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#F26522]">
                      First Call Processed
                    </span>
                  </div>
                  <span className="text-xs text-zinc-500 font-mono">
                    ID: {createdCallId.slice(0, 8)}...
                  </span>
                </div>

                <div>
                  <h3 className="text-sm font-medium text-white mb-1 truncate">
                    {fileName || "Sample Sales Call"}
                  </h3>
                  <p className="text-xs text-zinc-400 line-clamp-3 leading-relaxed">
                    {callSummary ||
                      "Call successfully transcribed and analyzed with Whisper + GPT-4o. Action items, competitor signals, and executive summary are ready."}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-linear-secondary/60 text-[11px] text-zinc-400">
                  <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    ✓ Summary ready
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white/5 text-zinc-300 border border-white/10">
                    Whisper + GPT-4o
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white/5 text-zinc-300 border border-white/10">
                    Action items detected
                  </span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              {createdCallId ? (
                <>
                  <button
                    onClick={viewCallNotes}
                    className="inline-flex items-center gap-2 px-5 py-3 bg-[#F26522] text-white text-[14px] font-medium rounded-full hover:bg-[#d8581e] transition-colors shadow-sm shadow-[#F26522]/20 active:scale-[0.98]"
                  >
                    View Call Notes <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    onClick={finish}
                    className="inline-flex items-center gap-2 px-5 py-3 border border-linear-secondary bg-white/[0.02] text-zinc-300 hover:text-white hover:border-zinc-700 text-[14px] font-medium rounded-full transition-colors active:scale-[0.98]"
                  >
                    Go to Dashboard
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={finish}
                    className="inline-flex items-center gap-2 px-5 py-3 bg-[#F26522] text-white text-[14px] font-medium rounded-full hover:bg-[#d8581e] transition-colors shadow-sm shadow-[#F26522]/20 active:scale-[0.98]"
                  >
                    Go to dashboard <ArrowRight className="h-4 w-4" />
                  </button>
                  <Link
                    href="/demo"
                    className="inline-flex items-center gap-2 px-5 py-3 border border-linear-secondary bg-white/[0.02] text-zinc-300 hover:text-white hover:border-zinc-700 text-[14px] font-medium rounded-full transition-colors"
                  >
                    See a live demo first
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <ToasterHost />
    </main>
  );
}
