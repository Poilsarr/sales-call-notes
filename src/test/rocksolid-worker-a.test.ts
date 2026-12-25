import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveFinalizeCall } from "../../extension/shared.js";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

const MW = read("src/middleware.ts");
const BACKGROUND = read("extension/background.js");

describe("rocksolid Worker A: middleware public-API divergence", () => {
  it("marks anonymous-but-verified endpoints public so in-route checks run", () => {
    for (const route of [
      "/api/leads",
      "/api/slack/events",
      "/api/slack/commands",
      "/api/user/export/download",
      "/api/extension/download",
    ]) {
      expect(MW).toContain(`"${route}"`);
    }
  });

  it("preserves the pre-existing CSP media-src blob hunk", () => {
    expect(MW).toContain("media-src 'self' *.cloudfront.net https://*.public.blob.vercel-storage.com");
  });

  it("no longer matcher-excludes pricing-preview (middleware rate-limit applies)", () => {
    expect(MW).not.toContain("partners|pricing-preview");
    expect(MW).toContain('"/api/pricing-preview"');
  });

  it("protects /admin, /onboarding, /welcome, /features, /pricing, /live while keeping / and /privacy public", () => {
    const protectedBlock = MW.slice(MW.indexOf("const isProtectedRoute"), MW.indexOf("const isMarketingRoute"));
    expect(protectedBlock).toContain('"/admin(.*)"');
    expect(protectedBlock).toContain('"/onboarding(.*)"');
    expect(protectedBlock).toContain('"/welcome(.*)"');
    expect(protectedBlock).toContain('"/live(.*)"');
    expect(protectedBlock).toContain('"/features(.*)"');
    expect(protectedBlock).toContain('"/pricing(.*)"');
    expect(MW).toContain('"/live/:path*"');
    expect(MW).toContain('"/admin",');
    expect(MW).toContain('"/welcome/:path*"');
  });

  it("Bearer bypass only applies to /api/* requests", () => {
    expect(MW).toContain('req.nextUrl.pathname.startsWith("/api/")');
    expect(MW).toContain("bearerBypassesAuth");
  });
});

describe("rocksolid Worker A: extension auth-split + finalize contract", () => {
  it("background separates webSessionValid from apiKeyValid and never fabricates callId", () => {
    expect(BACKGROUND).toContain("webSessionValid");
    expect(BACKGROUND).toContain("networkError");
    expect(BACKGROUND).not.toContain("result?.callId || sessionId");
    expect(BACKGROUND).toContain("resolveFinalizeCall(result, origin)");
    expect(BACKGROUND).toContain("analysisAvailable");
  });

  it("resolveFinalizeCall honors real callId + analysisAvailable only", () => {
    expect(resolveFinalizeCall({ callId: "c1", analysisAvailable: true })).toEqual({
      callId: "c1",
      callUrl: expect.stringContaining("/app/calls/c1"),
      analysisAvailable: true,
    });
    expect(resolveFinalizeCall({ callId: "c1", analysisAvailable: false })).toMatchObject({
      callId: "c1",
      analysisAvailable: false,
    });
    // Legacy `id` field accepted when it is a real string id.
    expect(resolveFinalizeCall({ id: "c2", analysisAvailable: true })).toMatchObject({
      callId: "c2",
      analysisAvailable: true,
    });
    // Never fabricate a call id from the extension sessionId.
    expect(resolveFinalizeCall({ sessionId: "ext-meet-123", analysisAvailable: true })).toEqual({
      callId: null,
      callUrl: "",
      analysisAvailable: false,
    });
    expect(resolveFinalizeCall({ callId: "   " }).callId).toBeNull();
    expect(resolveFinalizeCall({ callId: 123 }).callId).toBeNull();
    expect(resolveFinalizeCall(null)).toEqual({ callId: null, callUrl: "", analysisAvailable: false });
  });
});

describe("rocksolid Worker A: calls search/pagination + P2 fixes", () => {
  const CALLS_PAGE = read("src/app/app/calls/page.tsx");
  const HISTORY = read("src/app/api/history/route.ts");

  it("calls page trusts server search (no client filename re-filter) and debounces", () => {
    expect(CALLS_PAGE).not.toContain(".toLowerCase().includes(query)");
    expect(CALLS_PAGE).toContain("setDebouncedQuery(searchQuery), 300");
    expect(CALLS_PAGE).toContain("take=25&skip=0");
    expect(CALLS_PAGE).toContain("Load more");
  });

  it("history route paginates with take/skip and reports hasMore/total", () => {
    expect(HISTORY).toContain("url.searchParams.get('take')");
    expect(HISTORY).toContain("url.searchParams.get('skip')");
    expect(HISTORY).toContain("hasMore: skip + normalized.length < total");
  });

  it("welcome page redirects signed-out visitors instead of spinning syncing", () => {
    const welcome = read("src/app/welcome/page.tsx");
    expect(welcome).toContain('encodeURIComponent("/welcome")');
  });

  it("settings profile href no longer points at nonexistent /user-profile", () => {
    const settings = read("src/app/settings/page.tsx");
    expect(settings).not.toContain('href="/user-profile"');
  });

  it("transcript-viewer download button has a real handler", () => {
    const viewer = read("src/components/transcript-viewer.tsx");
    expect(viewer).toContain("onClick={downloadTranscript}");
    expect(viewer).toContain('a.download = selectedSnippet');
  });
});
