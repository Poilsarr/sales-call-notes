import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

type BillingUser = {
  id: string;
  clerkId: string;
  plan: string;
  subscriptionStatus: string | null;
  subscriptionPlan: string | null;
  paddleCustomerId: string | null;
  paddleSubscriptionId: string | null;
  cancellationEffectiveDate: Date | null;
  credits: number;
};

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  unmarshal: vi.fn(),
  subscriptionGet: vi.fn(),
  captureApiError: vi.fn(),
  getUserByClerkId: vi.fn(),
  seal: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    paddleEvent: { createMany: vi.fn() },
    auditLog: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    apiKey: { updateMany: vi.fn() },
  },
  transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ default: { ...mocks.seal, $transaction: mocks.transaction } }));
vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.auth }));
vi.mock("@/lib/get-user", () => ({ getUserByClerkId: mocks.getUserByClerkId }));
vi.mock("@/lib/paddle", () => ({
  getPaddleClient: () => ({
    webhooks: { unmarshal: mocks.unmarshal },
    subscriptions: { get: mocks.subscriptionGet },
  }),
}));
vi.mock("@/lib/secrets", () => ({ getSecret: () => "webhook-test-secret" }));
vi.mock("@/lib/sentry", () => ({ captureApiError: mocks.captureApiError }));

import { POST } from "@/app/api/paddle/webhook/route";
import { POST as billingCheckout } from "@/app/api/billing/checkout/route";
import { POST as billingSync } from "@/app/api/billing/sync/route";
import { checkFeatureAccess } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";

let checkoutId: string;
let issuedCheckouts: Map<string, { userId: string; metadata: { priceId: string } }>;
const priceId = "pri_01aaaaaaaaaaaaaaaaaaaaaaaa";
let user: BillingUser;
let receipts: Set<string>;
let state: { occurredAt: string } | null;

function webhookRequest(body: unknown): NextRequest {
  return new Request("http://localhost/api/paddle/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "paddle-signature": "test-signature" },
    body: JSON.stringify(body),
  }) as NextRequest;
}

function subscription(
  eventType = "subscription.created",
  status = "active",
  minute = 0,
  itemPriceId = priceId,
) {
  return {
    eventId: eventType + "-" + minute,
    eventType,
    occurredAt: `2026-12-22T00:${String(minute).padStart(2, "0")}:00Z`,
    data: {
      id: "sub_123",
      status,
      customerId: "ctm_123",
      items: [{ price: { id: itemPriceId } }],
      customData: { checkoutId },
    },
  };
}

async function deliver(event: unknown) {
  mocks.unmarshal.mockResolvedValueOnce(event);
  return POST(webhookRequest(event));
}

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PADDLE_ENV", "sandbox");
  vi.stubEnv("NEXT_PUBLIC_PADDLE_CLIENT_KEY", "test_fixture");
  checkoutId = "req_checkout_id";
  PLANS.pro.paddlePriceId = priceId;
  PLANS.business.paddlePriceIdAnnual = "pri_01bbbbbbbbbbbbbbbbbbbbbbbb";
  user = {
    id: "db_1",
    clerkId: "clerk_1",
    plan: "FREE",
    subscriptionStatus: null,
    subscriptionPlan: null,
    paddleCustomerId: null,
    paddleSubscriptionId: null,
    cancellationEffectiveDate: null,
    credits: 5,
  };
  receipts = new Set();
  issuedCheckouts = new Map([[checkoutId, { userId: user.id, metadata: { priceId } }]]);
  state = null;

  mocks.auth.mockResolvedValue({ userId: user.clerkId });
  mocks.getUserByClerkId.mockImplementation(async () => ({ ...user }));
  mocks.subscriptionGet.mockRejectedValue(new Error("Paddle unavailable"));
  mocks.seal.user.findUnique.mockImplementation(async ({ where }) =>
    Object.entries(where).every(([key, value]) => user[key as keyof BillingUser] === value) ? { ...user } : null,
  );
  mocks.seal.user.update.mockImplementation(async ({ data }) => {
    user = { ...user, ...data };
    return user;
  });
  mocks.seal.paddleEvent.createMany.mockImplementation(async ({ data }) => {
    if (receipts.has(data.id)) return { count: 0 };
    receipts.add(data.id);
    return { count: 1 };
  });
  mocks.seal.auditLog.findUnique.mockImplementation(async ({ where }) => issuedCheckouts.get(where.id) ?? null);
  mocks.seal.auditLog.findFirst.mockImplementation(async () => state ? { metadata: state } : null);
  mocks.seal.auditLog.create.mockImplementation(async ({ data }) => {
    if (data.action === "PADDLE_SUBSCRIPTION_STATE") state = data.metadata;
    if (data.action === "PADDLE_CHECKOUT_STARTED") issuedCheckouts.set(data.id, data);
  });
  mocks.transaction.mockImplementation(async (callback) => {
    const snapshot = { user: { ...user }, receipts: new Set(receipts), state };
    try {
      return await callback(mocks.seal);
    } catch (error) {
      ({ user, receipts, state } = snapshot);
      throw error;
    }
  });
});

