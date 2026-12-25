"use client";

import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import Link from "next/link";
import { CheckCircle, ArrowRight, Loader2, AlertTriangle, RefreshCw } from "lucide-react";

const MAX_RETRIES = 8;
const BASE_DELAY_MS = 1500;

async function syncSubscription(): Promise<{
  synced: boolean;
  unauthorized?: boolean;
  plan?: string;
  message?: string;
  error?: string;
}> {
  const r = await fetch("/api/billing/sync", {
    method: "POST",
  });
  if (r.status === 401) {
    return { synced: false, unauthorized: true };
  }
  const data = await r.json().catch(() => ({}));
  return { synced: Boolean(data?.synced), ...data };
}

export default function WelcomePage() {
  const { user, isLoaded } = useUser();
  const [status, setStatus] = useState<"syncing" | "success" | "error">("syncing");
  const [plan, setPlan] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [manualSyncing, setManualSyncing] = useState(false);
  const cancelled = useRef(false);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Signed-out visitors must not sit on the infinite "syncing" spinner:
  // middleware redirects /welcome to sign-in, and this is the client-side
  // backstop if the page somehow renders without a session.
  useEffect(() => {
    if (isLoaded && !user) {
      window.location.href = `/sign-in?redirect_url=${encodeURIComponent("/welcome")}`;
    }
  }, [isLoaded, user]);

  const scheduleRedirect = () => {
    if (redirectTimerRef.current) {
      clearTimeout(redirectTimerRef.current);
    }
    redirectTimerRef.current = setTimeout(() => {
      if (!cancelled.current) {
        window.location.href = "/app/intelligence";
      }
    }, 3000);
  };

  useEffect(() => {
    if (!isLoaded || !user) return;

    cancelled.current = false;
    let attempt = 0;

    const trySync = async (): Promise<void> => {
      while (attempt < MAX_RETRIES && !cancelled.current) {
        attempt++;

        try {
          const data = await syncSubscription();
          if (cancelled.current) return;

          if (data.unauthorized) {
            window.location.href = `/sign-in?redirect_url=${encodeURIComponent("/welcome")}`;
            return;
          }

          if (data.synced) {
            setPlan(data.plan!);
            setStatus("success");
            scheduleRedirect();
            return;
          }

          if (attempt < MAX_RETRIES) {
            await new Promise((r) => setTimeout(r, BASE_DELAY_MS * Math.pow(1.5, attempt - 1)));
          }
        } catch {
          if (attempt < MAX_RETRIES && !cancelled.current) {
            await new Promise((r) => setTimeout(r, BASE_DELAY_MS * Math.pow(1.5, attempt - 1)));
          }
        }
      }

      if (!cancelled.current) {
        setStatus("error");
        setErrorMsg(
          "Your subscription has not been confirmed yet. Try checking again in a moment."
        );
      }
    };

    trySync();

    return () => {
      cancelled.current = true;
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = null;
      }
    };
  }, [user, isLoaded]);

  const handleManualSync = async () => {
    setManualSyncing(true);
    try {
      const data = await syncSubscription();
      if (data.unauthorized) {
        window.location.href = `/sign-in?redirect_url=${encodeURIComponent("/welcome")}`;
        return;
      }
      if (data.synced) {
        setPlan(data.plan!);
        setStatus("success");
        scheduleRedirect();
      } else {
        setErrorMsg(data.message || "No active subscription found yet.");
      }
    } catch {
      setErrorMsg("Network error. Try again in a moment.");
    } finally {
      setManualSyncing(false);
    }
  };

  return (
    <main id="main" className="min-h-screen bg-white text-gray-900 flex flex-col">
      <div className="flex-1 flex items-center justify-center px-5 py-20">
        <div className="max-w-md w-full text-center">
          {status === "syncing" && (
            <>
              <div className="w-16 h-16 rounded-full bg-[#F26522]/10 flex items-center justify-center mx-auto mb-6">
                <Loader2 size={32} className="text-[#F26522] animate-spin" />
              </div>
              <h1 className="text-[clamp(1.75rem,4vw,2.5rem)] font-medium leading-[1.1] tracking-[-0.02em] mb-3">
                Verifying your subscription...
              </h1>
              <p className="text-gray-500 text-[14px]">
                Just a moment while we activate your plan.
              </p>
            </>
          )}

          {status === "success" && (
            <>
              <div className="w-16 h-16 rounded-full bg-green-500/10 flex items-center justify-center mx-auto mb-6">
                <CheckCircle size={32} className="text-green-500" />
              </div>
              <h1 className="text-[clamp(1.75rem,4vw,2.5rem)] font-medium leading-[1.1] tracking-[-0.02em] mb-3">
                Payment successful!
              </h1>
              <p className="text-gray-500 text-[14px] mb-2">
                Thank you for subscribing to <strong className="text-gray-900">{plan === "pro" ? "Pro" : "Business"}</strong>!
              </p>
              <p className="text-gray-400 text-[13px] mb-8">
                Redirecting you to Competitive Intelligence in 3 seconds...
              </p>
              <div className="flex items-center justify-center gap-3 flex-wrap">
                <Link
                  href="/app/intelligence"
                  className="group inline-flex items-center gap-2 bg-[#F26522] hover:bg-[#e05a1a] text-white text-[13px] rounded-full pl-5 pr-2 py-2 transition-colors duration-300"
                >
                  <span className="flex flex-col overflow-hidden h-[20px]">
                    <span className="transition-transform duration-500 ease-[cubic-bezier(0.25,0.1,0.25,1)] group-hover:-translate-y-1/2 leading-[20px]">
                      Go to Intelligence
                    </span>
                    <span className="leading-[20px]">Go to Intelligence</span>
                  </span>
                  <span className="w-7 h-7 bg-white rounded-full flex items-center justify-center transition-transform duration-300 ease-[cubic-bezier(0.25,0.1,0.25,1)] group-hover:translate-x-0.5">
                    <ArrowRight size={14} className="text-[#F26522]" />
                  </span>
                </Link>
                <Link
                  href="/billing"
                  className="px-5 py-2.5 rounded-full text-[13px] font-medium border border-gray-300 hover:border-gray-900 hover:bg-gray-50 transition"
                >
                  Manage billing
                </Link>
              </div>
            </>
          )}

          {status === "error" && (
            <>
              <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-6">
                <AlertTriangle size={32} className="text-red-500" />
              </div>
              <h1 className="text-[clamp(1.75rem,4vw,2.5rem)] font-medium leading-[1.1] tracking-[-0.02em] mb-3">
                Subscription confirmation pending
              </h1>
              <p className="text-gray-600 text-[14px] mb-2">
                Gauge is waiting for Paddle to confirm your subscription.
              </p>
              <p className="text-gray-600 text-[13px] mb-1 font-mono text-xs">
                {errorMsg}
              </p>
              <p className="text-gray-500 text-[13px] mb-8">
                Click <strong>Retry sync</strong> to check again, or view your current plan in Billing.
              </p>
              <div className="flex items-center justify-center gap-3 flex-wrap">
                <button
                  onClick={handleManualSync}
                  disabled={manualSyncing}
                  className="inline-flex items-center gap-2 bg-[#F26522] hover:bg-[#e05a1a] text-white text-[13px] rounded-full px-6 py-2.5 transition-colors duration-300 disabled:opacity-50"
                >
                  {manualSyncing ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <RefreshCw size={14} />
                  )}
                  {manualSyncing ? "Checking..." : "Retry sync"}
                </button>
                <Link
                  href="/app"
                  className="px-5 py-2.5 rounded-full text-[13px] font-medium border border-gray-300 hover:border-gray-900 hover:bg-gray-50 transition"
                >
                  Go to app anyway
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
