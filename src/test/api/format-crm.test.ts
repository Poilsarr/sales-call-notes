import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  checkFeatureAccess: vi.fn(),
  getUserByClerkId: vi.fn(),
  canAccessCall: vi.fn(),
  callFindUnique: vi.fn(),
  formatNote: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.auth }));
vi.mock("@/lib/entitlements", () => ({ checkFeatureAccess: mocks.checkFeatureAccess }));
vi.mock("@/lib/get-user", () => ({ getUserByClerkId: mocks.getUserByClerkId }));
vi.mock("@/lib/call-access", () => ({ canAccessCall: mocks.canAccessCall }));
vi.mock("@/lib/prisma", () => ({
  default: { call: { findUnique: mocks.callFindUnique } },
}));
vi.mock("@/services/crm/formatter", () => ({
  CRMFormatterService: class {
    formatNote = mocks.formatNote;
  },
}));

import { GET } from "@/app/api/calls/[id]/format-crm/route";

describe("GET /api/calls/[id]/format-crm — IDOR & plan gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ userId: "clerk-1" });
    mocks.checkFeatureAccess.mockResolvedValue({ allowed: true, plan: "pro" });
    mocks.getUserByClerkId.mockResolvedValue({ id: "u1", teamId: null, teamRole: "MEMBER" });
    mocks.callFindUnique.mockResolvedValue({
      id: "c1",
      userId: "u2",
      teamId: null,
      sharedWithTeam: false,
      actionItems: [],
      decisions: [],
      nextSteps: [],
      analytics: null,
    });
    mocks.canAccessCall.mockReturnValue(false);
    mocks.formatNote.mockReturnValue("FORMATTED");
  });

  it("returns 403 when user plan lacks crm_sync", async () => {
    mocks.checkFeatureAccess.mockResolvedValueOnce({
      allowed: false,
      plan: "free",
      reason: "Upgrade required",
      upgradeUrl: "/pricing",
    });
    const res = await GET(new Request("http://x/api/calls/c1/format-crm") as never, {
      params: Promise.resolve({ id: "c1" }),
    });
    expect(res.status).toBe(403);
  });

  it("blocks solo/cross-tenant users from formatting another user's call (IDOR)", async () => {
    const res = await GET(new Request("http://x/api/calls/c1/format-crm") as never, {
      params: Promise.resolve({ id: "c1" }),
    });
    expect(res.status).toBe(403);
    expect(mocks.formatNote).not.toHaveBeenCalled();
  });

  it("formats cleanly for authorized owners and supports teams fallback provider", async () => {
    mocks.canAccessCall.mockReturnValueOnce(true);
    const res = await GET(new Request("http://x/api/calls/c1/format-crm?provider=teams") as never, {
      params: Promise.resolve({ id: "c1" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ formattedText: "FORMATTED" });
    expect(mocks.formatNote).toHaveBeenCalledWith(expect.any(Object), "generic");
  });
});
