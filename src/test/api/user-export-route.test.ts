import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getUserByClerkId: vi.fn(),
  auditLogCreate: vi.fn(),
  auditLogFindUnique: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.auth }));
vi.mock("@/lib/get-user", () => ({ getUserByClerkId: mocks.getUserByClerkId }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    auditLog: {
      create: mocks.auditLogCreate,
      findUnique: mocks.auditLogFindUnique,
    },
  },
}));

import { POST } from "@/app/api/user/export/route";
import { GET } from "@/app/api/user/export/[jobId]/route";
import { isExportTokenValid, issueExportToken } from "@/lib/gdpr-token";

const SECRET = "test-export-secret-0123456789";
const USER_ID = "u_1";

function postReq(): Request {
  return new Request("http://localhost:3000/api/user/export", { method: "POST" });
}

function getReq(jobId: string): Request {
  return new Request(`http://localhost:3000/api/user/export/${jobId}`);
}

function tokenFromUrl(url: string): string {
  return new URL(url).searchParams.get("token") || "";
}

describe("POST /api/user/export (synchronous token mint, no worker)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EXPORT_TOKEN_SECRET = SECRET;
    delete process.env.NEXT_PUBLIC_APP_URL;
    mocks.auth.mockResolvedValue({ userId: "clerk_1" });
    mocks.getUserByClerkId.mockResolvedValue({ id: USER_ID, teamId: "t_1" });
    mocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });
  });

  it("mints a signed download URL and audit record synchronously", async () => {
    const res = await POST(postReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      jobId: "audit_1",
      auditId: "audit_1",
      status: "completed",
      state: "completed",
    });
    const token = tokenFromUrl(body.downloadUrl);
    expect(body.downloadUrl).toContain("http://localhost:3000/api/user/export/download?token=");
    expect(isExportTokenValid(token, USER_ID)).toBe(true);
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);

    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: USER_ID,
          action: "gdpr_export_completed",
          metadata: expect.objectContaining({ token, expiresAt: body.expiresAt }),
        }),
      }),
    );
  });

  it("uses NEXT_PUBLIC_APP_URL when configured", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://www.havegauge.in/";
    const res = await POST(postReq());
    const body = await res.json();
    expect(body.downloadUrl.startsWith("https://www.havegauge.in/api/user/export/download?token=")).toBe(true);
  });

  it("returns 401 when unauthenticated and 404 for unknown user", async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null });
    expect((await POST(postReq())).status).toBe(401);

    mocks.getUserByClerkId.mockResolvedValueOnce(null);
    expect((await POST(postReq())).status).toBe(404);
  });

  it("fails honestly (503) when EXPORT_TOKEN_SECRET is not configured", async () => {
    delete process.env.EXPORT_TOKEN_SECRET;
    const res = await POST(postReq());
    expect(res.status).toBe(503);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });
});

describe("GET /api/user/export/[jobId] (status from AuditLog, no BullMQ)", () => {
  const token = () => issueExportToken(USER_ID, 60 * 60 * 1000)!;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EXPORT_TOKEN_SECRET = SECRET;
    delete process.env.NEXT_PUBLIC_APP_URL;
    mocks.auth.mockResolvedValue({ userId: "clerk_1" });
    mocks.getUserByClerkId.mockResolvedValue({ id: USER_ID, teamId: "t_1" });
  });

  it("returns completed + downloadUrl for the caller's own completed export", async () => {
    const t = token();
    mocks.auditLogFindUnique.mockResolvedValue({
      id: "audit_1",
      userId: USER_ID,
      action: "gdpr_export_completed",
      metadata: { token: t, expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() },
    });
    const res = await GET(getReq("audit_1"), { params: Promise.resolve({ jobId: "audit_1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ jobId: "audit_1", state: "completed", progress: 100 });
    expect(tokenFromUrl(body.downloadUrl)).toBe(t);
  });

  it("403s for another user's export", async () => {
    mocks.auditLogFindUnique.mockResolvedValue({
      id: "audit_2",
      userId: "u_other",
      action: "gdpr_export_completed",
      metadata: { token: token(), expiresAt: new Date(Date.now() + 60_000).toISOString() },
    });
    const res = await GET(getReq("audit_2"), { params: Promise.resolve({ jobId: "audit_2" }) });
    expect(res.status).toBe(403);
  });

  it("404s for unknown jobs, legacy requested-only rows and expired/invalid tokens", async () => {
    mocks.auditLogFindUnique.mockResolvedValueOnce(null);
    expect((await GET(getReq("nope"), { params: Promise.resolve({ jobId: "nope" }) })).status).toBe(404);

    mocks.auditLogFindUnique.mockResolvedValueOnce({
      id: "audit_req",
      userId: USER_ID,
      action: "gdpr_export_requested",
      metadata: { requestedAt: new Date().toISOString() },
    });
    expect(
      (await GET(getReq("audit_req"), { params: Promise.resolve({ jobId: "audit_req" }) })).status,
    ).toBe(404);

    mocks.auditLogFindUnique.mockResolvedValueOnce({
      id: "audit_bad",
      userId: USER_ID,
      action: "gdpr_export_completed",
      metadata: { token: `exp_${Date.now() + 60_000}_deadbeefdeadbeef_${USER_ID}` },
    });
    expect(
      (await GET(getReq("audit_bad"), { params: Promise.resolve({ jobId: "audit_bad" }) })).status,
    ).toBe(404);
  });

  it("returns 401/404 for unauthenticated/unknown user", async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null });
    expect(
      (await GET(getReq("audit_1"), { params: Promise.resolve({ jobId: "audit_1" }) })).status,
    ).toBe(401);

    mocks.getUserByClerkId.mockResolvedValueOnce(null);
    expect(
      (await GET(getReq("audit_1"), { params: Promise.resolve({ jobId: "audit_1" }) })).status,
    ).toBe(404);
  });
});
