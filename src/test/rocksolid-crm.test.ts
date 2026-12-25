import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  env,
  mockAuth,
  mockGetUserByClerkId,
  mockRequireRole,
  mockFindFirst,
  mockUpdate,
  mockFindMany,
  mockCreate,
  mockTeamCreate,
  mockUserUpdate,
  mockDevSandboxEnabled,
  mockDevSandboxCredentials,
  mockCheckRateLimit,
  mockCookieStore,
} = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  mockAuth: vi.fn(),
  mockGetUserByClerkId: vi.fn(),
  mockRequireRole: vi.fn(),
  mockFindFirst: vi.fn(),
  mockUpdate: vi.fn(),
  mockFindMany: vi.fn(),
  mockCreate: vi.fn(),
  mockTeamCreate: vi.fn(),
  mockUserUpdate: vi.fn(),
  mockDevSandboxEnabled: vi.fn(),
  mockDevSandboxCredentials: vi.fn(),
  mockCheckRateLimit: vi.fn(),
  mockCookieStore: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: mockAuth }));
vi.mock("@/lib/get-user", () => ({ getUserByClerkId: mockGetUserByClerkId }));
vi.mock("@/lib/rbac", () => ({ requireRole: mockRequireRole }));
vi.mock("@/lib/prisma", () => ({
  default: {
    integration: {
      findFirst: (...a: any[]) => mockFindFirst(...a),
      update: (...a: any[]) => mockUpdate(...a),
      findMany: (...a: any[]) => mockFindMany(...a),
      create: (...a: any[]) => mockCreate(...a),
    },
    team: { create: (...a: any[]) => mockTeamCreate(...a) },
    user: { update: (...a: any[]) => mockUserUpdate(...a), findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/secrets", () => ({ getSecret: (k: string) => env[k] || "" }));
vi.mock("@/lib/integrations/dev-sandbox", () => ({
  isDevSandboxEnabled: mockDevSandboxEnabled,
  getDevSandboxCredentials: mockDevSandboxCredentials,
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mockCheckRateLimit }));
vi.mock("@/lib/audit-logger", () => ({ logAuditAction: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(() => mockCookieStore) }));

import { HubSpotService } from "@/services/crm/hubspot";
import { SalesforceService } from "@/services/crm/salesforce";
import { TeamsService } from "@/services/crm/teams";
import { refreshIntegrationToken } from "@/lib/integrations/token-refresh";
import { GET } from "@/app/api/integrations/route";

const mockFetch = vi.fn();
global.fetch = mockFetch as any;

const future = () => new Date(Date.now() + 3600000).toISOString();
const past = () => new Date(Date.now() - 3600000).toISOString();

function userWithPlan(plan: string) {
  return { id: "user-1", clerkId: "clerk-1", email: "t@example.com", name: "T", teamId: "team-1", plan };
}

function integrationConfig(overrides: Record<string, unknown> = {}) {
  mockFindFirst.mockResolvedValue({
    id: "int-1",
    teamId: "team-1",
    enabled: true,
    config: JSON.stringify({
      accessToken: "valid-token",
      refreshToken: "refresh-token",
      expiresAt: future(),
      instanceUrl: "https://example.my.salesforce.com",
      ...overrides,
    }),
  });
}

const mockCall: any = {
  filename: "test-call.mp3",
  createdAt: new Date("2025-01-15"),
  transcript: "Talk to john@example.com or call 555-123-4567",
  summary: "Summary",
  analytics: { budgetMentioned: true, timelineMentioned: false, decisionMakerPresent: true },
  actionItems: [{ task: "Follow up", owner: "John", due: "2025-02-01" }],
  decisions: [{ content: "Proceed" }],
  nextSteps: [{ step: "Send contract", date: "2025-01-20" }],
};

const okJson = (data: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => data });

function salesforceFetch() {
  mockFetch.mockImplementation(async (url: string) => {
    if (url.includes("/services/oauth2/token")) {
      return okJson({ access_token: "refreshed-token", instance_url: "https://example.my.salesforce.com", expires_in: 7200 });
    }
    if (url.includes("/query")) return okJson({ records: [] });
    if (url.includes("/sobjects/OpportunityContactRole")) return okJson({ id: "sf-role-1", success: true });
    if (url.includes("/sobjects/Contact")) return okJson({ id: "sf-contact-1", success: true });
    if (url.includes("/sobjects/Opportunity")) return okJson({ id: "sf-opp-1", success: true });
    if (url.includes("/sobjects/Task")) return okJson({ id: "sf-task-1", success: true });
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
  });
}

function hubspotFetch(searchResults: unknown[] = []) {
  mockFetch.mockImplementation(async (url: string) => {
    if (url.includes("/oauth/v1/token")) return okJson({ access_token: "refreshed-token", expires_in: 3600 });
    if (url.includes("/contacts/search")) return okJson({ total: searchResults.length, results: searchResults });
    if (url.includes("/crm/v3/objects/contacts")) return okJson({ id: "hs-new", properties: { email: "john@example.com" } });
    if (url.includes("/crm/v3/objects/deals")) return okJson({ id: "hs-deal-1", properties: {} });
    if (url.includes("/crm/v3/objects/notes")) return okJson({ id: "hs-note-1" });
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
  });
}

function callsTo(fragment: string) {
  return mockFetch.mock.calls.filter((c: any[]) => String(c[0]).includes(fragment));
}

function mockGetRequest(url: string): NextRequest {
  const req = new Request(url);
  Object.defineProperty(req, "nextUrl", { value: new URL(url), writable: false });
  return req as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(env)) delete env[k];
  delete process.env.TEAMS_PLANNER_PLAN_ID;
  mockDevSandboxEnabled.mockReturnValue(false);
  mockDevSandboxCredentials.mockReturnValue(null);
  mockAuth.mockResolvedValue({ userId: "clerk-1" });
  mockRequireRole.mockResolvedValue({ allowed: true, userRole: "ADMIN" });
  mockGetUserByClerkId.mockResolvedValue(userWithPlan("PRO"));
  mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 999, reset: 0 });
  mockCookieStore.get.mockReturnValue(undefined);
  env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
});

