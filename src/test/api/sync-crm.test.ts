import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  auth, getUser, requireRole, findCall, updateCall, findIntegration, updateIntegration, cacheDel,
} = vi.hoisted(() => ({
  auth: vi.fn(),
  getUser: vi.fn(),
  requireRole: vi.fn(),
  findCall: vi.fn(),
  updateCall: vi.fn(),
  findIntegration: vi.fn(),
  updateIntegration: vi.fn(),
  cacheDel: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth }));
vi.mock("@/lib/get-user", () => ({ getUserByClerkId: getUser }));
vi.mock("@/lib/rbac", () => ({ requireRole }));
vi.mock("@/lib/cache", () => ({
  cacheDel,
  makeCacheKey: (...parts: string[]) => parts.join(":"),
}));
vi.mock("@/lib/prisma", () => ({
  default: {
    call: { findUnique: findCall, update: updateCall },
    integration: { findFirst: findIntegration, update: updateIntegration },
  },
}));

import { POST } from "@/app/api/calls/[id]/sync-crm/route";

const user = { id: "user-1", clerkId: "clerk-1", teamId: "team-1", plan: "PRO" };
const call = {
  id: "call-1",
  userId: user.id,
  teamId: user.teamId,
  sharedWithTeam: false,
  filename: "discovery.mp3",
  createdAt: new Date("2026-11-10T00:00:00Z"),
  transcript: "Send notes to sales@example.com",
  summary: "Summary of the discovery call.",
  analytics: null,
  actionItems: [],
  decisions: [],
  nextSteps: [{ step: "Follow up", date: "2026-11-12" }],
};
const fetchMock = vi.fn<typeof fetch>();

function sync(provider: string) {
  const request = new NextRequest("http://localhost/api/calls/call-1/sync-crm", {
    method: "POST",
    body: JSON.stringify({ provider }),
  });
  return POST(request, { params: Promise.resolve({ id: call.id }) });
}

function useIntegration(config: Record<string, unknown>) {
  findIntegration.mockResolvedValue({ id: "integration-1", config: JSON.stringify(config) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("ENCRYPTION_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
  vi.stubEnv("TEAMS_CLIENT_ID", "teams-client");
  vi.stubEnv("TEAMS_CLIENT_SECRET", "teams-secret");
  vi.stubEnv("TEAMS_PLANNER_PLAN_ID", "");
  auth.mockResolvedValue({ userId: user.clerkId });
  getUser.mockResolvedValue(user);
  requireRole.mockResolvedValue({ allowed: true });
  findCall.mockResolvedValue(call);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("manual call CRM sync", () => {
  it("gates a Free user before reading the call or connecting to a provider", async () => {
    getUser.mockResolvedValue({ ...user, plan: "FREE" });

    expect((await sync("hubspot")).status).toBe(403);
    expect(findCall).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects another member's unshared call even inside the caller's workspace", async () => {
    findCall.mockResolvedValue({ ...call, userId: "another-member" });

    expect((await sync("hubspot")).status).toBe(403);
    expect(findIntegration).not.toHaveBeenCalled();
  });

  it("syncs the note with a call link and stores the HubSpot deal ID", async () => {
    useIntegration({ accessToken: "hubspot-token" });
    fetchMock.mockResolvedValueOnce(Response.json({ results: [{ id: "contact-1" }] }));
    fetchMock.mockResolvedValueOnce(Response.json({ id: "deal-1" }));
    fetchMock.mockResolvedValueOnce(Response.json({ id: "note-1" }));

    const response = await sync("hubspot");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true, result: { contactId: "contact-1", dealId: "deal-1" },
    });
    const note = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(note.properties.hs_note_body).toContain("View in Gauge: https://app.example.com/app/calls/call-1");
    expect(updateCall).toHaveBeenCalledWith({
      where: { id: call.id },
      data: { crmSynced: true, crmProvider: "hubspot", crmRecordId: "deal-1" },
    });
    expect(cacheDel).toHaveBeenCalledWith("calls:user-1:call-1");
  });

  it("refreshes Teams and writes Planner details to the configured plan", async () => {
    useIntegration({
      accessToken: "expired-token",
      refreshToken: "saved-refresh-token",
      expiresAt: "2026-01-01T00:00:00Z",
      planId: "workspace-plan",
    });
    fetchMock.mockResolvedValueOnce(Response.json({
      access_token: "renewed-token", refresh_token: "rotated-token", expires_in: 3600,
    }));
    fetchMock.mockResolvedValueOnce(Response.json({ id: "task-1" }));
    fetchMock.mockResolvedValueOnce(Response.json({ "@odata.etag": 'W/"details"' }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    const response = await sync("teams");

    expect(response.status).toBe(200);
    expect(findIntegration).toHaveBeenCalledWith({ where: { teamId: "team-1", provider: "teams", enabled: true } });
    expect(JSON.parse(updateIntegration.mock.calls[0][0].data.config)).toMatchObject({
      planId: "workspace-plan", accessToken: "renewed-token", refreshToken: "rotated-token",
    });
    const [, createInit] = fetchMock.mock.calls[1];
    expect(createInit?.headers).toMatchObject({ Authorization: "Bearer renewed-token" });
    expect(JSON.parse(String(createInit?.body))).toEqual({
      planId: "workspace-plan", title: "Call Follow-up: discovery.mp3", dueDateTime: "2026-11-12T00:00:00.000Z",
    });
    const [detailsUrl, detailsInit] = fetchMock.mock.calls[3];
    expect(detailsUrl).toBe("https://graph.microsoft.com/v1.0/planner/tasks/task-1/details");
    expect(detailsInit).toMatchObject({ method: "PATCH", headers: { "If-Match": 'W/"details"' } });
    expect(JSON.parse(String(detailsInit?.body)).description).toContain(call.summary);
    expect(updateCall).toHaveBeenCalledWith({
      where: { id: call.id },
      data: { crmSynced: true, crmProvider: "teams", crmRecordId: "task-1" },
    });
  });

  it("returns an actionable error when Teams has no Planner plan", async () => {
    useIntegration({ accessToken: "teams-token" });

    const response = await sync("teams");

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Teams Planner not configured (planId missing)",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updateCall).not.toHaveBeenCalled();
  });

  it("does not write a success stamp when the provider rejects the write", async () => {
    useIntegration({ accessToken: "teams-token", planId: "workspace-plan" });
    fetchMock.mockResolvedValueOnce(Response.json({ id: "task-1" }));
    fetchMock.mockResolvedValueOnce(Response.json({ "@odata.etag": 'W/"details"' }));
    fetchMock.mockResolvedValueOnce(Response.json({ message: "Provider error detail" }, { status: 403 }));

    const response = await sync("teams");

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Teams: save details for the created Planner task failed (403)",
    });
    expect(updateCall).not.toHaveBeenCalled();
  });
});
