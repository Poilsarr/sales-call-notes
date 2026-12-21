import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MW = readFileSync(join(process.cwd(), "src/middleware.ts"), "utf8");

describe("middleware CSP allows Clerk bot-protection origins (CAPTCHA regression pin)", () => {
  it("script-src allows Cloudflare Turnstile (challenges.cloudflare.com)", () => {
    expect(MW).toMatch(/script-src[\s\S]*?https:\/\/challenges\.cloudflare\.com/);
  });

  it("script-src allows Clerk abuse/fraud protection (*.protect.clerk.com)", () => {
    expect(MW).toMatch(/script-src[\s\S]*?https:\/\/\*\.protect\.clerk\.com/);
  });

  it("frame-src allows the Turnstile iframe (challenges.cloudflare.com)", () => {
    expect(MW).toMatch(/frame-src[^"]*https:\/\/challenges\.cloudflare\.com/);
  });

  it("frame-src allows Clerk protection iframes (*.protect.clerk.com)", () => {
    expect(MW).toMatch(/frame-src[^"]*https:\/\/\*\.protect\.clerk\.com/);
  });

  it("connect-src allows Clerk protection origins (*.protect.clerk.com)", () => {
    expect(MW).toMatch(/connect-src[^"]*https:\/\/\*\.protect\.clerk\.com/);
  });

  it("connect-src allows Clerk protection probes on any port (*.protect.clerk.com:*)", () => {
    // ClerkJS bot-detection probes hit <inst>.client.protect.clerk.com on
    // alternate ports (8443/18443/2082/992); a portless host-source only
    // allows the default https port, so those fetches were CSP-blocked.
    expect(MW).toMatch(/connect-src[^"]*https:\/\/\*\.protect\.clerk\.com:\*/);
  });

  it("img-src allows Clerk-hosted images (img.clerk.com)", () => {
    expect(MW).toMatch(/img-src[^"]*https:\/\/img\.clerk\.com/);
  });

  it("worker-src allows Clerk's blob: Web Worker (session management)", () => {
    expect(MW).toMatch(/worker-src 'self' blob:/);
  });
});

describe("middleware CSP allows Clerk custom-domain FAPI origin (sign-in skeleton regression pin)", () => {
  it("derives the Clerk frontend origin (clerkFrontendOrigin helper present)", () => {
    expect(MW).toMatch(/clerkFrontendOrigin/);
  });

  it("falls back to the Clerk custom-domain FAPI host (clerk.havegauge.in)", () => {
    expect(MW).toMatch(/https:\/\/clerk\.havegauge\.in/);
  });

  it("script-src directive contains clerkOrigins", () => {
    expect(MW).toMatch(/script-src[\s\S]{0,300}?clerkOrigins/);
  });

  it("img-src directive contains clerkOrigins", () => {
    expect(MW).toMatch(/img-src[^"]*clerkOrigins/);
  });

  it("connect-src directive contains clerkOrigins", () => {
    expect(MW).toMatch(/connect-src[^"]*clerkOrigins/);
  });

  it("frame-src directive contains clerkOrigins", () => {
    expect(MW).toMatch(/frame-src[^"]*clerkOrigins/);
  });
});
