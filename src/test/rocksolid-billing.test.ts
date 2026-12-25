import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import type { NextRequest } from "next/server";

// Set real-looking price IDs BEFORE lib/plans loads (requirePriceId reads env
// at module load; assertPriceIdsConfigured reads it live per call).
vi.hoisted(() => {
  process.env.PADDLE_PRO_PRICE_ID = "pri_test_pro_monthly";
  process.env.PADDLE_PRO_PRICE_ID_ANNUAL = "pri_test_pro_annual";
  process.env.PADDLE_BUSINESS_PRICE_ID = "pri_test_biz_monthly";
  process.env.PADDLE_BUSINESS_PRICE_ID_ANNUAL = "pri_test_biz_annual";
});

const h = vi.hoisted(() => {
  const tx = {
    user: { findUnique: vi.fn(), count: vi.fn(), update: vi.fn() },
    team: { findUnique: vi.fn(), create: vi.fn() },
    call: { updateMany: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (cb: any) => cb(tx)),
    auth: vi.fn(),
    getUserByClerkId: vi.fn(),
    unmarshal: vi.fn(),
    paddleCancel: vi.fn(),
    getSecret: vi.fn(() => "whsec_test"),
    logAuditAction: vi.fn(),
    captureApiError: vi.fn(),
    captureServerEvent: vi.fn(),
    requireRole: vi.fn(),
    syncCall: vi.fn(),
    prisma: {
      user: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        count: vi.fn(),
      },
      paddleEvent: { create: vi.fn(), findUnique: vi.fn() },
      auditLog: { create: vi.fn() },
      apiKey: { updateMany: vi.fn() },
      call: { count: vi.fn(), aggregate: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      team: { findUnique: vi.fn(), create: vi.fn() },
      integration: { findFirst: vi.fn() },
      $transaction: undefined as any,
    },
  };
});
h.prisma.$transaction = h.transaction;

vi.mock("@/lib/prisma", () => ({ default: h.prisma }));
vi.mock("@clerk/nextjs/server", () => ({ auth: h.auth }));
vi.mock("@/lib/get-user", () => ({ getUserByClerkId: h.getUserByClerkId }));
vi.mock("@/lib/paddle", () => ({
  getPaddleClient: () => ({
    webhooks: { unmarshal: h.unmarshal },
    subscriptions: { cancel: h.paddleCancel },
  }),
}));
vi.mock("@/lib/secrets", () => ({ getSecret: h.getSecret }));
vi.mock("@/lib/audit-logger", () => ({ logAuditAction: h.logAuditAction }));
vi.mock("@/lib/sentry", () => ({ captureApiError: h.captureApiError }));
vi.mock("@/lib/posthog-server", () => ({ captureServerEvent: h.captureServerEvent }));
vi.mock("@/lib/rbac", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/integrations/config-crypto", () => ({ decryptConfig: () => "{}" }));
vi.mock("@/services/crm/hubspot", () => ({ HubSpotService: class { syncCall = h.syncCall; } }));
vi.mock("@/services/crm/salesforce", () => ({ SalesforceService: class { syncCall = h.syncCall; } }));
vi.mock("@/services/crm/teams", () => ({ TeamsService: class { syncCall = h.syncCall; } }));

import { GET as billingGET, POST as billingPOST } from "@/app/api/billing/route";
import { POST as cancelPOST } from "@/app/api/billing/cancel/route";
import { POST as teamPOST } from "@/app/api/team/route";
import { checkFeatureAccess } from "@/lib/entitlements";
import { assertPriceIdsConfigured } from "@/lib/plans";

function req(body: unknown): NextRequest {
  return new Request("http://localhost/x", {
    method: "POST",
    headers: { "content-type": "application/json", "paddle-signature": "sig" },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.logAuditAction.mockResolvedValue(undefined);
  h.captureServerEvent.mockResolvedValue(undefined);
  h.prisma.paddleEvent.create.mockResolvedValue({});
  h.prisma.paddleEvent.findUnique.mockResolvedValue(undefined);
  h.prisma.auditLog.create.mockResolvedValue({});
  h.prisma.user.findUnique.mockResolvedValue(null);
  h.prisma.user.update.mockResolvedValue({});
  h.prisma.user.updateMany.mockResolvedValue({ count: 1 });
  h.prisma.apiKey.updateMany.mockResolvedValue({ count: 1 });
});

describe("ROCKSOLID billing usage count (DB id, not Clerk id)", () => {
  it("GET counts VISIBLE (non-archived) calls by DB user id (D-QUOTA B), minutes stay monthly", async () => {
    h.auth.mockResolvedValue({ userId: "clerk_1" });
    h.getUserByClerkId.mockResolvedValue({ id: "db_1", plan: "FREE", teamId: null });
    h.prisma.call.count.mockResolvedValue(5);
    h.prisma.call.aggregate.mockResolvedValue({ _sum: { duration: 600 } });

    const res = await billingGET(req({}) as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.usage).toBe(5);
    expect(body.visibleCount).toBe(5);
    expect(body.minuteUsage).toBe(10);
    expect(body.limit).toBe(5);
    expect(h.prisma.call.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "db_1", archived: false } }),
    );
    expect(h.prisma.call.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "db_1",
          createdAt: { gte: expect.any(Date) },
        }),
      }),
    );
  });

  it("checkFeatureAccess(upload_audio) NEVER hard-blocks on call count (D-QUOTA B)", async () => {
    h.getUserByClerkId.mockResolvedValue({ id: "db_1", plan: "FREE" });
    h.prisma.call.count.mockResolvedValue(99); // way over the kept limit

    const allowed = await checkFeatureAccess("clerk_1", "upload_audio");
    expect(allowed.allowed).toBe(true);
    // Count is not consulted as a gate anymore (retention archives instead).
    expect(h.prisma.call.count).not.toHaveBeenCalled();
  });
});

