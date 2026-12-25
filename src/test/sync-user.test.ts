// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  auth: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
  auditFindFirst: vi.fn(),
  auditCreate: vi.fn(),
  captureServerEvent: vi.fn(),
  captureException: vi.fn(),
  captureApiError: vi.fn(),
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({ users: { getUser: mocks.getUser } }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    user: {
      findUnique: mocks.findUnique,
      create: mocks.create,
      update: mocks.update,
      upsert: mocks.upsert,
    },
    auditLog: {
      findFirst: mocks.auditFindFirst,
      create: mocks.auditCreate,
    },
  },
}));

vi.mock("@/lib/posthog-server", () => ({
  captureServerEvent: mocks.captureServerEvent,
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: mocks.captureException,
}));

vi.mock("@/lib/sentry", () => ({
  captureApiError: mocks.captureApiError,
}));

import { syncUserFromClerk } from "@/lib/sync-user";
import { GET, POST } from "@/app/api/auth/sync/route";

describe("syncUserFromClerk + /api/auth/sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auditCreate.mockResolvedValue({});
    mocks.captureServerEvent.mockResolvedValue(undefined);
  });

  it("creates a new Google OAuth user with full profile and emits signup audit + PostHog event", async () => {
    mocks.getUser.mockResolvedValue({
      emailAddresses: [
        {
          id: "em_1",
          emailAddress: "jane.doe@gmail.com",
          verification: { status: "verified" },
        },
      ],
      primaryEmailAddressId: "em_1",
      firstName: "Jane",
      lastName: "Doe",
      username: "janedoe",
      imageUrl: "https://img.clerk.com/avatar.png",
      externalAccounts: [{ provider: "oauth_google" }],
    });
    mocks.findUnique.mockResolvedValue(null);
    const createdRow = {
      id: "db_user_1",
      clerkId: "user_google_1",
      email: "jane.doe@gmail.com",
      name: "Jane Doe",
      avatar: "https://img.clerk.com/avatar.png",
      plan: "FREE",
      hasOnboarded: false,
    };
    mocks.create.mockResolvedValue(createdRow);

    const res = await syncUserFromClerk("user_google_1", {
      entryPath: "/features",
      source: "auth_sync",
    });

    expect(res.created).toBe(true);
    expect(res.provider).toBe("google");
    expect(res.user).toEqual(createdRow);
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        clerkId: "user_google_1",
        email: "jane.doe@gmail.com",
        name: "Jane Doe",
        avatar: "https://img.clerk.com/avatar.png",
      },
    });
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "db_user_1",
        action: "user.signup",
        metadata: expect.objectContaining({
          provider: "google",
          entryPath: "/features",
        }),
      }),
    });
    expect(mocks.captureServerEvent).toHaveBeenCalledWith(
      "signup_completed",
      "user_google_1",
      { plan: "free", provider: "google" },
    );
  });

  it("backfills placeholder name and avatar for existing user and records throttled signin audit", async () => {
    mocks.getUser.mockResolvedValue({
      emailAddresses: [{ id: "em_1", emailAddress: "dev@github.example" }],
      primaryEmailAddressId: "em_1",
      firstName: "Octo",
      lastName: "Cat",
      imageUrl: "https://avatars.githubusercontent.com/u/1",
      externalAccounts: [{ provider: "oauth_github" }],
    });
    mocks.findUnique.mockResolvedValue({
      id: "db_user_2",
      clerkId: "user_gh_2",
      email: "user_gh_2@placeholder.dev",
      name: "User user_gh_",
      avatar: null,
      plan: "FREE",
      hasOnboarded: true,
    });
    mocks.update.mockResolvedValue({
      id: "db_user_2",
      clerkId: "user_gh_2",
      email: "dev@github.example",
      name: "Octo Cat",
      avatar: "https://avatars.githubusercontent.com/u/1",
      plan: "FREE",
      hasOnboarded: true,
    });
    mocks.auditFindFirst.mockResolvedValue(null);

    const res = await syncUserFromClerk("user_gh_2", {
      entryPath: "/pricing",
      source: "auth_sync",
    });

    expect(res.created).toBe(false);
    expect(res.provider).toBe("github");
    expect(mocks.update).toHaveBeenCalledWith({
      where: { clerkId: "user_gh_2" },
      data: {
        email: "dev@github.example",
        name: "Octo Cat",
        avatar: "https://avatars.githubusercontent.com/u/1",
      },
    });
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "db_user_2",
        action: "user.signin",
        metadata: expect.objectContaining({
          provider: "github",
          entryPath: "/pricing",
        }),
      }),
    });
  });

  it("recovers from concurrent P2002 clerkId race without throwing", async () => {
    mocks.getUser.mockResolvedValue({
      emailAddresses: [{ id: "em_1", emailAddress: "race@gmail.com" }],
      primaryEmailAddressId: "em_1",
      firstName: "Race",
      lastName: "User",
      externalAccounts: [{ provider: "oauth_google" }],
    });
    const racedRow = {
      id: "db_raced",
      clerkId: "user_raced",
      email: "race@gmail.com",
      name: "Race User",
      avatar: null,
      plan: "FREE",
      hasOnboarded: false,
    };
    mocks.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(racedRow);
    mocks.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint"), { code: "P2002" }),
    );

    const res = await syncUserFromClerk("user_raced");
    expect(res.created).toBe(false);
    expect(res.user.id).toBe("db_raced");
  });

  it("handles P2002 email collision gracefully with disambiguated fallback", async () => {
    mocks.getUser.mockResolvedValue({
      emailAddresses: [{ id: "em_1", emailAddress: "dup@gmail.com" }],
      primaryEmailAddressId: "em_1",
      firstName: "Dup",
      lastName: "User",
      externalAccounts: [{ provider: "oauth_google" }],
    });
    mocks.findUnique.mockResolvedValue(null);
    mocks.create
      .mockRejectedValueOnce(
        Object.assign(new Error("Unique email"), { code: "P2002" }),
      )
      .mockResolvedValueOnce({
        id: "db_dup",
        clerkId: "user_dup_new",
        email: "user_dup_new+dup@placeholder.dev",
        name: "Dup User",
        avatar: null,
        plan: "FREE",
        hasOnboarded: false,
      });

    const res = await syncUserFromClerk("user_dup_new");
    expect(res.user.id).toBe("db_dup");
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it("POST /api/auth/sync returns 401 when unauthenticated", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    const req = new NextRequest("http://localhost:3000/api/auth/sync", {
      method: "POST",
      body: JSON.stringify({ entryPath: "/features" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("POST /api/auth/sync syncs authenticated user and returns 200", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_api_1" });
    mocks.getUser.mockResolvedValue({
      emailAddresses: [{ id: "em_1", emailAddress: "api@gmail.com" }],
      primaryEmailAddressId: "em_1",
      firstName: "Api",
      lastName: "Tester",
      externalAccounts: [{ provider: "oauth_google" }],
    });
    mocks.findUnique.mockResolvedValue(null);
    mocks.create.mockResolvedValue({
      id: "db_api_1",
      clerkId: "user_api_1",
      email: "api@gmail.com",
      name: "Api Tester",
      avatar: null,
      plan: "FREE",
      hasOnboarded: false,
    });

    const req = new NextRequest("http://localhost:3000/api/auth/sync", {
      method: "POST",
      body: JSON.stringify({ entryPath: "/pricing" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      synced: true,
      created: true,
      provider: "google",
      user: { id: "db_api_1", email: "api@gmail.com", name: "Api Tester" },
    });
  });

  it("GET /api/auth/sync returns 401 when unauthenticated and read-only status when authenticated", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    const res401 = await GET();
    expect(res401.status).toBe(401);

    mocks.auth.mockResolvedValue({ userId: "user_api_1" });
    mocks.findUnique.mockResolvedValue({
      id: "db_api_1",
      email: "api@gmail.com",
      name: "Api Tester",
      avatar: null,
      plan: "FREE",
      hasOnboarded: false,
    });
    const res200 = await GET();
    expect(res200.status).toBe(200);
    expect(res200.headers.get("cache-control")).toContain("no-store");
    const json = await res200.json();
    expect(json).toMatchObject({
      synced: true,
      user: { id: "db_api_1", email: "api@gmail.com" },
    });
  });

  it("POST /api/auth/sync returns 400 on invalid JSON", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_api_1" });
    const req = new NextRequest("http://localhost:3000/api/auth/sync", {
      method: "POST",
      body: "{not-json",
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
