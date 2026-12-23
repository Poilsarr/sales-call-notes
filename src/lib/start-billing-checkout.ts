import type { BillingCycle, UpgradePlanTier } from "@/lib/pricing-tiers";

export async function startBillingCheckout(plan: UpgradePlanTier, cycle: BillingCycle) {
  const response = await fetch("/api/billing/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan, cycle }),
  });
  const data = await response.json();
  if (response.status === 409 && data.manageSubscription) {
    window.location.assign("/billing");
    return null;
  }
  if (!response.ok || typeof data.checkoutId !== "string" || typeof data.priceId !== "string") {
    throw new Error("Checkout is temporarily unavailable");
  }
  return {
    checkoutId: data.checkoutId as string,
    priceId: data.priceId as string,
    customerId: typeof data.customerId === "string" ? data.customerId : null,
  };
}