describe("Salesforce refresh without client secret (PKCE public client)", () => {
  it("refreshes with client_id only when no secret is configured", async () => {
    env.SALESFORCE_CLIENT_ID = "sf-client-id";
    integrationConfig({ accessToken: "expired", expiresAt: past(), instanceUrl: "https://old.my.salesforce.com" });
    salesforceFetch();

    const svc = new SalesforceService("team-1", "https://example.my.salesforce.com");
    await expect(svc.syncCall(mockCall)).resolves.toEqual({ contactId: "sf-contact-1", opportunityId: "sf-opp-1" });
    // search contact SOQL, Contact, Opportunity, OpportunityContactRole, Task
    expect(callsTo("https://example.my.salesforce.com/services/data")).toHaveLength(5);

    const [, init] = callsTo("/services/oauth2/token")[0] as any[];
    const body = init.body as URLSearchParams;
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("client_id")).toBe("sf-client-id");
    expect(body.get("refresh_token")).toBe("refresh-token");
    expect(body.get("client_secret")).toBeNull();
  });

  it("still sends client_secret when one is configured (back-compat)", async () => {
    env.SALESFORCE_CLIENT_ID = "sf-client-id";
    env.SALESFORCE_CLIENT_SECRET = "sf-secret";
    integrationConfig({ accessToken: "expired", expiresAt: past() });
    salesforceFetch();

    await refreshIntegrationToken("team-1", "salesforce");
    const [, init] = callsTo("/services/oauth2/token")[0] as any[];
    expect((init.body as URLSearchParams).get("client_secret")).toBe("sf-secret");
  });

  it("stores expiresAt from expires_in on refresh", async () => {
    env.SALESFORCE_CLIENT_ID = "sf-client-id";
    integrationConfig({ accessToken: "expired", expiresAt: past() });
    salesforceFetch();

    const token = await refreshIntegrationToken("team-1", "salesforce");
    expect(token).toBe("refreshed-token");
    const stored = JSON.parse(mockUpdate.mock.calls[0][0].data.config);
    expect(new Date(stored.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(stored.refreshToken).toBe("refresh-token");
  });

  it("returns null when the refresh request fails", async () => {
    env.SALESFORCE_CLIENT_ID = "sf-client-id";
    integrationConfig({ accessToken: "expired", expiresAt: past() });
    mockFetch.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) });

    await expect(refreshIntegrationToken("team-1", "salesforce")).resolves.toBeNull();
  });
});

