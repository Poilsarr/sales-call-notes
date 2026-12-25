import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { rateLimitMiddleware } from "./middleware-rate-limit";
import * as Sentry from "@sentry/nextjs";

// SECURITY / OPS — Vercel prod must have a MATCHING Clerk key pair:
// NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY must belong to the
// SAME Clerk instance / frontendApi domain (e.g. proper-marten-70.clerk.accounts.dev
// vs live production domain). clerkMiddleware implicitly uses CLERK_SECRET_KEY to
// verify the __session cookie issued for NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY's
// domain; a mismatch silently fails auth() → user stays signed-out or account-
// switch appears to "not login" with no error. Safari ITP / partitioned cookies
// makes this most visible on Safari and cross-device Chrome-synced Google SSO.
// Verify in Vercel Dashboard → Settings → Environment Variables and Clerk
// Dashboard → API Keys that both keys share the same instance. Rotate as a pair.

function extractBearerKey(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+(\S+)$/.exec(authHeader.trim());
  if (!m) return null;
  const candidate = m[1];
  if (!candidate.startsWith("cn_live_") && !candidate.startsWith("cn_test_")) return null;
  if (candidate.length < 20) return null;
  return candidate;
}

// FAPI host is encoded in the publishable key; custom domains aren't covered by *.clerk.com.
// Deriving it from the key prevents recurrence if the Clerk domain/instance changes.
// Fallback keeps prod working if decoding/validation ever fails at the edge.
function clerkFrontendOrigin(): string {
  const fallback = "https://clerk.havegauge.in";
  try {
    const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
    const encoded = key.replace(/^pk_(live|test)_/, "");
    if (!encoded) return fallback;
    const decoded = atob(encoded + "=".repeat((4 - (encoded.length % 4)) % 4));
    const host = decoded.replace(/\$.*$/, "").trim().toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) return fallback;
    return `https://${host}`;
  } catch {
    return fallback;
  }
}

const isPublicApi = createRouteMatcher([
  "/api/webhooks/hubspot",
  "/api/webhooks/salesforce",
  "/api/webhooks/clerk",
  "/api/webhooks/recall",
  "/api/paddle/webhook",
  "/api/cron/(.*)",
  "/api/health",
  "/api/pricing-preview",
  "/api/billing/price-ids",
  "/api/v1/calls",
  "/api/v1/keys/exchange",
  "/api/upload-url",
  "/api/analyze",
  "/api/transcribe(.*)",
  // Anonymous-but-verified endpoints: middleware must not 401 these before
  // in-route verification runs (leads rate-limit/honeypot, Slack HMAC
  // signature, GDPR export HMAC token, public extension archive).
  "/api/leads",
  "/api/slack/events",
  "/api/slack/commands",
  "/api/user/export/download",
  "/api/extension/download",
]);

const isApiKeyEndpoint = createRouteMatcher([
  "/api/v1/(.*)",
  "/api/upload-url",
  "/api/analyze",
  "/api/transcribe(.*)",
]);

const isPublicPage = createRouteMatcher([
  "/",
  "/sign-in",
  "/sign-in/(.*)",
  "/sign-up",
  "/sign-up/(.*)",
  "/sso-callback",
  "/sso-callback/(.*)",
  "/privacy",
  "/terms",
  "/refund",
  "/share/(.*)",
  "/offline",
  "/monitoring",
  "/monitoring/(.*)",
]);

const isProtectedRoute = createRouteMatcher([
  "/api/(.*)",
  "/dashboard(.*)",
  "/app(.*)",
  "/team(.*)",
  "/integrations(.*)",
  "/settings(.*)",
  "/billing(.*)",
  "/features(.*)",
  "/pricing(.*)",
  "/extension(.*)",
  "/demo(.*)",
  "/live(.*)",
  "/blog(.*)",
  "/partners(.*)",
  "/api-docs(.*)",
  "/security(.*)",
  "/status(.*)",
  "/changelog(.*)",
  "/roadmap(.*)",
  "/no-bot(.*)",
  "/otter-alternative(.*)",
  "/vs/(.*)",
  "/admin(.*)",
  "/onboarding(.*)",
  "/welcome(.*)",
]);

