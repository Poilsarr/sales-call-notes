"use client";

import { useState, useEffect, useCallback, type ReactNode } from "react";
import { X, AlertTriangle } from "lucide-react";

const DISMISSED_KEY = "usage-upgrade-banner-dismissed";

interface UsageLimitBannerProps {
  plan: string | null | undefined;
  usage: number;
  limit: number | "unlimited";
  minuteUsage: number;
  minuteLimit: number | "unlimited";
}

export default function UsageLimitBanner({
  plan,
  usage,
  limit,
  minuteUsage,
  minuteLimit,
}: UsageLimitBannerProps) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        setDismissed(localStorage.getItem(DISMISSED_KEY) === "true");
      } catch {
        setDismissed(false);
      }
    }
  }, []);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISSED_KEY, "true");
    } catch {
      // ignore storage errors in restricted contexts
    }
  }, []);

  if (dismissed || !plan || plan.toLowerCase() !== "free") return null;

  const callLimit = typeof limit === "number" ? limit : Infinity;
  const minLimit = typeof minuteLimit === "number" ? minuteLimit : Infinity;

  const callPct = callLimit > 0 ? usage / callLimit : 0;
  const minutePct = minLimit > 0 ? minuteUsage / minLimit : 0;

  const threshold = 0.8;
  const callTriggered = callPct >= threshold;
  const minuteTriggered = minutePct >= threshold;

  if (!callTriggered && !minuteTriggered) return null;

  const highestPct = Math.max(callPct, minutePct);
  const isNearLimit = highestPct >= 0.95;
  const callPctDisplay = Math.round(callPct * 100);
  const minutePctDisplay = Math.round(minutePct * 100);

  let message: ReactNode;
  let ctaLabel: string;

  if (callTriggered && minuteTriggered) {
    message = (
      <>
        You&apos;ve used <strong>{minutePctDisplay}%</strong> of your monthly minutes ({minuteUsage}/{minuteLimit} min) and kept <strong>{usage} of {limit}</strong> calls (older calls are archived).
      </>
    );
    ctaLabel = "Upgrade plan";
  } else if (minuteTriggered) {
    message = (
      <>
        You&apos;ve used <strong>{minutePctDisplay}%</strong> of your monthly minutes ({minuteUsage}/{minuteLimit} min).
      </>
    );
    ctaLabel = "Upgrade for more minutes";
  } else {
    message = (
      <>
        You&apos;ve kept <strong>{usage} of {limit}</strong> calls (<strong>{callPctDisplay}%</strong> of your Free kept-call cap — older calls are archived, not deleted).
      </>
    );
    ctaLabel = "Upgrade for unlimited";
  }

  return (
    <div
      className={`px-4 py-2.5 flex items-center justify-between text-sm ${
        isNearLimit ? "bg-red-600 text-white" : "bg-amber-400 text-black"
      }`}
    >
      <span className="flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>
          {message}
          <a
            href="/pricing"
            className="ml-2 underline font-semibold hover:opacity-80"
          >
            {ctaLabel}
          </a>
        </span>
      </span>
      <button
        onClick={handleDismiss}
        className="p-1 hover:opacity-70 shrink-0 ml-4"
        aria-label="Dismiss usage banner"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}
