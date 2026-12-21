"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SignIn, SignOutButton, useAuth } from "@clerk/nextjs";

const CLERK_LOAD_TIMEOUT_MS = 10_000;

function PulseSkeleton() {
  return (
    <div
      className="bg-white rounded-2xl border border-gray-200 p-6 space-y-4 animate-pulse"
      aria-hidden="true"
      aria-label="Loading sign in form"
    >
      <div className="h-10 bg-gray-100 rounded-full" />
      <div className="flex items-center gap-2">
        <div className="h-px flex-1 bg-gray-100" />
        <div className="h-3 w-16 bg-gray-100 rounded" />
        <div className="h-px flex-1 bg-gray-100" />
      </div>
      <div className="h-4 w-20 bg-gray-100 rounded" />
      <div className="h-10 bg-gray-100 rounded-xl" />
      <div className="h-4 w-16 bg-gray-100 rounded" />
      <div className="h-10 bg-gray-100 rounded-xl" />
      <div className="h-10 bg-[#F26522]/30 rounded-full" />
      <div className="text-center">
        <div className="h-4 w-40 bg-gray-100 rounded inline-block" />
      </div>
    </div>
  );
}

function getSafeRedirectTarget(raw: string | null): string {
  if (!raw) return "/app";
  if (!raw.startsWith("/")) return "/app";
  if (raw.startsWith("//")) return "/app";
  if (raw.includes("://")) return "/app";
  return raw;
}

function AlreadySignedInCard({ target = "/app" }: { target?: string }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-6 text-center">
      <div className="w-10 h-10 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
        <span className="text-amber-700 text-[16px]" aria-hidden="true">
          •
        </span>
      </div>
      <h2 className="text-[15px] font-semibold tracking-tight text-gray-900">You are already signed in</h2>
      <p className="text-[13px] text-gray-500 mt-1">
        To sign in with a different account, sign out first.
      </p>
      <div className="mt-6 flex flex-col gap-3">
        <SignOutButton>
          <button
            type="button"
            className="w-full bg-[#F26522] hover:bg-[#e05a1a] text-white rounded-full text-[13px] font-medium h-10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522] focus-visible:ring-offset-2"
          >
            Switch account — Sign out
          </button>
        </SignOutButton>
        <a
          href={target}
          className="w-full inline-flex items-center justify-center bg-white border border-gray-200 hover:bg-gray-50 text-gray-900 text-[13px] font-medium rounded-full h-10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-2"
        >
          Go to app
        </a>
      </div>
    </div>
  );
}

function LoadTimeoutCard() {
  return (
    <div role="alert" className="bg-white rounded-2xl border border-gray-200 p-6 text-center">
      <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
        <span className="text-red-700 text-[16px] font-semibold" aria-hidden="true">
          !
        </span>
      </div>
      <h2 className="text-[15px] font-semibold tracking-tight text-gray-900">This is taking longer than usual</h2>
      <p className="text-[13px] text-gray-500 mt-1">
        We couldn&rsquo;t load the sign-in form. Check your connection and try again.
      </p>
      <div className="mt-6">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="w-full bg-[#F26522] hover:bg-[#e05a1a] text-white rounded-full text-[13px] font-medium h-10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522] focus-visible:ring-offset-2"
        >
          Try again
        </button>
      </div>
    </div>
  );
}

function SignInContent() {
  const { isSignedIn, isLoaded } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const target = getSafeRedirectTarget(searchParams.get("redirect_url"));

  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (isLoaded) return;
    const timer = setTimeout(() => setTimedOut(true), CLERK_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [isLoaded]);

  useEffect(() => {
    if (isLoaded && isSignedIn) router.replace(target);
  }, [isLoaded, isSignedIn, target, router]);

  if (!isLoaded) {
    return (
      <main id="main" className="min-h-screen bg-[#EFEFEF] flex items-center justify-center px-4 py-20">
        <div className="w-full max-w-[400px]">
          <div className="text-center mb-8">
            <div className="w-10 h-10 bg-gray-900 rounded-full flex items-center justify-center mx-auto mb-4">
              <span className="text-white text-[11px] font-bold tracking-tight">G</span>
            </div>
            <h1 className="text-[20px] font-semibold tracking-tight text-gray-900">Welcome back</h1>
            <p className="text-[13px] text-gray-500 mt-1">Sign in to Gauge</p>
          </div>
          {timedOut ? <LoadTimeoutCard /> : <PulseSkeleton />}
        </div>
      </main>
    );
  }

  if (isSignedIn) {
    return (
      <main id="main" className="min-h-screen bg-[#EFEFEF] flex items-center justify-center px-4 py-20">
        <div className="w-full max-w-[400px]">
          <div className="text-center mb-8">
            <div className="w-10 h-10 bg-gray-900 rounded-full flex items-center justify-center mx-auto mb-4">
              <span className="text-white text-[11px] font-bold tracking-tight">G</span>
            </div>
            <h1 className="text-[20px] font-semibold tracking-tight text-gray-900">Welcome back</h1>
            <p className="text-[13px] text-gray-500 mt-1">Sign in to Gauge</p>
          </div>
          <AlreadySignedInCard target={target} />
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="min-h-screen bg-[#EFEFEF] flex items-center justify-center px-4 py-20">
      <div className="w-full max-w-[400px]">
        <div className="text-center mb-8">
          <div className="w-10 h-10 bg-gray-900 rounded-full flex items-center justify-center mx-auto mb-4">
            <span className="text-white text-[11px] font-bold tracking-tight">G</span>
          </div>
          <h1 className="text-[20px] font-semibold tracking-tight text-gray-900">Welcome back</h1>
          <p className="text-[13px] text-gray-500 mt-1">Sign in to Gauge</p>
        </div>
        <SignIn
          routing="path"
          path="/sign-in"
          fallbackRedirectUrl={target}
          signUpUrl="/sign-up"
          appearance={{
            elements: {
              rootBox: "w-full",
              card: "shadow-none bg-white rounded-2xl border border-gray-200 p-6",
              headerTitle: "hidden",
              headerSubtitle: "hidden",
              socialButtonsBlockButton:
                "bg-white border border-gray-200 hover:bg-gray-50 text-gray-900 text-[13px] font-medium rounded-full h-10",
              socialButtonsBlockButtonText: "text-gray-900",
              dividerLine: "bg-gray-200",
              dividerText: "text-gray-400 text-[11px]",
              formFieldLabel: "text-gray-700 text-[12px] font-medium",
              formFieldInput:
                "bg-white border border-gray-200 rounded-xl text-[13px] text-gray-900 h-10 px-4 focus:border-[#F26522] focus:ring-1 focus:ring-[#F26522]",
              formButtonPrimary:
                "bg-[#F26522] hover:bg-[#e05a1a] text-white rounded-full text-[13px] font-medium h-10",
              footerActionLink: "text-[#F26522] hover:text-[#e05a1a] text-[12px]",
              footerActionText: "text-gray-500 text-[12px]",
              identityPreviewText: "text-gray-600 text-[12px]",
              identityPreviewEditButton: "text-[#F26522] text-[12px]",
            },
          }}
        />
      </div>
    </main>
  );
}

export default function SignInPage() {
  return (
    <Suspense fallback={
      <main id="main" className="min-h-screen bg-[#EFEFEF] flex items-center justify-center px-4 py-20">
        <div className="w-full max-w-[400px]">
          <PulseSkeleton />
        </div>
      </main>
    }>
      <SignInContent />
    </Suspense>
  );
}
