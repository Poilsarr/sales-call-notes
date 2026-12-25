"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import { useAuth } from "@clerk/nextjs";
import AuthUserSync from "@/components/auth-user-sync";
import {
  getRouteDisplayName,
  getSafeRedirectTarget,
  isAuthRoutePath,
  isPublicPagePath,
} from "@/lib/auth-redirect";

const AuthGateModal = dynamic(() => import("@/components/auth-gate-modal"), {
  ssr: false,
});

interface AuthGateContextValue {
  openAuthGate: (targetPath?: string, customHeading?: string) => void;
  closeAuthGate: () => void;
  isOpen: boolean;
}

const AuthGateContext = createContext<AuthGateContextValue | null>(null);

export function useAuthGate(): AuthGateContextValue | null {
  return useContext(AuthGateContext);
}

const CLERK_MODAL_TIMEOUT_MS = 10_000;

export function AuthGateProvider({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [targetPath, setTargetPath] = useState("/app");
  const [customHeading, setCustomHeading] = useState<string | null>(null);
  const [clerkStalled, setClerkStalled] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const openAuthGate = useCallback(
    (nextTarget = "/app", heading?: string) => {
      const safe = getSafeRedirectTarget(nextTarget, "/app");
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setTargetPath(safe);
      setCustomHeading(heading ?? null);
      setClerkStalled(false);
      setIsOpen(true);
    },
    [],
  );

  const closeAuthGate = useCallback(() => {
    setIsOpen(false);
    setCustomHeading(null);
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected && prev.offsetParent !== null) {
      prev.focus();
    }
  }, []);

  // Automatically close via closeAuthGate when sign-in completes
  useEffect(() => {
    if (isOpen && isLoaded && isSignedIn) {
      closeAuthGate();
    }
  }, [isOpen, isLoaded, isSignedIn, closeAuthGate]);

  // Fallback timer if Clerk hasn't loaded within 10s
  useEffect(() => {
    if (!isOpen || isLoaded) return;
    const t = setTimeout(() => setClerkStalled(true), CLERK_MODAL_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [isOpen, isLoaded]);

  // Capture-phase click listener ensures Next.js <Link> onClick cannot
  // defaultPrevent/push routes before we intercept unauthenticated clicks.
  useEffect(() => {
    if (!isLoaded || isSignedIn) return;

    const onDocumentClick = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }

      const targetEl = e.target as Element | null;
      if (!targetEl) return;
      if (targetEl.closest("[data-auth-gate-modal]")) return;

      const anchor = targetEl.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.hasAttribute("download")) return;
      if (anchor.getAttribute("target") === "_blank") return;

      const rawHref = anchor.getAttribute("href");
      if (!rawHref) return;
      if (
        rawHref.startsWith("mailto:") ||
        rawHref.startsWith("tel:") ||
        rawHref.startsWith("javascript:")
      ) {
        return;
      }

      let resolved: URL;
      try {
        resolved = new URL(anchor.href, window.location.origin);
      } catch {
        return;
      }

      if (resolved.origin !== window.location.origin) return;

      if (resolved.pathname === window.location.pathname && resolved.hash) {
        return;
      }

      if (
        isPublicPagePath(resolved.pathname) ||
        isAuthRoutePath(resolved.pathname)
      ) {
        return;
      }

      e.preventDefault();
      const safeTarget = getSafeRedirectTarget(
        `${resolved.pathname}${resolved.search}${resolved.hash}`,
        "/app",
      );
      openAuthGate(safeTarget);
    };

    document.addEventListener("click", onDocumentClick, true);
    return () => document.removeEventListener("click", onDocumentClick, true);
  }, [isLoaded, isSignedIn, openAuthGate]);

  const value = useMemo(
    () => ({ openAuthGate, closeAuthGate, isOpen }),
    [openAuthGate, closeAuthGate, isOpen],
  );

  const destinationLabel = getRouteDisplayName(targetPath);
  const headingText =
    customHeading ||
    (destinationLabel === "Gauge"
      ? "Sign in to continue"
      : `Sign in to view ${destinationLabel}`);

  return (
    <AuthGateContext.Provider value={value}>
      <AuthUserSync />
      {children}

      {isOpen && (
        <AuthGateModal
          targetPath={targetPath}
          headingText={headingText}
          destinationLabel={destinationLabel}
          isLoaded={isLoaded}
          clerkStalled={clerkStalled}
          onClose={closeAuthGate}
        />
      )}
    </AuthGateContext.Provider>
  );
}
