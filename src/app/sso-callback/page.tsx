"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AuthenticateWithRedirectCallback } from "@clerk/nextjs";
import { Loader2 } from "lucide-react";
import { getSafeRedirectTarget } from "@/lib/auth-redirect";

function SsoCallbackInner() {
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect_url") || searchParams.get("redirect");
  const hasExplicitRedirect = Boolean(rawRedirect);
  const target = getSafeRedirectTarget(rawRedirect, "/app");
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), 12_000);
    return () => clearTimeout(timer);
  }, []);

  const continueUrl = `/sign-up/continue?redirect_url=${encodeURIComponent(target)}`;

  return (
    <main
      id="main"
      className="min-h-screen bg-[#EFEFEF] flex items-center justify-center px-4 py-20"
    >
      <div className="w-full max-w-[400px] bg-white rounded-2xl border border-gray-200 p-8 text-center">
        <div className="w-10 h-10 bg-gray-900 rounded-full flex items-center justify-center mx-auto mb-4">
          <span className="text-white text-[11px] font-bold tracking-tight">G</span>
        </div>
        <Loader2 size={24} className="text-[#F26522] animate-spin mx-auto mb-3" aria-hidden="true" />
        <h1 className="text-[18px] font-semibold tracking-tight text-gray-900">
          Completing sign-in…
        </h1>
        <p className="text-[13px] text-gray-600 mt-1">
          Verifying your account and syncing your workspace.
        </p>

        {hasExplicitRedirect ? (
          <AuthenticateWithRedirectCallback
            signInFallbackRedirectUrl={target}
            signUpFallbackRedirectUrl={target}
            signInForceRedirectUrl={target}
            signUpForceRedirectUrl={target}
            continueSignUpUrl={continueUrl}
          />
        ) : (
          <AuthenticateWithRedirectCallback
            signInFallbackRedirectUrl="/app"
            signUpFallbackRedirectUrl="/app"
            continueSignUpUrl={continueUrl}
          />
        )}

        {timedOut && (
          <div className="mt-6 pt-4 border-t border-gray-100">
            <p className="text-[12px] text-gray-600 mb-3">
              Taking longer than expected?
            </p>
            <a
              href={`/sign-in?redirect_url=${encodeURIComponent(target)}`}
              className="inline-flex items-center justify-center px-4 py-2 rounded-full bg-[#F26522] text-white text-[12.5px] font-medium hover:bg-[#e05a1a] transition-colors"
            >
              Return to sign-in
            </a>
          </div>
        )}
      </div>
    </main>
  );
}

export default function SsoCallbackPage() {
  return (
    <Suspense
      fallback={
        <main id="main" className="min-h-screen bg-[#EFEFEF] flex items-center justify-center px-4 py-20">
          <div className="w-full max-w-[400px] bg-white rounded-2xl border border-gray-200 p-8 text-center">
            <Loader2 size={24} className="text-[#F26522] animate-spin mx-auto" aria-hidden="true" />
          </div>
        </main>
      }
    >
      <SsoCallbackInner />
    </Suspense>
  );
}