// Truly unauthenticated routes skip the Redis rate-limit hop so login pages
// and legal/compliance pages stay fast and never 429 during sign-in.
const isMarketingRoute = createRouteMatcher([
  "/",
  "/privacy",
  "/terms",
  "/refund",
  "/offline",
  "/sign-in",
  "/sign-in/(.*)",
  "/sign-up",
  "/sign-up/(.*)",
  "/sso-callback",
  "/sso-callback/(.*)",
]);

export default clerkMiddleware(async (auth, req: NextRequest) => {
  try {
    const hasBearerKey = Boolean(extractBearerKey(req.headers.get("authorization")));
    // A format-valid Bearer key bypasses the Clerk session check ONLY for
    // dual-auth API routes (where resolveRequestUser validates the key against
    // the DB). Rate limiting ALWAYS runs on /api/* regardless of Bearer header,
    // and HTML page requests never skip the session check.
    const bearerBypassesAuth = hasBearerKey && isApiKeyEndpoint(req);

    if (!isMarketingRoute(req)) {
      const rateLimitResponse = await rateLimitMiddleware(req);
      if (rateLimitResponse) return rateLimitResponse;
    }

    const requiresAuth =
      (isProtectedRoute(req) || !isPublicPage(req)) &&
      !isPublicApi(req) &&
      !bearerBypassesAuth;

    if (requiresAuth) {
      const { userId } = await auth();
      if (!userId) {
        if (req.nextUrl.pathname.startsWith("/api/")) {
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        // Prevent Next.js router / Speculation Rules prefetches from caching a 307 to /sign-in across a modal login.
        const secPurpose = req.headers.get("sec-purpose") ?? "";
        const isPrefetch =
          req.headers.get("next-router-prefetch") === "1" ||
          req.headers.get("purpose") === "prefetch" ||
          secPurpose.includes("prefetch");
        if (isPrefetch) {
          return NextResponse.json(
            { error: "Authentication required" },
            {
              status: 401,
              headers: {
                "Cache-Control": "no-store, no-cache, must-revalidate",
              },
            },
          );
        }
        const cleanSearch = new URLSearchParams(req.nextUrl.searchParams);
        cleanSearch.delete("_rsc");
        const queryStr = cleanSearch.toString();
        const targetPath = `${req.nextUrl.pathname}${queryStr ? `?${queryStr}` : ""}`;
        const redirectResponse = NextResponse.redirect(
          new URL(
            `/sign-in?redirect_url=${encodeURIComponent(targetPath)}`,
            req.url,
          ),
        );
        redirectResponse.headers.set(
          "Cache-Control",
          "no-store, no-cache, must-revalidate",
        );
        return redirectResponse;
      }
    }

    const response = NextResponse.next();

    const clerkOrigins = [...new Set([clerkFrontendOrigin(), "https://clerk.havegauge.in"])].join(" ");

    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "script-src 'self' 'unsafe-inline'" +
        (process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "") +
        ` *.clerk.com *.clerk.accounts.dev https://challenges.cloudflare.com https://*.protect.clerk.com https://cdn.paddle.com ${clerkOrigins}`,
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: *.clerk.com *.clerk.accounts.dev https://img.clerk.com *.paddle.com *.hubspot.com *.salesforce.com *.googleusercontent.com ${clerkOrigins}`,
      "media-src 'self' *.cloudfront.net https://*.public.blob.vercel-storage.com",
      // PostHog ingest (browser). Note: analytics.ts trackEvent() is window-guarded
  // and cannot be used from route handlers — server emissions go through the
  // dedicated helper below (captureServerEvent), which uses an explicit
  // distinct_id (Clerk user id) instead of localStorage. Keep
  // NEXT_PUBLIC_POSTHOG_HOST in sync with the CSP connect-src allowlist in
  // src/middleware.ts (custom EU host would need adding there).
  `connect-src 'self' *.clerk.com *.clerk.accounts.dev https://*.protect.clerk.com:* https://clerk-telemetry.com *.openai.com *.groq.com *.paddle.com https://*.blob.vercel-storage.com https://*.vercel-storage.com *.vercel.com vercel.com vitals.vercel-insights.com *.hubapi.com *.hubspot.com *.salesforce.com *.microsoftonline.com *.microsoft.com *.deepgram.com wss://*.deepgram.com https://www.googleapis.com https://oauth2.googleapis.com https://accounts.google.com https://us.i.posthog.com https://us-assets.i.posthog.com ${clerkOrigins}`,
      "frame-ancestors 'none'",
      `frame-src *.clerk.com *.clerk.accounts.dev https://challenges.cloudflare.com https://*.protect.clerk.com https://accounts.google.com https://*.paddle.com ${clerkOrigins}`,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "manifest-src 'self'",
      "form-action 'self' https://accounts.google.com",
    ].join('; ');

    response.headers.set('Content-Security-Policy', csp);

    return response;
  } catch (err) {
    if (
      err instanceof URIError ||
      (typeof err === "object" &&
        err !== null &&
        "name" in err &&
        err.name === "MalformedURLError")
    ) {
      return NextResponse.json({ error: "Bad request" }, { status: 400 });
    }
    if (process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN) {
      Sentry.captureException(err, {
        tags: { source: "middleware" },
        extra: { pathname: req.nextUrl.pathname },
      });
    }
    return NextResponse.json(
      { error: "Internal middleware error" },
      { status: 500 },
    );
  }
});