describe("HubSpot search-before-create + association", () => {
  beforeEach(() => {
    env.HUBSPOT_CLIENT_ID = "hs-id";
    env.HUBSPOT_CLIENT_SECRET = "hs-secret";
    integrationConfig();
  });

  it("reuses an existing contact found by email search", async () => {
    hubspotFetch([{ id: "hs-existing", properties: { email: "john@example.com" } }]);
    const svc = new HubSpotService("team-1");
    const result = await svc.syncCall(mockCall);

    expect(result.contactId).toBe("hs-existing");
    expect(callsTo("/contacts/search")).toHaveLength(1);
    expect(mockFetch.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/crm/v3/objects/contacts"))).toHaveLength(0);
    const [, dealInit] = callsTo("/crm/v3/objects/deals")[0] as any[];
    const dealBody = JSON.parse(dealInit.body);
    expect(dealBody.associations[0]).toEqual({
      to: { id: "hs-existing" },
      types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 3 }],
    });
    const [, noteInit] = callsTo("/crm/v3/objects/notes")[0];
    expect(JSON.parse(noteInit.body).associations[0]).toEqual({
      to: { id: "hs-deal-1" },
      types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }],
    });
  });

  it("creates a contact when search finds none", async () => {
    hubspotFetch([]);
    const svc = new HubSpotService("team-1");
    const result = await svc.syncCall(mockCall);
    expect(result.contactId).toBe("hs-new");
    const [, searchInit] = callsTo("/contacts/search")[0] as any[];
    expect(JSON.parse(searchInit.body).filterGroups[0].filters[0]).toMatchObject({
      propertyName: "email",
      operator: "EQ",
      value: "john@example.com",
    });
  });

  it("throws explicit error and creates nothing when transcript has no email", async () => {
    hubspotFetch([]);
    const svc = new HubSpotService("team-1");
    await expect(
      svc.syncCall({ ...mockCall, transcript: "no contact details here" }),
    ).rejects.toThrow(/missing or invalid email/);
    expect(callsTo("/crm/v3/objects/contacts")).toHaveLength(0);
    expect(callsTo("/crm/v3/objects/deals")).toHaveLength(0);
  });

  it("resumes from an existing deal ID without creating another contact/deal", async () => {
    hubspotFetch([]);
    const svc = new HubSpotService("team-1");
    await expect(
      svc.syncCall(mockCall, { existingRecordId: "hs-deal-existing" }),
    ).resolves.toEqual({ dealId: "hs-deal-existing" });
    expect(callsTo("/contacts/search")).toHaveLength(0);
    expect(callsTo("/crm/v3/objects/contacts")).toHaveLength(0);
    expect(callsTo("/crm/v3/objects/deals")).toHaveLength(0);
    expect(callsTo("/crm/v3/objects/notes")).toHaveLength(1);
    const [, noteInit] = callsTo("/crm/v3/objects/notes")[0] as any[];
    expect(JSON.parse(noteInit.body).associations[0].to.id).toBe("hs-deal-existing");
  });

  it("surfaces provider status and body on createDeal failure", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/contacts/search")) return okJson({ total: 0, results: [] });
      if (url.includes("/crm/v3/objects/contacts")) return okJson({ id: "hs-new" });
      if (url.includes("/crm/v3/objects/deals")) {
        return Promise.resolve({ ok: false, status: 400, json: async () => ({ message: "Bad property" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    const svc = new HubSpotService("team-1");
    await expect(svc.syncCall(mockCall)).rejects.toThrow(/HubSpot: createDeal failed \(400\): .*Bad property/);
  });

  it("invokes onRecordCreated with the new deal ID before writing the note", async () => {
    hubspotFetch([]);
    const order: string[] = [];
    const svc = new HubSpotService("team-1");
    await svc.syncCall(mockCall, {
      onRecordCreated: async (id) => {
        order.push(`created:${id}:notes=${callsTo("/crm/v3/objects/notes").length}`);
      },
    });
    expect(order).toEqual(["created:hs-deal-1:notes=0"]);
    expect(callsTo("/crm/v3/objects/notes")).toHaveLength(1);
  });
});

describe("OAuth token 401 → force-refresh → retry-once (M4)", () => {
  it("HubSpot refreshes on 401 and retries the request with the new token", async () => {
    env.HUBSPOT_CLIENT_ID = "hs-id";
    env.HUBSPOT_CLIENT_SECRET = "hs-secret";
    integrationConfig({ accessToken: "stale-token", expiresAt: future() });
    const seenAuth: string[] = [];
    mockFetch.mockImplementation(async (url: string, init?: any) => {
      if (url.includes("/oauth/v1/token")) {
        return okJson({ access_token: "fresh-token", expires_in: 3600 });
      }
      if (url.includes("/contacts/search")) {
        const auth = init?.headers?.Authorization as string;
        seenAuth.push(auth);
        if (auth === "Bearer stale-token") {
          return Promise.resolve({ ok: false, status: 401, json: async () => ({ message: "expired" }) });
        }
        return okJson({ total: 0, results: [] });
      }
      if (url.includes("/crm/v3/objects/contacts")) return okJson({ id: "hs-new" });
      if (url.includes("/crm/v3/objects/deals")) return okJson({ id: "hs-deal-1" });
      if (url.includes("/crm/v3/objects/notes")) return okJson({ id: "hs-note-1" });
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });

    const svc = new HubSpotService("team-1");
    await expect(svc.syncCall(mockCall)).resolves.toEqual({ contactId: "hs-new", dealId: "hs-deal-1" });
    expect(callsTo("/oauth/v1/token")).toHaveLength(1);
    expect(seenAuth).toEqual(["Bearer stale-token", "Bearer fresh-token"]);
  });

  it("HubSpot throws a 409 reconnect error when the forced refresh fails", async () => {
    env.HUBSPOT_CLIENT_ID = "hs-id";
    env.HUBSPOT_CLIENT_SECRET = "hs-secret";
    integrationConfig({ accessToken: "stale-token", expiresAt: future() });
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/oauth/v1/token")) {
        return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) });
      }
      if (url.includes("/contacts/search")) {
        return Promise.resolve({ ok: false, status: 401, json: async () => ({ message: "expired" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });

    const svc = new HubSpotService("team-1");
    await expect(svc.syncCall(mockCall)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("HubSpot not connected"),
    });
  });

  it("Salesforce refreshes on 401 and retries the request with the new token", async () => {
    env.SALESFORCE_CLIENT_ID = "sf-client-id";
    integrationConfig({ accessToken: "stale-token", expiresAt: future() });
    const seenAuth: string[] = [];
    mockFetch.mockImplementation(async (url: string, init?: any) => {
      if (url.includes("/services/oauth2/token")) {
        return okJson({ access_token: "fresh-token", instance_url: "https://example.my.salesforce.com" });
      }
      const auth = init?.headers?.Authorization as string;
      seenAuth.push(auth);
      if (auth === "Bearer stale-token") {
        return Promise.resolve({ ok: false, status: 401, json: async () => [{ message: "Session expired" }] });
      }
      if (url.includes("/query")) return okJson({ records: [] });
      if (url.includes("/sobjects/OpportunityContactRole")) return okJson({ id: "sf-role-1" });
      if (url.includes("/sobjects/Contact")) return okJson({ id: "sf-contact-1" });
      if (url.includes("/sobjects/Opportunity")) return okJson({ id: "sf-opp-1" });
      if (url.includes("/sobjects/Task")) return okJson({ id: "sf-task-1" });
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });

    const svc = new SalesforceService("team-1", "https://example.my.salesforce.com");
    await expect(svc.syncCall(mockCall)).resolves.toEqual({ contactId: "sf-contact-1", opportunityId: "sf-opp-1" });
    expect(callsTo("/services/oauth2/token")).toHaveLength(1);
    expect(seenAuth[0]).toBe("Bearer stale-token");
    expect(seenAuth.length).toBeGreaterThan(1);
    expect(seenAuth.slice(1).every((auth) => auth === "Bearer fresh-token")).toBe(true);
  });

  it("Teams refreshes on 401 and retries the request with the new token", async () => {
    env.TEAMS_CLIENT_ID = "teams-id";
    env.TEAMS_CLIENT_SECRET = "teams-secret";
    integrationConfig({ accessToken: "stale-token", expiresAt: future() });
    const seenTaskAuth: string[] = [];
    mockFetch.mockImplementation(async (url: string, init?: any) => {
      if (url.includes("/oauth2/v2.0/token")) {
        return okJson({ access_token: "fresh-token", expires_in: 3600 });
      }
      if (url === "https://graph.microsoft.com/v1.0/planner/tasks") {
        const auth = init?.headers?.Authorization as string;
        seenTaskAuth.push(auth);
        if (auth === "Bearer stale-token") {
          return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: { message: "expired" } }) });
        }
        return okJson({ id: "task-1" });
      }
      if (url.includes("/planner/tasks/task-1/details") && (!init?.method || init.method === "GET")) {
        return okJson({ "@odata.etag": 'W/"details"' });
      }
      if (url.includes("/planner/tasks/task-1/details") && init?.method === "PATCH") {
        return Promise.resolve({ ok: true, status: 204, json: async () => ({}) });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });

    const svc = new TeamsService("plan-1", "team-1");
    await expect(svc.syncCall(mockCall, "stale-token")).resolves.toEqual({ taskId: "task-1" });
    expect(callsTo("/oauth2/v2.0/token")).toHaveLength(1);
    expect(seenTaskAuth).toEqual(["Bearer stale-token", "Bearer fresh-token"]);
  });

  it("coalesces concurrent refreshes for the same integration into one token request", async () => {
    env.HUBSPOT_CLIENT_ID = "hs-id";
    env.HUBSPOT_CLIENT_SECRET = "hs-secret";
    integrationConfig({ accessToken: "expired-token", expiresAt: past() });
    let release!: (v: any) => void;
    const pending = new Promise((resolve) => { release = resolve; });
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("/oauth/v1/token")) return pending as any;
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });

    const p1 = refreshIntegrationToken("team-1", "hubspot");
    const p2 = refreshIntegrationToken("team-1", "hubspot");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockFetch).toHaveBeenCalledTimes(1);
    release(await okJson({ access_token: "coalesced-token", expires_in: 3600 }));
    await expect(Promise.all([p1, p2])).resolves.toEqual(["coalesced-token", "coalesced-token"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("Salesforce OpportunityContactRole (no Opportunity.ContactId)", () => {
  beforeEach(() => {
    env.SALESFORCE_CLIENT_ID = "sf-client-id";
    integrationConfig();
  });

  it("omits ContactId from Opportunity and links via OpportunityContactRole", async () => {
    salesforceFetch();
    const svc = new SalesforceService("team-1", "https://example.my.salesforce.com");
    await svc.syncCall(mockCall);

    const [, oppInit] = callsTo("/sobjects/Opportunity")[0] as any[];
    const oppBody = JSON.parse(oppInit.body);
    expect(oppBody).not.toHaveProperty("ContactId");
    expect(oppBody.CloseDate).toBe("2025-01-15");

    const roleCalls = callsTo("/sobjects/OpportunityContactRole");
    expect(roleCalls).toHaveLength(1);
    const roleBody = JSON.parse((roleCalls[0] as any[])[1].body);
    expect(roleBody).toMatchObject({ ContactId: "sf-contact-1", OpportunityId: "sf-opp-1", IsPrimary: true });
  });

  it("surfaces provider status and body on opportunity failure", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/query")) return okJson({ records: [] });
      if (url.includes("/sobjects/Contact")) return okJson({ id: "sf-contact-1" });
      if (url.includes("/sobjects/Opportunity")) {
        return Promise.resolve({ ok: false, status: 400, json: async () => [{ message: "Bad opp" }] });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    const svc = new SalesforceService("team-1", "https://example.my.salesforce.com");
    await expect(svc.syncCall(mockCall)).rejects.toThrow(/Salesforce: createOpportunity failed \(400\): .*Bad opp/);
  });

  it("reuses an existing Contact found by SOQL search before creating", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/query")) {
        const q = new URL(url).searchParams.get("q") || "";
        if (q.includes("FROM Contact")) return okJson({ records: [{ Id: "sf-existing-contact" }] });
        return okJson({ records: [] });
      }
      if (url.includes("/sobjects/Opportunity")) return okJson({ id: "sf-opp-1" });
      if (url.includes("/sobjects/OpportunityContactRole")) return okJson({ id: "sf-role-1" });
      if (url.includes("/sobjects/Task")) return okJson({ id: "sf-task-1" });
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    const svc = new SalesforceService("team-1", "https://example.my.salesforce.com");
    await expect(svc.syncCall(mockCall)).resolves.toEqual({
      contactId: "sf-existing-contact",
      opportunityId: "sf-opp-1",
    });
    expect(callsTo("/sobjects/Contact")).toHaveLength(0);
    expect(callsTo("/services/data/v59.0/query")).toHaveLength(1);
  });

  it("resumes from an existing opportunity ID without creating another Opportunity or Role", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/query")) {
        const q = new URL(url).searchParams.get("q") || "";
        if (q.includes("FROM Contact")) return okJson({ records: [{ Id: "sf-contact-1" }] });
        if (q.includes("FROM OpportunityContactRole")) return okJson({ records: [{ Id: "sf-role-1" }] });
        return okJson({ records: [] });
      }
      if (url.includes("/sobjects/Task")) return okJson({ id: "sf-task-1" });
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    const svc = new SalesforceService("team-1", "https://example.my.salesforce.com");
    await expect(
      svc.syncCall(mockCall, { existingRecordId: "sf-opp-existing" }),
    ).resolves.toEqual({ contactId: "sf-contact-1", opportunityId: "sf-opp-existing" });
    expect(callsTo("/sobjects/Opportunity")).toHaveLength(0);
    expect(callsTo("/sobjects/OpportunityContactRole")).toHaveLength(0);
    expect(callsTo("/sobjects/Task")).toHaveLength(1);
  });
});

