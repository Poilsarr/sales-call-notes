"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useUser } from "@clerk/nextjs";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { OAuthButtons } from "@/components/oauth-buttons";

/**
 * Compact homepage quick-login bar rendered in the hero so visitors can
 * sign in with Google (Gmail) or GitHub right as they arrive on `/`.
 */
export function HomepageAuthBar() {
  const { user, isLoaded } = useUser();
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  if (!mounted || !isLoaded) {
    return (
      <div className="mt-4 min-h-[42px] flex items-center" aria-hidden="true">
        <div className="h-[38px] w-64 rounded-full bg-gray-100 animate-pulse" />
      </div>
    );
  }

  if (user) {
    const email =
      user.primaryEmailAddress?.emailAddress ??
      user.emailAddresses?.[0]?.emailAddress ??
      "Signed in";
    return (
      <div
        data-testid="homepage-signed-in-bar"
        className="mt-4 inline-flex flex-wrap items-center gap-2.5 rounded-full bg-emerald-50 border border-emerald-200 px-3.5 py-1.5 text-[12.5px] text-emerald-900"
      >
        <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
        <span className="font-medium truncate max-w-[220px]">{email}</span>
        <Link
          href="/app"
          className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:text-emerald-900 underline-offset-2 hover:underline"
        >
          <span>Dashboard</span>
          <ArrowRight size={12} />
        </Link>
      </div>
    );
  }

  return (
    <div
      data-testid="homepage-auth-bar"
      className="mt-4 flex flex-wrap items-center gap-2.5"
    >
      <span className="text-[12px] font-medium text-gray-600">
        Sign in first with:
      </span>
      <OAuthButtons redirectUrl="/" compact />
    </div>
  );
}
