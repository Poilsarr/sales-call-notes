"use client";

import { useEffect, useRef } from "react";
import { SignIn } from "@clerk/nextjs";
import { ShieldCheck, X } from "lucide-react";
import { CLERK_AUTH_APPEARANCE } from "@/components/auth-page-shell";

interface AuthGateModalProps {
  targetPath: string;
  headingText: string;
  destinationLabel: string;
  isLoaded: boolean;
  clerkStalled: boolean;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function AuthGateModal({
  targetPath,
  headingText,
  destinationLabel,
  isLoaded,
  clerkStalled,
  onClose,
}: AuthGateModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !dialogRef.current) return;

      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !dialogRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialogRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      data-auth-gate-modal
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-gate-title"
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="relative w-full max-w-[430px] rounded-2xl bg-[#EFEFEF] border border-black/10 shadow-2xl p-5 sm:p-6 max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          ref={closeBtnRef}
          type="button"
          onClick={onClose}
          aria-label="Close sign-in dialog"
          className="absolute top-3 right-3 w-11 h-11 rounded-full bg-white/90 hover:bg-white text-gray-700 hover:text-gray-900 flex items-center justify-center transition-colors border border-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2"
        >
          <X size={18} aria-hidden="true" />
        </button>

        <div className="text-center mb-4 px-8">
          <div className="w-9 h-9 bg-gray-900 rounded-full flex items-center justify-center mx-auto mb-3">
            <span className="text-white text-[11px] font-bold tracking-tight">G</span>
          </div>
          <h2
            id="auth-gate-title"
            className="text-[19px] font-semibold tracking-tight text-gray-900"
          >
            {headingText}
          </h2>
          <p className="text-[12.5px] text-gray-600 mt-1 leading-relaxed">
            Sign in with <strong className="text-gray-900">Google (Gmail)</strong> or{" "}
            <strong className="text-gray-900">GitHub</strong> first to unlock{" "}
            {destinationLabel === "Gauge" ? "all features and pricing" : destinationLabel}.
          </p>
        </div>

        {clerkStalled && !isLoaded ? (
          <div
            role="alert"
            className="bg-white rounded-2xl border border-gray-200 p-5 text-center space-y-3"
          >
            <p className="text-[13px] text-gray-700">
              Taking a moment to load the sign-in form.
            </p>
            <a
              href={`/sign-in?redirect_url=${encodeURIComponent(targetPath)}`}
              className="w-full inline-flex items-center justify-center bg-[#F26522] hover:bg-[#e05a1a] text-white rounded-full text-[13px] font-medium h-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522] focus-visible:ring-offset-2"
            >
              Open sign-in page
            </a>
          </div>
        ) : (
          <SignIn
            routing="virtual"
            fallbackRedirectUrl={targetPath}
            signUpUrl={`/sign-up?redirect_url=${encodeURIComponent(targetPath)}`}
            appearance={{
              ...CLERK_AUTH_APPEARANCE,
              elements: {
                ...CLERK_AUTH_APPEARANCE.elements,
                card: "shadow-none bg-white rounded-2xl border border-gray-200 p-5",
              },
            }}
          />
        )}

        <div className="mt-3 flex items-center justify-center gap-1.5 text-[11.5px] text-gray-600">
          <ShieldCheck size={13} className="text-emerald-700 shrink-0" aria-hidden="true" />
          <span>Instant access · Your profile is saved securely</span>
        </div>
      </div>
    </div>
  );
}