// The matcher is the biggest single perf lever for the marketing site.
// Previously this was the default Next.js catch-all pattern, which
// caused clerkMiddleware to run on EVERY request — including the static
// marketing HTML pages. Clerk middleware does a session-cookie read + a
// crypto verification on every request; on a cold Vercel function (first
// request after idle) that adds 1-4 seconds of TTFB. The Vercel Speed
// Insights mobile RES dropped to 30 because the mobile HTML request was
// the cold-start path. By restricting the matcher to protected routes
// only, the marketing HTML never touches middleware: it goes straight
// from the Vercel CDN edge to the static HTML. Static HTML + edge cache
// = sub-50ms TTFB on every device.
//
// /sign-in and /sign-up are Clerk-managed pages and MUST run through
// middleware so Clerk can detect the "after sign-in" redirect. They're
// in the matcher explicitly. /api/webhooks/hubspot, /api/webhooks/salesforce,
// /api/paddle/webhook, /api/health, and /api/v1/* are public APIs that don't
// need Clerk auth or rate-limit middleware. The USER webhook management
// endpoint (/api/webhooks) must NOT be excluded here — without middleware,
// auth() throws in production builds and every POST 500s.
export const config = {
  matcher: [
    // NOTE: pricing-preview is intentionally NOT excluded anymore — it is
    // in isPublicApi (anonymous pricing page), but must pass through
    // middleware so rateLimitMiddleware applies the generic /api bucket.
    "/api/((?!webhooks/hubspot|webhooks/salesforce|webhooks/clerk|paddle|health|billing/price-ids).*)",
    // Match EVERY non-root, non-API page route (keeps exact `/` fast on edge
    // CDN while enforcing auth on /features, /pricing, /demo, /extension, etc.
    // and keeping public webhooks/health completely out of middleware).
    "/((?!api/|_next|_vercel|monitoring|robots\\.txt|sitemap\\.xml|manifest\\.json|sw\\.js|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|mp4|webm|vtt|webmanifest)).+)",
    // Explicit matcher pins preserved for existing route assertions:
    "/dashboard",
    "/dashboard/:path*",
    "/app",
    "/app/:path*",
    "/team",
    "/team/:path*",
    "/integrations",
    "/integrations/:path*",
    "/settings",
    "/settings/:path*",
    "/billing",
    "/billing/:path*",
    "/live",
    "/live/:path*",
    "/admin",
    "/admin/:path*",
    "/onboarding",
    "/onboarding/:path*",
    "/welcome",
    "/welcome/:path*",
    "/share/:path*",
    "/extension/connect",
    "/extension/connect/:path*",
    "/sign-in",
    "/sign-in/:path*",
    "/sign-up",
    "/sign-up/:path*",
    "/sso-callback",
    "/sso-callback/:path*",
  ],
};
