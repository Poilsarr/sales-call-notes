// @vitest-environment node
import { describe, expect, it } from "vitest";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import nextConfig from "../../next.config.mjs";

const legacyOrigin = "https://usegauge.vercel.app";
const authOrigin = "https://www.havegauge.in";

function getResponse(url: string) {
  return unstable_getResponseFromNextConfig({ url, nextConfig });
}

describe("legacy Gauge auth links", () => {
  it("keeps the recording destination when redirecting a legacy sign-in link", async () => {
    const target = "/app/record?liveSessionId=session%2B123&source=extension";
    const search = new URLSearchParams({ redirect_url: target });
    const response = await getResponse(`${legacyOrigin}/sign-in?${search}`);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${authOrigin}/sign-in?${search}`);
  });

  it.each(["/sign-up", "/extension/connect", "/app", "/app/record", "/app/calls", "/app/calls/call_example"])(
    "redirects the legacy %s entry with its query",
    async (pathname) => {
      const path = `${pathname}?liveSessionId=session123&source=extension`;
      const response = await getResponse(`${legacyOrigin}${path}`);

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(`${authOrigin}${path}`);
    },
  );

  it.each([
    `${legacyOrigin}/`,
    `${legacyOrigin}/api/v1/keys/exchange`,
    `${legacyOrigin}/api/integrations/google/callback?code=example`,
    `${legacyOrigin}/sign-in/sso-callback`,
    `${authOrigin}/sign-in`,
    "https://usegauge-vercel.app/sign-in",
    "http://localhost:3000/sign-in",
  ])("preserves existing routing for %s", async (url) => {
    const response = await getResponse(url);

    expect(response.headers.get("location")).toBeNull();
  });
});