describe("ROCKSOLID cancel + self-downgrade", () => {
  it("cancel uses Paddle currentBillingPeriod.endsAt and keeps status active until then", async () => {
    const future = new Date(Date.now() + 20 * 86400000);
    h.auth.mockResolvedValue({ userId: "clerk_1" });
    h.getUserByClerkId.mockResolvedValue({ id: "db_1", paddleSubscriptionId: "sub_9", subscriptionStatus: "active", cancellationEffectiveDate: null });
    h.paddleCancel.mockResolvedValue({ currentBillingPeriod: { endsAt: future.toISOString() } });

    const res = await cancelPOST();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, effectiveDate: future.toISOString() });
    expect(h.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "db_1", paddleSubscriptionId: "sub_9", subscriptionStatus: "active", cancellationEffectiveDate: null },
      data: { cancellationEffectiveDate: future },
    });
  });

  it("self-downgrade to free calls Paddle cancel when a subscription exists", async () => {
    h.auth.mockResolvedValue({ userId: "clerk_1" });
    h.getUserByClerkId.mockResolvedValue({ id: "db_1", plan: "PRO", paddleSubscriptionId: "sub_9" });
    h.paddleCancel.mockResolvedValue({});

    const res = await billingPOST(req({ plan: "free" }) as any);

    expect(res.status).toBe(200);
    expect(h.paddleCancel).toHaveBeenCalledWith("sub_9", { effectiveFrom: "next_billing_period" });
    await expect(res.json()).resolves.toMatchObject({ plan: "pro", effectiveDate: null });
    expect(h.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("ROCKSOLID price-id guards", () => {
  it("assertPriceIdsConfigured throws when a required env var is missing", () => {
    const saved = process.env.PADDLE_PRO_PRICE_ID;
    delete process.env.PADDLE_PRO_PRICE_ID;
    try {
      expect(() => assertPriceIdsConfigured()).toThrow(/PADDLE_PRO_PRICE_ID/);
    } finally {
      process.env.PADDLE_PRO_PRICE_ID = saved;
    }
    expect(() => assertPriceIdsConfigured()).not.toThrow();
  });

  it("pricing-client renders an error state instead of throwing on missing token, and validates priceId", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/pricing-client.tsx"), "utf-8");
    expect(src).not.toMatch(/throw new Error\(\s*"NEXT_PUBLIC_PADDLE_CLIENT_KEY/);
    expect(src).toContain("paddleConfigMissing");
    expect(src).toMatch(/!priceId\.trim\(\)/);
    const page = fs.readFileSync(path.join(process.cwd(), "src/app/pricing/page.tsx"), "utf-8");
    expect(page).toContain("assertPriceIdsConfigured()");
  });
});

describe("ROCKSOLID team invite owner-plan seat check in transaction", () => {
  it("blocks invite when the TEAM OWNER is Free even if the inviter is Pro", async () => {
    h.auth.mockResolvedValue({ userId: "clerk_inv" });
    h.getUserByClerkId.mockResolvedValue({
      id: "inv_1",
      teamId: "t_1",
      plan: "PRO",
      name: "Admin",
      email: "a@x.com",
    });
    h.requireRole.mockResolvedValue({ allowed: true, userRole: "ADMIN" });
    h.tx.user.findUnique
      .mockResolvedValueOnce({ id: "inv_1", teamId: "t_1", plan: "PRO" })
      .mockResolvedValueOnce({ id: "tgt_1", teamId: null });
    h.tx.team.findUnique.mockResolvedValue({ id: "t_1", owner: { plan: "FREE" } });
    h.tx.user.count.mockResolvedValue(1);

    const res = await teamPOST(req({ email: "b@x.com" }) as any);

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain("Team workspaces are a Pro feature");
    expect(h.transaction).toHaveBeenCalled();
    expect(h.tx.user.update).not.toHaveBeenCalled();
  });
});
