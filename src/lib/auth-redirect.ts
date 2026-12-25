/**
 * Shared safe redirect and route-gating helpers for Clerk authentication.
 * Used by middleware, sign-in/sign-up pages, and the client AuthGateProvider.
 */

export const PUBLIC_PAGE_PATHS = [
  "/",
  "/privacy",
  "/terms",
  "/refund",
  "/offline",
] as const;

export const AUTH_ROUTE_PREFIXES = [
  "/sign-in",
  "/sign-up",
  "/sso-callback",
] as const;

const ROUTE_LABELS: Array<{ prefix: string; label: string }> = [
  { prefix: "/features", label: "Features" },
  { prefix: "/pricing", label: "Pricing" },
  { prefix: "/integrations", label: "Integrations" },
  { prefix: "/extension", label: "Chrome Extension" },
  { prefix: "/demo", label: "Live Demo" },
  { prefix: "/live", label: "Live Transcription" },
  { prefix: "/blog", label: "Blog" },
  { prefix: "/partners", label: "Partners" },
  { prefix: "/security", label: "Security" },
  { prefix: "/api-docs", label: "API Documentation" },
  { prefix: "/changelog", label: "Changelog" },
  { prefix: "/roadmap", label: "Roadmap" },
  { prefix: "/status", label: "System Status" },
  { prefix: "/refund", label: "Refund Policy" },
  { prefix: "/no-bot", label: "Zero-Bot Capture" },
  { prefix: "/otter-alternative", label: "Otter.ai Alternative" },
  { prefix: "/vs/", label: "Comparison" },
  { prefix: "/share/", label: "Shared Call" },
  { prefix: "/dashboard", label: "Analytics Dashboard" },
  { prefix: "/app/intelligence", label: "Competitive Intelligence" },
  { prefix: "/app/record", label: "Call Recorder" },
  { prefix: "/app", label: "Dashboard" },
  { prefix: "/team", label: "Team" },
  { prefix: "/settings", label: "Settings" },
  { prefix: "/billing", label: "Billing" },
  { prefix: "/onboarding", label: "Onboarding" },
  { prefix: "/admin", label: "Admin" },
];

function normalizePathname(pathname: string): string {
  const lower = pathname.toLowerCase();
  return lower.length > 1 ? lower.replace(/\/+$/, "") : lower;
}

/**
 * Validate and normalize an internal redirect target.
 * Rejects protocol-relative URLs (including after WHATWG dot-segment
 * resolution like `/..//evil.com`), external origins, backslash tricks,
 * control characters, and auth-page loops. Strips `_rsc` query noise.
 */
export function getSafeRedirectTarget(
  raw: string | null | undefined,
  fallback = "/app",
): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return fallback;
  if (trimmed.includes("://") || trimmed.includes("\\")) return fallback;

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return fallback;
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (parsed.origin !== "http://localhost") return fallback;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return fallback;
    }

    parsed.searchParams.delete("_rsc");
    const clean = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!clean.startsWith("/") || clean.startsWith("//")) return fallback;

    if (isAuthRoutePath(parsed.pathname)) {
      return fallback;
    }
    return clean || fallback;
  } catch {
    return fallback;
  }
}

export function isAuthRoutePath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return AUTH_ROUTE_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

export function isPublicPagePath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  if (isAuthRoutePath(normalized)) return true;
  if (/^\/share\/[^/]+$/.test(normalized)) return true;
  return (PUBLIC_PAGE_PATHS as readonly string[]).includes(normalized);
}

export function getRouteDisplayName(path: string): string {
  const cleanPath = normalizePathname(path.split("?")[0].split("#")[0]);
  for (const entry of ROUTE_LABELS) {
    if (
      cleanPath === entry.prefix ||
      cleanPath.startsWith(`${entry.prefix}/`) ||
      (entry.prefix.endsWith("/") && cleanPath.startsWith(entry.prefix))
    ) {
      return entry.label;
    }
  }
  return "Gauge";
}
