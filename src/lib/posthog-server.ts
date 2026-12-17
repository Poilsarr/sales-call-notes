/**
 * Server-side PostHog capture for route handlers.
 *
 * The browser helper (src/lib/posthog.ts) is window-guarded — capture()
 * early-returns when `window` is undefined — so it can never fire from an
 * API route. This helper mirrors its payload shape but takes an explicit
 * `distinct_id` (the Clerk user id, which identifyPostHogUser() stitches
 * client-side events to) and needs no window/localStorage.
 *
 * Fire-and-forget by contract: never throws, never blocks the caller
 * beyond the fetch itself, and silently no-ops when no PostHog key is
 * configured (keyless CI / local dev). Never pass PII (emails, transcript
 * text, raw API keys) as properties — ids, counts, tiers and enums only.
 *
 * Browser CSP: server fetches are not subject to CSP; the client path
 * already allows the US ingest hosts in src/middleware.ts connect-src.
 */

export type ServerEventProperties = Record<
  string,
  string | number | boolean | null | undefined
>;

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const host = (process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com").replace(/\/$/, "");

export async function captureServerEvent(
  event: string,
  distinctId: string,
  properties: ServerEventProperties = {},
): Promise<void> {
  if (!key || !distinctId) return;
  try {
    await fetch(`${host}/capture/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        event,
        properties: {
          distinct_id: distinctId,
          $lib: "gauge-server",
          ...properties,
        },
      }),
    });
  } catch {
    // Analytics must never break the request path.
  }
}