describe("Teams Planner planId honesty", () => {
  it("throws explicit not-configured error without planId and makes no Graph call", async () => {
    const svc = new TeamsService();
    await expect(svc.syncCall(mockCall, "token-123")).rejects.toThrow(
      "Teams Planner not configured (planId missing)",
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("uses TEAMS_PLANNER_PLAN_ID env when set", async () => {
    env.TEAMS_PLANNER_PLAN_ID = "plan-env-1";
    mockFetch.mockResolvedValueOnce(await okJson({ id: "task-1" }));
    mockFetch.mockResolvedValueOnce(await okJson({ "@odata.etag": 'W/"details"' }));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const svc = new TeamsService();
    await expect(svc.syncCall(mockCall, "token-123")).resolves.toEqual({ taskId: "task-1" });
    const body = JSON.parse((mockFetch.mock.calls[0] as any[])[1].body);
    expect(body.planId).toBe("plan-env-1");
  });

  it("constructor planId (from integration config) takes precedence over env", async () => {
    env.TEAMS_PLANNER_PLAN_ID = "plan-env-1";
    mockFetch.mockResolvedValueOnce(await okJson({ id: "task-2" }));
    mockFetch.mockResolvedValueOnce(await okJson({ "@odata.etag": 'W/"details"' }));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const svc = new TeamsService("plan-from-config");
    await svc.syncCall(mockCall, "token-123");
    const body = JSON.parse((mockFetch.mock.calls[0] as any[])[1].body);
    expect(body.planId).toBe("plan-from-config");
  });

  it("resumes from an existing task ID without creating another Planner task", async () => {
    mockFetch.mockResolvedValueOnce(await okJson({ "@odata.etag": 'W/"details"' }));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const svc = new TeamsService("plan-from-config");
    await expect(
      svc.syncCall(mockCall, "token-123", undefined, { existingRecordId: "task-existing" }),
    ).resolves.toEqual({ taskId: "task-existing" });
    const taskCreates = mockFetch.mock.calls.filter(
      (c: any[]) => c[0] === "https://graph.microsoft.com/v1.0/planner/tasks",
    );
    expect(taskCreates).toHaveLength(0);
    expect(String((mockFetch.mock.calls[0] as any[])[0])).toContain("/planner/tasks/task-existing/details");
    expect((mockFetch.mock.calls[1] as any[])[1].method).toBe("PATCH");
  });
});

describe("Connect gates on integrations auth-url", () => {
  beforeEach(() => {
    env.HUBSPOT_CLIENT_ID = "hs-id";
    env.HUBSPOT_CLIENT_SECRET = "hs-secret";
    env.SALESFORCE_CLIENT_ID = "sf-id";
    env.SLACK_CLIENT_ID = "slack-id";
    env.SLACK_CLIENT_SECRET = "slack-secret";
    env.TEAMS_CLIENT_ID = "teams-id";
    env.TEAMS_CLIENT_SECRET = "teams-secret";
    mockGetUserByClerkId.mockResolvedValue(userWithPlan("FREE"));
  });

  it.each([
    ["hubspot", "crm_sync_hubspot"],
    ["salesforce", "crm_sync_salesforce"],
    ["teams", "crm_sync_teams"],
    ["slack", "slack_integration"],
  ])("403s free-plan %s connect initiation (%s)", async (provider, feature) => {
    const res = await GET(mockGetRequest(`http://localhost/api/integrations?action=auth-url&provider=${provider}`));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.upgradeUrl).toContain(`feature=${feature}`);
  });

  it("allows pro-plan hubspot connect initiation", async () => {
    mockGetUserByClerkId.mockResolvedValue(userWithPlan("PRO"));
    const res = await GET(mockGetRequest("http://localhost/api/integrations?action=auth-url&provider=hubspot"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.authUrl).toContain("app.hubspot.com/oauth/authorize");
  });

  it("returns the canonical relative Teams connect URL for pro-plan teams", async () => {
    mockGetUserByClerkId.mockResolvedValue(userWithPlan("PRO"));
    const res = await GET(mockGetRequest("http://localhost/api/integrations?action=auth-url&provider=teams"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ authUrl: "/api/integrations/teams/connect" });
  });

  it("honors HUBSPOT_REDIRECT_URI in the HubSpot authorize redirect", async () => {
    mockGetUserByClerkId.mockResolvedValue(userWithPlan("PRO"));
    env.HUBSPOT_REDIRECT_URI = "https://custom.example.com/integrations/callback";
    const res = await GET(mockGetRequest("http://localhost/api/integrations?action=auth-url&provider=hubspot"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const authUrl = new URL(body.authUrl);
    expect(authUrl.searchParams.get("redirect_uri")).toBe("https://custom.example.com/integrations/callback");
  });

  it("dev-sandbox mode bypasses the plan gate", async () => {
    mockDevSandboxEnabled.mockReturnValue(true);
    const res = await GET(mockGetRequest("http://localhost/api/integrations?action=auth-url&provider=hubspot"));
    expect(res.status).toBe(200);
  });
});
