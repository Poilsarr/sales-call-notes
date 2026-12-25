"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { isAuthRoutePath } from "@/lib/auth-redirect";

/**
 * Ensures any Clerk-authenticated visitor is immediately persisted into
 * PostgreSQL via POST /api/auth/sync instead of waiting on asynchronous webhooks.
 * Skips auth callback routes and keeps `pathname` out of the sync effect
 * dependencies so route transitions never strand in-flight retries.
 */
export default function AuthUserSync() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const pathname = usePathname() || "/";
  const isOnAuthRoute = isAuthRoutePath(pathname);
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const router = useRouter();
  const inFlightRef = useRef<string | null>(null);
  const prevSignedInRef = useRef<boolean | null>(null);
  const lastUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isLoaded) return;

    const wasSignedIn = prevSignedInRef.current;
    prevSignedInRef.current = Boolean(isSignedIn);

    if (!isSignedIn || !userId) {
      if (lastUserIdRef.current) {
        try {
          sessionStorage.removeItem(`gauge_db_synced_${lastUserIdRef.current}`);
        } catch {
          // ignore storage errors
        }
        lastUserIdRef.current = null;
      }
      inFlightRef.current = null;
      return;
    }

    lastUserIdRef.current = userId;

    // Wait until OAuth / sign-in redirect lands on the destination route
    // so the sync fetch isn't aborted mid-redirect.
    if (isOnAuthRoute) return;

    const storageKey = `gauge_db_synced_${userId}`;
    try {
      if (sessionStorage.getItem(storageKey) === "1") return;
    } catch {
      // sessionStorage unavailable (private mode / tests) — continue with ref guard
    }

    if (inFlightRef.current === userId) return;
    inFlightRef.current = userId;

    let cancelled = false;
    const syncOnce = async (attempt: number): Promise<void> => {
      try {
        const res = await fetch("/api/auth/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entryPath: pathnameRef.current }),
        });
        if (!res.ok) {
          throw new Error(`Sync HTTP ${res.status}`);
        }
        try {
          sessionStorage.setItem(storageKey, "1");
        } catch {
          // ignore storage errors
        }
        if (!cancelled && wasSignedIn === false) {
          router.refresh();
        }
      } catch {
        if (!cancelled && attempt < 2) {
          setTimeout(() => {
            if (!cancelled) void syncOnce(attempt + 1);
          }, 1200);
          return;
        }
        inFlightRef.current = null;
      }
    };

    void syncOnce(1);

    return () => {
      cancelled = true;
      inFlightRef.current = null;
    };
  }, [isLoaded, isSignedIn, userId, isOnAuthRoute, router]);

  return null;
}
