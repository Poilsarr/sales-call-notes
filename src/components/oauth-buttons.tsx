"use client";

import { useState } from "react";
import { useSignIn } from "@clerk/nextjs";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { Loader2 } from "lucide-react";
import { getSafeRedirectTarget } from "@/lib/auth-redirect";

interface OAuthButtonsProps {
  redirectUrl?: string;
  compact?: boolean;
  onFallbackNavigate?: (provider: "oauth_google" | "oauth_github", target: string) => void;
}

export function GoogleIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function GitHubIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2Z"
      />
    </svg>
  );
}

export function OAuthButtons({
  redirectUrl = "/",
  compact = false,
  onFallbackNavigate,
}: OAuthButtonsProps) {
  const { signIn, isLoaded } = useSignIn();
  const [pendingStrategy, setPendingStrategy] = useState<"oauth_google" | "oauth_github" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const safeTarget = getSafeRedirectTarget(redirectUrl, "/");

  const startOAuth = async (strategy: "oauth_google" | "oauth_github") => {
    setError(null);
    if (!isLoaded || !signIn) {
      if (onFallbackNavigate) {
        onFallbackNavigate(strategy, safeTarget);
        return;
      }
      window.location.assign(`/sign-in?redirect_url=${encodeURIComponent(safeTarget)}`);
      return;
    }

    setPendingStrategy(strategy);
    try {
      await signIn.authenticateWithRedirect({
        strategy,
        redirectUrl: `/sso-callback?redirect_url=${encodeURIComponent(safeTarget)}`,
        redirectUrlComplete: safeTarget,
      });
    } catch (err) {
      setPendingStrategy(null);
      if (isClerkAPIResponseError(err)) {
        setError(err.errors[0]?.longMessage || err.errors[0]?.message || "Could not start sign-in.");
      } else {
        setError("Could not start sign-in. Please try again.");
      }
    }
  };

  const baseClass = compact
    ? "inline-flex items-center justify-center gap-2 rounded-full border border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 text-gray-900 text-[12.5px] font-medium px-4 py-2 min-h-[44px] transition-all shadow-xs disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2"
    : "w-full inline-flex items-center justify-center gap-2.5 rounded-full border border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 text-gray-900 text-[13px] font-medium px-4 py-2.5 min-h-[44px] transition-all shadow-xs disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2";

  return (
    <div className={compact ? "flex flex-wrap items-center gap-2" : "flex flex-col gap-2.5 w-full"}>
      <button
        type="button"
        disabled={pendingStrategy !== null}
        onClick={() => void startOAuth("oauth_google")}
        data-testid="oauth-google-btn"
        className={baseClass}
      >
        {pendingStrategy === "oauth_google" ? (
          <Loader2 size={15} className="animate-spin text-gray-600" aria-hidden="true" />
        ) : (
          <GoogleIcon className="w-4 h-4 shrink-0" />
        )}
        <span>{compact ? "Gmail / Google" : "Continue with Google (Gmail)"}</span>
      </button>

      <button
        type="button"
        disabled={pendingStrategy !== null}
        onClick={() => void startOAuth("oauth_github")}
        data-testid="oauth-github-btn"
        className={baseClass}
      >
        {pendingStrategy === "oauth_github" ? (
          <Loader2 size={15} className="animate-spin text-gray-600" aria-hidden="true" />
        ) : (
          <GitHubIcon className="w-4 h-4 shrink-0 text-gray-900" />
        )}
        <span>{compact ? "GitHub" : "Continue with GitHub"}</span>
      </button>

      {error && (
        <p role="alert" className="text-[12px] text-red-700 mt-1">
          {error}
        </p>
      )}
    </div>
  );
}
