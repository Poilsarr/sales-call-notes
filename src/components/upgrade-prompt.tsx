"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { useUser } from "@clerk/nextjs";
import { initializePaddle, type Paddle } from "@paddle/paddle-js";
import { startBillingCheckout } from "@/lib/start-billing-checkout";
import { Crown, X, Loader2, CheckCircle } from "lucide-react";
import type { FeatureId, PlanTier } from "@/lib/plans";
import {
  tierForFeature,
  tierHasFeature,
  planCoversFeature,
  UPGRADE_PLAN_META,
  type UpgradePlanTier,
  type UpgradePriceIds,
} from "@/lib/pricing-tiers";

interface UpgradePromptProps {
  feature: FeatureId;
  featureName: string;
  onClose?: () => void;
  minimal?: boolean;
  /** ponytail: SSR-resolved plan from server component, avoids the ~100ms flash where the banner shows before the client-side /api/billing fetch lands. Used by parent to pass user.plan straight from DB. */
  serverPlan?: PlanTier;
  priceIds?: UpgradePriceIds;
}

export default function UpgradePrompt({ feature, featureName, onClose, minimal, serverPlan }: UpgradePromptProps) {
  const { user } = useUser();
  // ponytail: prefer serverPlan (no flash) over the client-fetched plan when available.
  const [currentPlan, setCurrentPlan] = useState<PlanTier>(serverPlan ?? "free");
  const [upgrading, setUpgrading] = useState<string | null>(null);
  const [paddle, setPaddle] = useState<Paddle | null>(null);
  const [paddleError, setPaddleError] = useState(false);
  const isProcessing = useRef(false);

  useEffect(() => {
    const clientToken = process.env.NEXT_PUBLIC_PADDLE_CLIENT_KEY || "";
    if (!clientToken) setPaddleError(true);
    else initializePaddle({
      environment: clientToken.startsWith("live_") ? "production" : "sandbox",
      token: clientToken,
      eventCallback: (event) => {
        if (event.name === "checkout.closed" || event.name === "checkout.error") {
          isProcessing.current = false;
          setUpgrading(null);
          if (event.name === "checkout.error") setPaddleError(true);
        }
      },
    }).then(paddleInstance => {
      if (paddleInstance) setPaddle(paddleInstance);
      else setPaddleError(true);
    }).catch(err => {
      console.error("Paddle initialization failed:", err);
      setPaddleError(true);
    });

    if (user?.id) {
      fetch("/api/billing")
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.plan) setCurrentPlan(d.plan); })
        .catch(() => {});
    }
  }, [user?.id]);

  const openCheckout = useCallback(async (targetPlan: UpgradePlanTier) => {
    if (!paddle || paddleError || !user?.id || isProcessing.current) return;

    isProcessing.current = true;
    setUpgrading(targetPlan);
    try {
      const checkout = await startBillingCheckout(targetPlan, "monthly");
      if (!checkout) {
        isProcessing.current = false;
        setUpgrading(null);
        return;
      }
      paddle.Checkout.open({
        items: [{ priceId: checkout.priceId, quantity: 1 }],
        ...(checkout.customerId
          ? { customer: { id: checkout.customerId } }
          : user.primaryEmailAddress?.emailAddress
            ? { customer: { email: user.primaryEmailAddress.emailAddress } }
            : {}),
        customData: { checkoutId: checkout.checkoutId, feature },
        settings: {
          displayMode: "overlay",
          theme: "dark",
          successUrl: `${window.location.origin}/welcome`,
        },
      });
    } catch (error) {
      console.error("Paddle checkout failed:", error);
      isProcessing.current = false;
      setUpgrading(null);
      setPaddleError(true);
    }
  }, [paddle, user, feature, paddleError]);

  const neededPlan = tierForFeature(feature);

  // ponytail: if the user's current plan already includes this feature, render nothing — the prompt is a "this needs plan X" banner, not a "you're amazing" widget. Skipping the render keeps paid users out of the funnel.
  if (currentPlan && planCoversFeature(currentPlan, feature)) {
    return null;
  }

  if (minimal) {
    // Minimal mode is used as a "feature requires plan X" banner.
    // The Paddle Checkout button was previously disabled with the
    // text "Unavailable" when paddleError was true (e.g. the
    // NEXT_PUBLIC_PADDLE_CLIENT_KEY env var is missing or
    // Paddle failed to init in the user's region). That was a
    // dead-end — user couldn't upgrade. Fix: when Paddle is
    // unavailable, swap the button to a /pricing link so the
    // user can still reach the upgrade page.
    return (
      <div className="flex items-center gap-2 p-3 rounded-xl bg-yellow-500/5 border border-yellow-500/20">
        <Crown className="w-4 h-4 text-yellow-400 shrink-0" />
        <p className="text-xs text-yellow-400/80 flex-1">
          {featureName} requires {neededPlan.charAt(0).toUpperCase() + neededPlan.slice(1)} plan
        </p>
        {paddleError ? (
          <Link
            href="/pricing"
            className="px-3 py-1 bg-yellow-500 text-black rounded-full text-[10px] font-bold hover:bg-yellow-400 transition"
          >
            See pricing
          </Link>
        ) : (
          <button
            onClick={() => openCheckout(neededPlan)}
            disabled={!paddle || upgrading !== null}
            className="px-3 py-1 bg-yellow-500 text-black rounded-full text-[10px] font-bold hover:bg-yellow-400 transition disabled:opacity-50"
          >
            {upgrading ? <Loader2 className="w-3 h-3 animate-spin" /> : `Upgrade - $${UPGRADE_PLAN_META[neededPlan].priceCents / 100}/mo`}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-sm flex items-center justify-center p-6">
      <div className="w-full max-w-md p-8 rounded-2xl bg-zinc-900 border border-zinc-800 relative">
        <button onClick={onClose} className="absolute top-4 right-4 p-1 hover:bg-white/5 rounded-lg transition">
          <X className="w-4 h-4 text-white/40" />
        </button>

        <div className="text-center mb-8">
          <div className="w-14 h-14 rounded-2xl bg-[#F26522]/10 flex items-center justify-center mx-auto mb-4">
            <Crown className="w-7 h-7 text-[#F26522]" />
          </div>
          <h3 className="text-xl font-medium mb-2">Upgrade to access {featureName}</h3>
          <p className="text-sm text-white/50">
            This feature requires the {neededPlan.charAt(0).toUpperCase() + neededPlan.slice(1)} plan or higher.
          </p>
        </div>

        <div className="space-y-3 mb-8">
          {(["pro", "business"] as UpgradePlanTier[]).map(tier => {
            const plan = UPGRADE_PLAN_META[tier];
            const hasFeature = tierHasFeature(tier, feature);
            return (
              <div key={tier}
                className={`p-4 rounded-xl border transition-all cursor-pointer ${
                  tier === neededPlan || currentPlan === "free"
                    ? "border-[#F26522]/30 bg-[#F26522]/5"
                    : "border-white/10 bg-white/5 hover:border-white/20"
                } ${hasFeature ? "opacity-100" : "opacity-40"}`}
                onClick={() => hasFeature && openCheckout(tier)}>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <Crown className={`w-4 h-4 ${tier === "business" ? "text-yellow-400" : "text-[#F26522]"}`} />
                    <span className="font-medium text-sm">{plan.name}</span>
                  </div>
                  <span className="text-sm font-semibold">
                    {plan.priceLabel}<span className="text-[10px] text-white/40 font-normal">/mo</span>
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-white/40">
                  {hasFeature ? <CheckCircle className="w-3 h-3 text-green-400" /> : <X className="w-3 h-3 text-red-400/50" />}
                  <span>{hasFeature ? `Includes ${featureName}` : "Not included"}</span>
                </div>
                {hasFeature && (
                  paddleError ? (
                    <Link
                      href="/pricing"
                      onClick={(e) => e.stopPropagation()}
                      className="mt-3 block w-full text-center py-2 rounded-full bg-[#F26522] text-white text-xs font-semibold hover:bg-[#e05a1a] transition"
                    >
                      See pricing
                    </Link>
                  ) : (
                    <button
                      onClick={(e) => { e.stopPropagation(); openCheckout(tier); }}
                      disabled={!paddle || upgrading !== null}
                      className="mt-3 w-full py-2 rounded-full bg-[#F26522] text-white text-xs font-semibold hover:bg-[#e05a1a] transition disabled:opacity-50">
                      {upgrading === tier ? <Loader2 className="w-3 h-3 animate-spin mx-auto" /> : `Choose ${plan.name}`}
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>

        {paddleError ? (
          <div className="text-center mb-4">
            <p className="text-xs text-red-400/70 mb-2">Payment system unavailable right now.</p>
            <Link
              href="/pricing"
              className="inline-flex items-center gap-1 text-xs text-[#F26522] hover:text-[#e05a1a] transition"
            >
              View pricing plans →
            </Link>
          </div>
        ) : (
          <p className="text-[11px] text-white/30 text-center">
            Powered by Paddle. Secure payment processing.
          </p>
        )}
      </div>
    </div>
  );
}
