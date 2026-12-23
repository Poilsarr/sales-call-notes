import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockAuth,
  mockGetUserByClerkId,
  mockPrismaUpdateMany,
  mockLogAuditAction,
  mockCaptureApiError,
  mockPaddleCancel,
} = vi.hoisted(() => ({
  mockAuth: vi.fn(),
  mockGetUserByClerkId: vi.fn(),
  mockPrismaUpdateMany: vi.fn(),
  mockLogAuditAction: vi.fn(),
  mockCaptureApiError: vi.fn(),
  mockPaddleCancel: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mockAuth,
}));

vi.mock("@/lib/get-user", () => ({
  getUserByClerkId: mockGetUserByClerkId,
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    user: {
      updateMany: mockPrismaUpdateMany,
    },
  },
}));

vi.mock("@/lib/paddle", () => ({
  getPaddleClient: () => ({
    subscriptions: {
      cancel: mockPaddleCancel,
    },
  }),
}));

vi.mock("@/lib/audit-logger", () => ({
  logAuditAction: mockLogAuditAction,
}));

vi.mock("@/lib/sentry", () => ({
  captureApiError: mockCaptureApiError,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(() => ({
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
  })),
}));

import { POST } from "@/app/api/billing/cancel/route";

describe("POST /api/billing/cancel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue({ userId: null });

    const response = await POST();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 400 when user has no active subscription", async () => {
    mockAuth.mockResolvedValue({ userId: "test-user" });
    mockGetUserByClerkId.mockResolvedValue({
      id: "user-1",
      clerkId: "test-user",
      paddleSubscriptionId: null,
    });

    const response = await POST();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "No active subscription" });
  });

  it("uses Paddle’s scheduled date and preserves the current subscription status", async () => {
    mockAuth.mockResolvedValue({ userId: "test-user" });
    mockGetUserByClerkId.mockResolvedValue({
      id: "user-1",
      clerkId: "test-user",
      paddleSubscriptionId: "sub-123",
      subscriptionStatus: "past_due",
      cancellationEffectiveDate: null,
    });
    mockPaddleCancel.mockResolvedValue({ scheduledChange: { action: "cancel", effectiveAt: "2027-01-30T00:00:00Z" } });
    mockPrismaUpdateMany.mockResolvedValue({});

    const response = await POST();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    expect(mockPaddleCancel).toHaveBeenCalledWith("sub-123", {
      effectiveFrom: "next_billing_period",
    });
    expect(mockPrismaUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "user-1", paddleSubscriptionId: "sub-123", subscriptionStatus: "past_due", cancellationEffectiveDate: null,
      },
      data: { cancellationEffectiveDate: new Date("2027-01-30T00:00:00Z") },
    });
    expect(mockLogAuditAction).toHaveBeenCalledWith(
      "user-1",
      "CANCEL_SUBSCRIPTION",
      "user-1",
      "User",
      expect.any(Object),
    );
  });

  it("returns 502 and does not touch local state when Paddle cancel fails", async () => {
    mockAuth.mockResolvedValue({ userId: "test-user" });
    mockGetUserByClerkId.mockResolvedValue({
      id: "user-1",
      clerkId: "test-user",
      paddleSubscriptionId: "sub-123",
    });
    mockPaddleCancel.mockRejectedValue(new Error("Paddle API error"));

    const response = await POST();

    expect(response.status).toBe(502);
    expect(mockPrismaUpdateMany).not.toHaveBeenCalled();
  });

  it("returns 500 when database update fails", async () => {
    mockAuth.mockResolvedValue({ userId: "test-user" });
    mockGetUserByClerkId.mockResolvedValue({
      id: "user-1",
      clerkId: "test-user",
      paddleSubscriptionId: "sub-123",
      subscriptionStatus: "past_due",
      cancellationEffectiveDate: null,
    });
    mockPaddleCancel.mockResolvedValue({ scheduledChange: { action: "cancel", effectiveAt: "2027-01-30T00:00:00Z" } });
    mockPrismaUpdateMany.mockRejectedValue(new Error("DB error"));

    const response = await POST();

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Cancellation failed" });
    expect(mockCaptureApiError).toHaveBeenCalled();
  });
});
