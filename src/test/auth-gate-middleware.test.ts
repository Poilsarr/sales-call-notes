// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockState = vi.hoisted(() => ({
  userId: null as string | null,
  rateLimitResponse: null as Response | null,
  throwOnAuth: null as unknown,
}));

const mockRateLimitMiddleware = vi.hoisted(() =>
  vi.fn(async () => mockState.rateLimitResponse),
);

vi.mock("@/middleware-rate-limit", () => ({
  rateLimitMiddleware: mockRateLimitMiddleware,
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => {
  const createRouteMatcher = (patterns: string[]) => {
    const regexes = patterns.map((p) => {
      const escaped = p
        .replace(/\(\.\*\)/g, "__WILDCARD__")
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/__WILDCARD__/g, ".*");
      return new RegExp(`^${escaped}$`, "i");
    });
    return (req: NextRequest) => {
      const pathname = req.nextUrl.pathname;
      return regexes.some((re) => re.test(pathname));
    };
  };

  const clerkMiddleware = (
    handler: (
      auth: () => Promise<{ userId: string | null }>,
      req: NextRequest,
    ) => Promise<Response>,
  ) => {
    return (req: NextRequest) =>
      handler(async () => {
        if (mockState.throwOnAuth) throw mockState.throwOnAuth;
        return { userId: mockState.userId };
      }, req);
  };

  return { clerkMiddleware, createRouteMatcher };
});

import middleware, { config as mwConfig } from "@/middleware";
import {
  getRouteDisplayName,
  getSafeRedirectTarget,
  isAuthRoutePath,
  isPublicPagePath,
} from "@/lib/auth-redirect";

describe("auth-redirect helpers", () => {
  it("keeps safe internal targets and strips _rsc noise", () => {
    expect(getSafeRedirectTarget("/features")).toBe("/features");
    expect(getSafeRedirectTarget("/pricing?_rsc=1abc&plan=pro")).toBe(
      "/pricing?plan=pro",
    );
    expect(getSafeRedirectTarget("/app/calls/123#summary")).toBe(
      "/app/calls/123#summary",
    );
  });

  it.each([
    "",
    "features",
    "//evil.com",
    "/\\evil.com",
    "/..//evil.com",
    "/x/..//evil.com",
    "/x/..//SIGN-IN",
    "https://evil.com/phish",
    "javascript:alert(1)",
    "/features\nSet-Cookie: bad=1",
    "/sign-in",
    "/SIGN-IN",
    "/sign-up?redirect_url=/app",
    "/sso-callback",
  ])("rejects unsafe, dot-normalized, or loop target %s", (unsafe) => {
    expect(getSafeRedirectTarget(unsafe, "/app")).toBe("/app");
  });

  it("classifies public vs gated paths accurately (case & trailing slash safe)", () => {
    expect(isPublicPagePath("/")).toBe(true);
    expect(isPublicPagePath("/privacy")).toBe(true);
    expect(isPublicPagePath("/privacy/")).toBe(true);
    expect(isPublicPagePath("/TERMS")).toBe(true);
    expect(isPublicPagePath("/refund")).toBe(true);
    expect(isPublicPagePath("/share/example")).toBe(true);
    expect(isPublicPagePath("/sign-in")).toBe(true);
    expect(isPublicPagePath("/sign-in/sso-callback")).toBe(true);
    expect(isPublicPagePath("/sign-up")).toBe(true);
    expect(isPublicPagePath("/sso-callback")).toBe(true);
    expect(isPublicPagePath("/sign-in-admin")).toBe(false);

    for (const gated of [
      "/features",
      "/pricing",
      "/integrations",
      "/extension",
      "/demo",
      "/live",
      "/blog",
      "/partners",
      "/security",
      "/api-docs",
      "/vs/gong",
      "/app",
      "/dashboard",
      "/settings",
      "/billing",
    ]) {
      expect(isPublicPagePath(gated), gated).toBe(false);
    }

    expect(isAuthRoutePath("/sign-in")).toBe(true);
    expect(isAuthRoutePath("/SIGN-IN/sso-callback")).toBe(true);
    expect(isAuthRoutePath("/sso-callback")).toBe(true);
    expect(isAuthRoutePath("/features")).toBe(false);
  });

  it("returns friendly route labels", () => {
    expect(getRouteDisplayName("/features")).toBe("Features");
    expect(getRouteDisplayName("/pricing?plan=pro")).toBe("Pricing");
    expect(getRouteDisplayName("/demo")).toBe("Live Demo");
    expect(getRouteDisplayName("/unknown")).toBe("Gauge");
  });
});

describe("middleware Protected-First auth gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.userId = null;
    mockState.rateLimitResponse = null;
    mockState.throwOnAuth = null;
  });

  it("matcher excludes exact / and /api/webhooks/* while matching /features, /pricing, /api/auth/sync", () => {
    const apiPattern = new RegExp(`^${mwConfig.matcher[0]}$`);
    const pagePattern = new RegExp(`^${mwConfig.matcher[1]}$`);

    expect(pagePattern.test("/")).toBe(false);
    expect(pagePattern.test("/og.png")).toBe(false);
    expect(pagePattern.test("/gauge-extension-1.0.0.zip")).toBe(false);
    expect(pagePattern.test("/videos/gauge-hero-15s-loop.mp4")).toBe(false);
    expect(pagePattern.test("/api/webhooks/clerk")).toBe(false);
    expect(apiPattern.test("/api/webhooks/clerk")).toBe(false);
    expect(apiPattern.test("/api/health")).toBe(false);

    expect(pagePattern.test("/features")).toBe(true);
    expect(pagePattern.test("/pricing")).toBe(true);
    expect(pagePattern.test("/sign-in")).toBe(true);
    expect(apiPattern.test("/api/auth/sync")).toBe(true);
    expect(apiPattern.test("/api/pricing-preview")).toBe(true);
  });

  it.each([
    "/features",
    "/pricing",
    "/pricing?cycle=annual",
    "/integrations",
    "/extension",
    "/demo",
    "/live",
    "/blog",
    "/partners",
    "/security",
    "/api-docs",
    "/vs/gong",
    "/otter-alternative",
    "/app",
    "/dashboard",
    "/billing",
    "/settings",
    "/any-future-route",
  ])("redirects unauthenticated GET %s to /sign-in with redirect_url", async (path) => {
    const req = new NextRequest(`http://localhost:3000${path}`);
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toBe(
      `http://localhost:3000/sign-in?redirect_url=${encodeURIComponent(path)}`,
    );
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("strips _rsc query param from redirect_url on RSC navigation", async () => {
    const req = new NextRequest(
      "http://localhost:3000/features?_rsc=12345&tab=battlecards",
    );
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      `http://localhost:3000/sign-in?redirect_url=${encodeURIComponent("/features?tab=battlecards")}`,
    );
  });

  it.each([
    { header: "next-router-prefetch", value: "1" },
    { header: "purpose", value: "prefetch" },
    { header: "sec-purpose", value: "prefetch;prerender" },
  ])("returns 401 no-store for prefetch ($header) so 307 redirects are never cached", async ({ header, value }) => {
    const req = new NextRequest("http://localhost:3000/features?_rsc=abc", {
      headers: { [header]: value },
    });
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    "/",
    "/privacy",
    "/terms",
    "/refund",
    "/share/example",
    "/sign-in",
    "/sign-in/sso-callback",
    "/sign-up",
    "/sso-callback",
    "/api/health",
    "/api/leads",
    "/api/webhooks/clerk",
  ])("allows unauthenticated access to public path %s", async (path) => {
    const req = new NextRequest(`http://localhost:3000${path}`);
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });


  it("enforces rate limiting and rejects fake Bearer token on session-only /api/auth/sync", async () => {
    const req = new NextRequest("http://localhost:3000/api/auth/sync", {
      method: "POST",
      headers: { authorization: "Bearer cn_live_000000000000000000" },
    });
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(mockRateLimitMiddleware).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(401);
  });

  it("always enforces rateLimitMiddleware even with Bearer key on /api/v1/calls", async () => {
    mockState.rateLimitResponse = NextResponse.json(
      { error: "Rate limit exceeded" },
      { status: 429 },
    );
    const req = new NextRequest("http://localhost:3000/api/v1/calls", {
      headers: { authorization: "Bearer cn_live_000000000000000000" },
    });
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(mockRateLimitMiddleware).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(429);
  });

  it("rejects Bearer token on HTML pages (/features)", async () => {
    const req = new NextRequest("http://localhost:3000/features", {
      headers: { authorization: "Bearer cn_live_000000000000000000" },
    });
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(res.status).toBe(307);
  });

  it("returns 400 Bad request for MalformedURLError instead of 500", async () => {
    mockState.throwOnAuth = Object.assign(new Error("Malformed URL"), {
      name: "MalformedURLError",
    });
    const req = new NextRequest("http://localhost:3000/features");
    const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
    expect(res.status).toBe(400);
  });

  it.each(["/features", "/pricing", "/demo", "/app", "/api/auth/sync"])(
    "allows authenticated user through to %s with CSP",
    async (path) => {
      mockState.userId = "user_test_123";
      const req = new NextRequest(`http://localhost:3000${path}`);
      const res = await (middleware as (r: NextRequest) => Promise<Response>)(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBeTruthy();
    },
  );
});
