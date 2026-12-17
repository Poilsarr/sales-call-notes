import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const ORIGINAL_ENV = { ...process.env };

async function loadModule() {
  vi.resetModules();
  return import("@/lib/posthog-server");
}

describe("captureServerEvent", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test_key";
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  it("posts event with explicit distinct_id and $lib gauge-server", async () => {
    const { captureServerEvent } = await loadModule();
    await captureServerEvent("signup_completed", "user_clerk123", { plan: "free" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://us.i.posthog.com/capture/");
    const body = JSON.parse(init.body);
    expect(body.api_key).toBe("phc_test_key");
    expect(body.event).toBe("signup_completed");
    expect(body.properties.distinct_id).toBe("user_clerk123");
    expect(body.properties.$lib).toBe("gauge-server");
    expect(body.properties.plan).toBe("free");
  });

  it("honors NEXT_PUBLIC_POSTHOG_HOST", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://eu.i.posthog.com/";
    const { captureServerEvent } = await loadModule();
    await captureServerEvent("analysis_success", "user_x", {});
    expect(fetchMock.mock.calls[0][0]).toBe("https://eu.i.posthog.com/capture/");
  });

  it("no-ops without a key", async () => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    const { captureServerEvent } = await loadModule();
    await captureServerEvent("signup_completed", "user_x", {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("no-ops without a distinct_id", async () => {
    const { captureServerEvent } = await loadModule();
    await captureServerEvent("signup_completed", "", {});
    await captureServerEvent("signup_completed", null as unknown as string, {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("swallows fetch failures (never throws)", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    const { captureServerEvent } = await loadModule();
    await expect(
      captureServerEvent("analysis_failure", "user_x", { stage: "transcription" }),
    ).resolves.toBeUndefined();
  });
});