describe("Paddle webhook and stored entitlements", () => {
  it("rejects invalid signatures before writing to the database", async () => {
    mocks.unmarshal.mockRejectedValueOnce(new Error("signature verification failed"));
    expect((await POST(webhookRequest({}))).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("issues and links a checkout, grants access, and drops access after a verified cancel", async () => {
    expect((await checkFeatureAccess("clerk_1", "team_workspace")).allowed).toBe(false);
    await expect((await billingSync(webhookRequest({}))).json()).resolves.toMatchObject({ synced: false, plan: "free" });

    issuedCheckouts.clear();
    const checkout = await billingCheckout(webhookRequest({ plan: "pro", cycle: "monthly" }));
    expect(checkout.status).toBe(200);
    const issued = await checkout.json();
    expect(issued).toMatchObject({ priceId, checkoutId: expect.any(String) });
    checkoutId = issued.checkoutId;
    expect(user.plan).toBe("FREE");

    expect((await deliver(subscription())).status).toBe(200);
    expect(user).toMatchObject({
      paddleCustomerId: "ctm_123", paddleSubscriptionId: "sub_123", plan: "PRO", credits: 999,
    });
    expect((await checkFeatureAccess("clerk_1", "team_workspace")).allowed).toBe(true);
    await expect((await billingSync(webhookRequest({}))).json()).resolves.toMatchObject({ synced: true, plan: "pro" });

    const secondCheckout = await billingCheckout(webhookRequest({ plan: "business", cycle: "annual" }));
    expect(secondCheckout.status).toBe(409);
    await expect(secondCheckout.json()).resolves.toMatchObject({ manageSubscription: true });

    expect((await deliver(subscription("subscription.canceled", "canceled", 3))).status).toBe(200);
    expect((await checkFeatureAccess("clerk_1", "team_workspace")).allowed).toBe(false);
    expect(mocks.seal.apiKey.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    await expect((await billingSync(webhookRequest({}))).json()).resolves.toMatchObject({ synced: false, plan: "free" });
  });

  it("refuses checkout with a client token for the wrong Paddle environment", async () => {
    vi.stubEnv("PADDLE_ENV", "production");
    const response = await billingCheckout(webhookRequest({ plan: "pro", cycle: "monthly" }));
    expect(response.status).toBe(503);
    expect(mocks.seal.auditLog.create).not.toHaveBeenCalled();
  });

  it("requires the server checkout reference for an unlinked customer", async () => {
    const event = subscription();
    event.data.customData.checkoutId = "unissued-checkout";
    await expect((await deliver(event)).json()).resolves.toMatchObject({ orphan: true });
    expect(user).toMatchObject({ paddleCustomerId: null, plan: "FREE" });
  });

  it("leaves no committed receipt on processing failure and accepts a successful retry", async () => {
    const event = subscription();
    mocks.seal.user.update.mockRejectedValueOnce(new Error("database unavailable"));

    expect((await deliver(event)).status).toBe(500);
    expect(receipts.has(event.eventId)).toBe(false);
    expect(user.plan).toBe("FREE");

    expect((await deliver(event)).status).toBe(200);
    expect(receipts.has(event.eventId)).toBe(true);
    expect(user.plan).toBe("PRO");
    await expect((await deliver(event)).json()).resolves.toMatchObject({ deduped: true });
    expect(mocks.seal.user.update).toHaveBeenCalledTimes(2);
  });

  it("updates the mapped plan and discards older provider snapshots arriving afterward", async () => {
    await deliver(subscription());
    await deliver(subscription("subscription.updated", "active", 4, PLANS.business.paddlePriceIdAnnual));
    expect(user.plan).toBe("BUSINESS");

    await expect((await deliver(subscription("subscription.updated", "active", 2))).json())
      .resolves.toMatchObject({ stale: true });
    expect(user.plan).toBe("BUSINESS");
  });

  it("keeps paid access in past_due, suspends it when paused, and restores it on resume", async () => {
    await deliver(subscription());
    await deliver(subscription("subscription.past_due", "past_due", 1));
    expect(user).toMatchObject({ plan: "PRO", subscriptionStatus: "past_due" });
    await deliver(subscription("subscription.paused", "paused", 2));
    expect(user).toMatchObject({ plan: "FREE", subscriptionStatus: "paused" });
    await deliver(subscription("subscription.resumed", "active", 3));
    expect(user).toMatchObject({ plan: "PRO", subscriptionStatus: "active" });
  });

  it("retries a recognized checkout if its active price mapping becomes unavailable", async () => {
    await deliver(subscription());
    const missingPrice = subscription("subscription.updated", "active", 1, "unmapped-price");
    expect((await deliver(missingPrice)).status).toBe(500);
    expect(receipts.has(missingPrice.eventId)).toBe(false);
    expect(user.plan).toBe("PRO");
  });

  it("downgrades only an approved full refund of the linked subscription", async () => {
    await deliver(subscription());
    const refund = {
      eventId: "event_refund_pending",
      eventType: "adjustment.created",
      occurredAt: "2026-12-22T00:05:00Z",
      data: { action: "refund", type: "full", status: "pending_approval", customerId: "ctm_123", subscriptionId: "sub_123" },
    };
    await deliver(refund);
    await deliver({ ...refund, eventId: "event_refund_partial", eventType: "adjustment.updated",
      data: { ...refund.data, status: "approved", type: "partial" } });
    await deliver({ ...refund, eventId: "event_refund_other", eventType: "adjustment.updated",
      data: { ...refund.data, status: "approved", subscriptionId: "sub_older" } });
    expect(user.plan).toBe("PRO");
    await deliver({ ...refund, eventId: "event_refund_approved", eventType: "adjustment.updated",
      data: { ...refund.data, status: "approved" } });

    expect(user).toMatchObject({ subscriptionStatus: "refunded", plan: "FREE", credits: 5 });
    expect(mocks.seal.apiKey.updateMany).toHaveBeenCalledTimes(1);
    await deliver(subscription("subscription.updated", "active", 6));
    expect(user.plan).toBe("FREE");
  });

  it("preserves standalone transaction credits without touching subscription payments", async () => {
    const transaction = {
      eventId: "event_transaction",
      eventType: "transaction.completed",
      occurredAt: "2026-12-22T00:05:00Z",
      data: { customerId: "ctm_123", subscriptionId: "sub_123" },
    };
    await deliver(transaction);
    expect(mocks.seal.user.updateMany).not.toHaveBeenCalled();
    await deliver({ ...transaction, eventId: "event_one_time", data: { ...transaction.data, subscriptionId: null } });
    expect(mocks.seal.user.updateMany).toHaveBeenCalledWith({
      where: { paddleCustomerId: "ctm_123" },
      data: { credits: 999 },
    });
  });

  it("checks only the authenticated account when refresh is requested", async () => {
    const refresh = await billingSync(webhookRequest({ email: "irrelevant@example.com" }));
    await expect(refresh.json()).resolves.toMatchObject({ synced: false });
    expect(mocks.seal.user.findUnique).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { clerkId: "clerk_1" },
    }));
    expect(mocks.seal.user.update).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("allows new checkout for paused, refunded, and canceled subscriptions but blocks active/past_due/trialing", async () => {
    user = {
      ...user,
      plan: "PRO",
      subscriptionPlan: "PRO",
      paddleCustomerId: "ctm_123",
      paddleSubscriptionId: "sub_123",
      subscriptionStatus: "active",
    };

    for (const status of ["active", "trialing", "past_due"]) {
      user.subscriptionStatus = status;
      const blocked = await billingCheckout(webhookRequest({ plan: "pro", cycle: "monthly" }));
      expect(blocked.status, status).toBe(409);
      await expect(blocked.json()).resolves.toMatchObject({ manageSubscription: true });
    }

    for (const status of ["canceled", "refunded", "paused"]) {
      user.subscriptionStatus = status;
      const allowed = await billingCheckout(webhookRequest({ plan: "pro", cycle: "monthly" }));
      expect(allowed.status, status).toBe(200);
      const body = await allowed.json();
      expect(body).toMatchObject({ checkoutId: expect.any(String), priceId });
      expect(mocks.seal.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ action: "PADDLE_CHECKOUT_STARTED" }),
      }));
    }
  });

  it("records transaction.payment_failed for audit without changing entitlement", async () => {
    await deliver(subscription());
    mocks.seal.auditLog.create.mockClear();
    mocks.seal.user.update.mockClear();
    mocks.seal.apiKey.updateMany.mockClear();

    const failed = {
      eventId: "event_payment_failed",
      eventType: "transaction.payment_failed",
      occurredAt: "2026-12-22T00:09:00Z",
      data: {
        id: "txn_failed_1",
        status: "failed",
        customerId: "ctm_123",
        subscriptionId: "sub_123",
      },
    };
    expect((await deliver(failed)).status).toBe(200);
    await expect((await deliver(failed)).json()).resolves.toMatchObject({ received: true });
    expect(mocks.seal.user.update).not.toHaveBeenCalled();
    expect(mocks.seal.apiKey.updateMany).not.toHaveBeenCalled();
    expect(user).toMatchObject({ plan: "PRO", subscriptionStatus: "active" });
    expect(mocks.seal.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id,
        action: "PADDLE_PAYMENT_FAILED",
        entityId: "txn_failed_1",
        entityType: "Transaction",
        metadata: expect.objectContaining({
          eventId: "event_payment_failed",
          eventType: "transaction.payment_failed",
          customerId: "ctm_123",
          subscriptionId: "sub_123",
          status: "failed",
        }),
      }),
    });
  });

  it("reconciles a missed activation webhook from Paddle during sync", async () => {
    user = { ...user, plan: "FREE", subscriptionStatus: null, subscriptionPlan: null,
      paddleCustomerId: "ctm_123", paddleSubscriptionId: "sub_123" };
    mocks.subscriptionGet.mockResolvedValueOnce({
      id: "sub_123",
      status: "active",
      customerId: "ctm_123",
      items: [{ price: { id: priceId } }],
      canceledAt: null,
      scheduledChange: null,
    });

    const response = await billingSync(webhookRequest({}));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, synced: true, plan: "pro" });
    expect(mocks.subscriptionGet).toHaveBeenCalledWith("sub_123");
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    expect(user).toMatchObject({
      plan: "PRO",
      subscriptionStatus: "active",
      subscriptionPlan: "PRO",
      credits: 999,
    });
    expect(mocks.seal.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "PADDLE_SUBSCRIPTION_STATE",
        metadata: expect.objectContaining({ eventType: "billing.sync", plan: "PRO", status: "active" }),
      }),
    }));
  });

  it("revokes API keys and drops plan when sync observes a paused subscription", async () => {
    user = { ...user, plan: "PRO", subscriptionStatus: "active", subscriptionPlan: "PRO",
      paddleCustomerId: "ctm_123", paddleSubscriptionId: "sub_123", credits: 999 };
    mocks.subscriptionGet.mockResolvedValueOnce({
      id: "sub_123",
      status: "paused",
      customerId: "ctm_123",
      items: [{ price: { id: priceId } }],
      canceledAt: null,
      scheduledChange: null,
    });

    const response = await billingSync(webhookRequest({}));
    await expect(response.json()).resolves.toMatchObject({ success: true, synced: false, plan: "free" });
    expect(user).toMatchObject({ plan: "FREE", subscriptionStatus: "paused", credits: 5 });
    expect(mocks.seal.apiKey.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("falls back to stored state when Paddle is unavailable during sync", async () => {
    user = { ...user, plan: "FREE", subscriptionStatus: null, subscriptionPlan: null,
      paddleCustomerId: "ctm_123", paddleSubscriptionId: "sub_123" };
    mocks.subscriptionGet.mockRejectedValueOnce(new Error("upstream timeout"));

    const response = await billingSync(webhookRequest({}));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true, synced: false, plan: "free",
    });
    expect(mocks.captureApiError).toHaveBeenCalledWith(
      "/api/billing/sync",
      expect.any(Error),
      { phase: "reconcile" },
    );
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(user).toMatchObject({ plan: "FREE", subscriptionStatus: null });
  });

  it("discards a stale sync snapshot via the subscription audit guard", async () => {
    user = { ...user, plan: "FREE", subscriptionStatus: null, subscriptionPlan: null,
      paddleCustomerId: "ctm_123", paddleSubscriptionId: "sub_123" };
    state = { occurredAt: "2026-12-23T00:00:00.000Z" };
    mocks.subscriptionGet.mockResolvedValueOnce({
      id: "sub_123",
      status: "active",
      customerId: "ctm_123",
      items: [{ price: { id: priceId } }],
      canceledAt: null,
      scheduledChange: null,
      updatedAt: "2026-12-22T00:00:00.000Z",
    });

    await expect((await billingSync(webhookRequest({}))).json())
      .resolves.toMatchObject({ synced: false, plan: "free" });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.seal.user.update).not.toHaveBeenCalled();
    expect(user.plan).toBe("FREE");
  });

  it("applies a new active subscription after a pause so re-checkout restores access", async () => {
    await deliver(subscription());
    await deliver(subscription("subscription.paused", "paused", 2));
    expect(user).toMatchObject({ plan: "FREE", subscriptionStatus: "paused" });
    expect(mocks.seal.apiKey.updateMany).toHaveBeenCalledTimes(1);

    const renewal = subscription("subscription.activated", "active", 3);
    renewal.data.id = "sub_renewed";
    expect((await deliver(renewal)).status).toBe(200);
    expect(user).toMatchObject({
      plan: "PRO",
      subscriptionStatus: "active",
      subscriptionPlan: "PRO",
      paddleSubscriptionId: "sub_renewed",
      credits: 999,
    });
  });

  it("retries the serializable webhook transaction on P2034", async () => {
    const event = subscription();
    const txImpl = mocks.transaction.getMockImplementation()!;
    let calls = 0;
    mocks.transaction.mockImplementation(async (callback, options) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("write conflict"), { code: "P2034" });
      return txImpl(callback, options);
    });

    expect((await deliver(event)).status).toBe(200);
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(receipts.has(event.eventId)).toBe(true);
    expect(user.plan).toBe("PRO");
  });
});
