import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const INIT = readFileSync(join(process.cwd(), "src/app/sign-in/[[...sign-in]]/page.tsx"), "utf8");
const UP = readFileSync(join(process.cwd(), "src/app/sign-up/[[...sign-up]]/page.tsx"), "utf8");

describe("sign-in/sign-up Clerk load-timeout fallback (infinite-skeleton regression pin)", () => {
  it("sign-in defines CLERK_LOAD_TIMEOUT_MS = 10_000", () => {
    expect(INIT).toMatch(/CLERK_LOAD_TIMEOUT_MS = 10_000/);
  });

  it("sign-in sets timedOut after CLERK_LOAD_TIMEOUT_MS", () => {
    expect(INIT).toMatch(/setTimeout\(\(\) => setTimedOut\(true\), CLERK_LOAD_TIMEOUT_MS\)/);
  });

  it("sign-in cleans up the timeout with clearTimeout(timer)", () => {
    expect(INIT).toMatch(/clearTimeout\(timer\)/);
  });

  it("sign-in renders LoadTimeoutCard instead of PulseSkeleton when timedOut", () => {
    expect(INIT).toMatch(/timedOut\s*\?\s*<LoadTimeoutCard\s*\/>\s*:\s*<PulseSkeleton\s*\/>/);
  });

  it("sign-in timeout card has heading 'This is taking longer than usual'", () => {
    expect(INIT).toMatch(/This is taking longer than usual/);
  });

  it("sign-in timeout card uses role=\"alert\"", () => {
    expect(INIT).toMatch(/role="alert"/);
  });

  it("sign-in timeout card has Try again button that reloads the page", () => {
    expect(INIT).toMatch(/Try again/);
    expect(INIT).toMatch(/window\.location\.reload\(\)/);
  });

  it("sign-in timeout copy references 'load the sign-in form'", () => {
    expect(INIT).toMatch(/load the sign-in form/);
  });

  it("sign-in does not contain sign-up noun copy (copy-paste guard)", () => {
    expect(INIT).not.toContain("load the sign-up form");
  });

  it("sign-up defines CLERK_LOAD_TIMEOUT_MS = 10_000", () => {
    expect(UP).toMatch(/CLERK_LOAD_TIMEOUT_MS = 10_000/);
  });

  it("sign-up sets timedOut after CLERK_LOAD_TIMEOUT_MS", () => {
    expect(UP).toMatch(/setTimeout\(\(\) => setTimedOut\(true\), CLERK_LOAD_TIMEOUT_MS\)/);
  });

  it("sign-up cleans up the timeout with clearTimeout(timer)", () => {
    expect(UP).toMatch(/clearTimeout\(timer\)/);
  });

  it("sign-up renders LoadTimeoutCard instead of PulseSkeleton when timedOut", () => {
    expect(UP).toMatch(/timedOut\s*\?\s*<LoadTimeoutCard\s*\/>\s*:\s*<PulseSkeleton\s*\/>/);
  });

  it("sign-up timeout card has heading 'This is taking longer than usual'", () => {
    expect(UP).toMatch(/This is taking longer than usual/);
  });

  it("sign-up timeout card uses role=\"alert\"", () => {
    expect(UP).toMatch(/role="alert"/);
  });

  it("sign-up timeout card has Try again button that reloads the page", () => {
    expect(UP).toMatch(/Try again/);
    expect(UP).toMatch(/window\.location\.reload\(\)/);
  });

  it("sign-up timeout copy references 'load the sign-up form'", () => {
    expect(UP).toMatch(/load the sign-up form/);
  });

  it("sign-up does not contain sign-in noun copy (copy-paste guard)", () => {
    expect(UP).not.toContain("load the sign-in form");
  });
});
