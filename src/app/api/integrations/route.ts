import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";

import prisma from "@/lib/prisma";
import { getUserByClerkId } from "@/lib/get-user";
import { requireRole } from "@/lib/rbac";
import { getSecret } from "@/lib/secrets";
import { getAppUrl } from "@/lib/app-url";
import { logAuditAction } from "@/lib/audit-logger";
import {
  getDevSandboxCredentials,
  isDevSandboxEnabled,
  type SandboxProvider,
} from "@/lib/integrations/dev-sandbox";
import { decryptConfig, encryptConfig } from "@/lib/integrations/config-crypto";
import { checkRateLimit } from "@/lib/rate-limit";
import { checkFeatureAccess } from "@/lib/entitlements";
import type { FeatureId } from "@/lib/plans";
import { TEAMS_SCOPES } from "@/lib/integrations/teams-scopes";

type SupportedProvider = "hubspot" | "salesforce" | "teams" | "slack" | "google_calendar";

type IntegrationStatus = {
  connected: boolean;
  enabled: boolean;
  syncedAt: string | null;
  configured: boolean;
  sandbox: boolean;
};

// GET /api/integrations response shape (no `action`):
// { integrations: Record<SupportedProvider, { connected, enabled, syncedAt, configured, sandbox }>, configuredProviders: Record<SupportedProvider, boolean> }
type IntegrationsResponse = {
  integrations: Record<SupportedProvider, IntegrationStatus>;
  configuredProviders: Record<SupportedProvider, boolean>;
};

const SUPPORTED_PROVIDERS: SupportedProvider[] = ["hubspot", "salesforce", "teams", "slack", "google_calendar"];

function isProviderConfigured(provider: SupportedProvider): boolean {
  if (isDevSandboxEnabled()) {
    return true;
  }
  if (provider === "hubspot") {
    return Boolean(getSecret("HUBSPOT_CLIENT_ID") && getSecret("HUBSPOT_CLIENT_SECRET"));
  }
  if (provider === "salesforce") {
    // PKCE public client: the connected app runs with "Require Secret for
    // Web Server Flow" unchecked, so only the client ID marks it configured.
    // (Demanding a secret here disabled the Connect button while the
    // auth-url guard — correctly — only needs the client ID.)
    return Boolean(getSecret("SALESFORCE_CLIENT_ID"));
  }
  if (provider === "slack") {
    return Boolean(getSecret("SLACK_CLIENT_ID") && getSecret("SLACK_CLIENT_SECRET"));
  }
  if (provider === "google_calendar") {
    return Boolean(getSecret("GOOGLE_CLIENT_ID") && getSecret("GOOGLE_CLIENT_SECRET"));
  }
  return Boolean(
    (getSecret("TEAMS_CLIENT_ID") || getSecret("MICROSOFT_CLIENT_ID")) &&
    (getSecret("TEAMS_CLIENT_SECRET") || getSecret("MICROSOFT_CLIENT_SECRET")),
  );
}

const HUBSPOT_SCOPES = [
  "crm.objects.contacts.read",
  "crm.objects.contacts.write",
  "crm.objects.deals.read",
  "crm.objects.deals.write",
  "crm.objects.notes.write",
];

const SALESFORCE_SCOPES = ["api", "refresh_token", "offline_access"];

const SLACK_SCOPES = [
  "chat:write",
  "chat:write.public",
  "users:read",
  "commands",
  "im:write",
];

function isSupportedProvider(value: string | null): value is SupportedProvider {
  return value === "hubspot" || value === "salesforce" || value === "teams" || value === "slack" || value === "google_calendar";
}

// Plan features gating OAuth connect initiation per provider (plans.ts).
// google_calendar/linkedin/x have no feature key and are not gated here.
const PROVIDER_FEATURE: Partial<Record<SupportedProvider, FeatureId>> = {
  hubspot: "crm_sync_hubspot",
  salesforce: "crm_sync_salesforce",
  teams: "crm_sync_teams",
  slack: "slack_integration",
};

function getRedirectUri(reqOrigin?: string | null) {
  return `${getAppUrl(reqOrigin)}/integrations`;
}

function generateNonce(): string {
  return crypto.randomBytes(16).toString("hex");
}

// RFC 7636 S256 PKCE helpers (Salesforce; docs/INTEGRATIONS.md).
// Verifier: 64 base64url chars from 48 crypto-random bytes (within the
// spec's 43-128 char range). Challenge: base64url(SHA-256(verifier)).
function generatePkceVerifier(): string {
  return crypto.randomBytes(48).toString("base64url");
}

function generatePkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Stores the OAuth nonce in an httpOnly cookie. When a PKCE verifier is
 * supplied (salesforce), it is stored alongside the nonce as
 * `<nonce>:<verifier>` — both halves are crypto-random and contain no
 * colons, so the split is unambiguous.
 */
async function setOAuthCookie(provider: string, nonce: string, verifier?: string) {
  const cookieStore = await cookies();
  cookieStore.set(`oauth_${provider}`, verifier ? `${nonce}:${verifier}` : nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 300,
  });
}

/**
 * Validates the stored nonce and returns the PKCE verifier bound to it.
 * Returns `null` when the nonce is missing/mismatched, `""` for providers
 * without PKCE (legacy plain-nonce cookie), or the verifier string.
 * The cookie is consumed (deleted) on success.
 */
async function validateOAuthCookie(provider: string, nonce: string): Promise<string | null> {
  try {
    const cookieStore = await cookies();
    const stored = cookieStore.get(`oauth_${provider}`);
    if (!stored) return null;
    const [storedNonce, verifier] = stored.value.split(":");
    if (storedNonce !== nonce) return null;
    cookieStore.delete(`oauth_${provider}`);
    return verifier ?? "";
  } catch {
    return null;
  }
}

function getSalesforceAuthBase() {
  return (getSecret("SALESFORCE_AUTH_URL") || "https://login.salesforce.com").replace(/\/$/, "");
}

function getMicrosoftTenant() {
  return getSecret("MICROSOFT_TENANT_ID") || getSecret("TEAMS_TENANT_ID") || "common";
}

async function getCurrentUser() {
  const { userId } = await auth();
  if (!userId) {
    return null;
  }

  return getUserByClerkId(userId);
}

async function ensureTeamId(user: { id: string; email: string; name: string | null; teamId: string | null }) {
  if (user.teamId) {
    return user.teamId;
  }

  const team = await prisma.team.create({
    data: {
      name: `${user.name ?? user.email}'s Team`,
      slug: `team-${user.id}`,
      ownerId: user.id,
    },
  });

  await prisma.user.update({
    where: { id: user.id },
    data: {
      teamId: team.id,
      teamRole: "ADMIN",
    },
  });

  return team.id;
}

function serializeStatuses(
  records: Array<{ provider: string; enabled: boolean; syncedAt: Date | null; config: string | null }>,
): Record<SupportedProvider, IntegrationStatus> {
  return SUPPORTED_PROVIDERS.reduce(
    (acc, provider) => {
      const record = records.find((item) => item.provider === provider);
      let hasAccessToken = false;

      // Stored config may be legacy plaintext or a `v1:` encrypted envelope.
      // Decrypt server-side only to determine connection state — the raw
      // config (and any tokens in it) never leaves this function.
      const rawConfig = decryptConfig(record?.config ?? null);
      if (rawConfig) {
        try {
          const parsed = JSON.parse(rawConfig) as { accessToken?: string };
          hasAccessToken = Boolean(parsed.accessToken);
        } catch {
          hasAccessToken = false;
        }
      }

      acc[provider] = {
        connected: Boolean(record?.enabled && hasAccessToken),
        enabled: Boolean(record?.enabled),
        syncedAt: record?.syncedAt?.toISOString() ?? null,
        configured: isProviderConfigured(provider),
        sandbox: isDevSandboxEnabled(),
      };
      return acc;
    },
    {} as Record<SupportedProvider, IntegrationStatus>,
  );
}

async function buildHubSpotAuthUrl(reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("hubspot");
  const clientId = sandbox?.clientId || getSecret("HUBSPOT_CLIENT_ID");
  if (!clientId) {
    throw new Error("Missing HUBSPOT_CLIENT_ID");
  }

  const nonce = generateNonce();
  await setOAuthCookie("hubspot", nonce);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(reqOrigin),
    scope: HUBSPOT_SCOPES.join(" "),
    response_type: "code",
    state: `hubspot:${nonce}`,
  });

  return `https://app.hubspot.com/oauth/authorize?${params.toString()}`;
}

async function buildSalesforceAuthUrl(reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("salesforce");
  const clientId = sandbox?.clientId || getSecret("SALESFORCE_CLIENT_ID");
  if (!clientId) {
    throw new Error("Missing SALESFORCE_CLIENT_ID");
  }

  const nonce = generateNonce();
  const verifier = generatePkceVerifier();
  await setOAuthCookie("salesforce", nonce, verifier);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(reqOrigin),
    response_type: "code",
    scope: SALESFORCE_SCOPES.join(" "),
    state: `salesforce:${nonce}`,
    code_challenge: generatePkceChallenge(verifier),
    code_challenge_method: "S256",
  });

  return `${getSalesforceAuthBase()}/services/oauth2/authorize?${params.toString()}`;
}

async function buildSlackAuthUrl(reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("slack");
  const clientId = sandbox?.clientId || getSecret("SLACK_CLIENT_ID");
  if (!clientId) {
    throw new Error("Missing SLACK_CLIENT_ID");
  }

  const nonce = generateNonce();
  await setOAuthCookie("slack", nonce);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getSlackRedirectUri(reqOrigin),
    scope: SLACK_SCOPES.join(","),
    state: `slack:${nonce}`,
  });

  return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
}

function getSlackRedirectUri(reqOrigin?: string | null) {
  const override = getSecret("SLACK_REDIRECT_URI");
  if (override) return override;
  return `${getAppUrl(reqOrigin)}/api/integrations/slack/callback`;
}

async function buildTeamsAuthUrl(reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("teams");
  const clientId = sandbox?.clientId || (getSecret("TEAMS_CLIENT_ID") || getSecret("MICROSOFT_CLIENT_ID"));
  if (!clientId) {
    throw new Error("Missing TEAMS_CLIENT_ID or MICROSOFT_CLIENT_ID");
  }

  const nonce = generateNonce();
  await setOAuthCookie("teams", nonce);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(reqOrigin),
    response_type: "code",
    response_mode: "query",
    scope: TEAMS_SCOPES.join(" "),
    state: `teams:${nonce}`,
  });

  return `https://login.microsoftonline.com/${getMicrosoftTenant()}/oauth2/v2.0/authorize?${params.toString()}`;
}

async function exchangeHubSpotCode(code: string, reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("hubspot");
  const clientId = sandbox?.clientId || getSecret("HUBSPOT_CLIENT_ID");
  const clientSecret = sandbox?.clientSecret || getSecret("HUBSPOT_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    throw new Error("Missing HubSpot OAuth credentials");
  }

  if (sandbox) {
    return buildSandboxTokenResponse("hubspot", code);
  }

  const response = await fetch("https://api.hubapi.com/oauth/v1/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: getRedirectUri(reqOrigin),
      code,
    }),
  });

  if (!response.ok) {
    throw new Error(`HubSpot token exchange failed`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null,
    scope: data.scope ?? HUBSPOT_SCOPES.join(" "),
    tokenType: data.token_type ?? "Bearer",
  };
}

async function exchangeSalesforceCode(code: string, verifier?: string, reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("salesforce");
  const clientId = sandbox?.clientId || getSecret("SALESFORCE_CLIENT_ID");
  if (!clientId) {
    throw new Error("Missing Salesforce OAuth credentials");
  }

  if (sandbox) {
    return buildSandboxTokenResponse("salesforce", code);
  }

  // PKCE S256 (docs/INTEGRATIONS.md): the connected app is a *public client*
  // — "Require Secret for Web Server Flow" is unchecked and PKCE replaces the
  // secret. Sending client_secret would be wrong for that setup, so the token
  // request carries only the code_verifier as proof of possession.
  if (!verifier) {
    throw new Error("Missing PKCE verifier for Salesforce OAuth");
  }

  const response = await fetch(`${getSalesforceAuthBase()}/services/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: getRedirectUri(reqOrigin),
      code,
      code_verifier: verifier,
    }),
  });

  if (!response.ok) {
    throw new Error(`Salesforce token exchange failed`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    instance_url?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    instanceUrl: data.instance_url ?? null,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null,
    scope: data.scope ?? SALESFORCE_SCOPES.join(" "),
    tokenType: data.token_type ?? "Bearer",
  };
}

async function exchangeTeamsCode(code: string, reqOrigin?: string | null) {
  const sandbox = getDevSandboxCredentials("teams");
  const clientId = sandbox?.clientId || (getSecret("TEAMS_CLIENT_ID") || getSecret("MICROSOFT_CLIENT_ID"));
  const clientSecret = sandbox?.clientSecret || (getSecret("TEAMS_CLIENT_SECRET") || getSecret("MICROSOFT_CLIENT_SECRET"));
  if (!clientId || !clientSecret) {
    throw new Error("Missing Microsoft Teams OAuth credentials");
  }

  if (sandbox) {
    return buildSandboxTokenResponse("teams", code);
  }

  const response = await fetch(
    `https://login.microsoftonline.com/${getMicrosoftTenant()}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: getRedirectUri(reqOrigin),
        code,
        grant_type: "authorization_code",
        scope: TEAMS_SCOPES.join(" "),
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`Microsoft Teams token exchange failed`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null,
    scope: data.scope ?? TEAMS_SCOPES.join(" "),
    tokenType: data.token_type ?? "Bearer",
  };
}

function buildSandboxTokenResponse(
  provider: SandboxProvider,
  code: string,
): Record<string, string | null> {
  const expiresIn = 60 * 60 * 24;
  return {
    accessToken: `dev-${provider}-access-token:${code}`,
    refreshToken: `dev-${provider}-refresh-token`,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    scope: getDevSandboxCredentials(provider)?.scope.join(" ") ?? null,
    tokenType: "Bearer",
    instanceUrl: provider === "salesforce" ? "https://example.my.salesforce.com" : null,
  };
}

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (user.teamId) {
      const { allowed } = await requireRole(user.clerkId, user.teamId, "MEMBER");
      if (!allowed) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const action = req.nextUrl.searchParams.get("action");
    const providerParam = req.nextUrl.searchParams.get("provider");

    if (action === "auth-url") {
      if (!isSupportedProvider(providerParam)) {
        return NextResponse.json({ error: "Unsupported provider" }, { status: 400 });
      }

      const reqOrigin = req.nextUrl.origin;
      // Plan gate on connect initiation (hubspot/salesforce/teams/slack).
      // Dev-sandbox mode bypasses the gate, mirroring how it bypasses the
      // "configured" checks below (demo/local fake credentials).
      const requiredFeature = PROVIDER_FEATURE[providerParam];
      if (requiredFeature && !isDevSandboxEnabled()) {
        const gate = await checkFeatureAccess(user.clerkId, requiredFeature);
        if (!gate.allowed) {
          return NextResponse.json(
            {
              error: `${providerParam} integration requires ${gate.reason ?? "a paid plan"}`,
              upgradeUrl: gate.upgradeUrl ?? "/pricing",
              plan: gate.plan,
            },
            { status: 403 },
          );
        }
      }
      // Guard: never start an OAuth flow when the minimal OAuth credential
      // for that provider is missing. This prevents a 500 throw leaking as
      // an unhandled exception, while staying permissive enough for PKCE
      // providers (Salesforce) that only need a clientId for the authorize step.
      const isAuthUrlConfigured = (() => {
        if (isDevSandboxEnabled()) return true;
        if (providerParam === "hubspot") return Boolean(getSecret("HUBSPOT_CLIENT_ID"));
        if (providerParam === "salesforce") return Boolean(getSecret("SALESFORCE_CLIENT_ID"));
        if (providerParam === "slack") return Boolean(getSecret("SLACK_CLIENT_ID"));
        if (providerParam === "google_calendar")
          return Boolean(getSecret("GOOGLE_CLIENT_ID") && getSecret("GOOGLE_CLIENT_SECRET"));
        return Boolean(
          (getSecret("TEAMS_CLIENT_ID") || getSecret("MICROSOFT_CLIENT_ID")),
        );
      })();
      if (!isAuthUrlConfigured) {
        return NextResponse.json(
          { error: `${providerParam} OAuth is not configured` },
          { status: 400 },
        );
      }
      let authUrl: string;
      if (providerParam === "hubspot") {
        authUrl = await buildHubSpotAuthUrl(reqOrigin);
      } else if (providerParam === "salesforce") {
        authUrl = await buildSalesforceAuthUrl(reqOrigin);
      } else if (providerParam === "slack") {
        authUrl = await buildSlackAuthUrl(reqOrigin);
      } else if (providerParam === "google_calendar") {
        // Return a relative URL so the browser stays on the host it already
        // trusts, regardless of NEXT_PUBLIC_APP_URL staleness. The connect
        // handler itself resolves the absolute Google redirect_uri via getAppUrl().
        authUrl = "/api/integrations/google/connect";
      } else {
        authUrl = await buildTeamsAuthUrl(reqOrigin);
      }

      return NextResponse.json({ authUrl });
    }

    const records = user.teamId
      ? await prisma.integration.findMany({
          where: {
            teamId: user.teamId,
            provider: { in: SUPPORTED_PROVIDERS },
          },
        })
      : [];

    const configuredProviders = SUPPORTED_PROVIDERS.reduce(
      (acc, provider) => {
        acc[provider] = isProviderConfigured(provider);
        return acc;
      },
      {} as Record<SupportedProvider, boolean>,
    );

    const response: IntegrationsResponse = {
      integrations: serializeStatuses(records),
      configuredProviders,
    };

    return NextResponse.json(response);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load integrations" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rl = await checkRateLimit(`oauth:${user.id}`, "oauth");
    if (!rl.success) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const { provider, code, state: rawState } = (await req.json()) as {
      provider?: string;
      code?: string;
      state?: string;
    };

    if (!provider || !code || !isSupportedProvider(provider)) {
      return NextResponse.json({ error: "provider and code are required" }, { status: 400 });
    }

    const [stateProvider, nonce] = (rawState ?? "").split(":");
    const verifier = await validateOAuthCookie(provider, nonce);
    // A salesforce nonce must be bound to a PKCE verifier — a legacy
    // nonce-only cookie (pre-PKCE build) cannot prove possession of the
    // authorization code and is rejected.
    if (stateProvider !== provider || verifier === null || (provider === "salesforce" && verifier === "")) {
      return NextResponse.json({ error: "Invalid OAuth state" }, { status: 403 });
    }

    if (provider === "slack") {
      return NextResponse.json({ error: "Use /api/integrations/slack/callback for Slack" }, { status: 400 });
    }
    if (provider === "google_calendar") {
      return NextResponse.json({ error: "Use /api/integrations/google/callback for Google Calendar" }, { status: 400 });
    }

    const requiredFeature = PROVIDER_FEATURE[provider];
    if (requiredFeature && !isDevSandboxEnabled()) {
      const gate = await checkFeatureAccess(user.clerkId, requiredFeature);
      if (!gate.allowed) {
        return NextResponse.json(
          { error: gate.reason ?? "Integration requires a paid plan", upgradeUrl: gate.upgradeUrl },
          { status: 403 },
        );
      }
    }

    const teamId = await ensureTeamId(user);

    const { allowed } = await requireRole(user.clerkId, teamId, "ADMIN");
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let config: Record<string, string | null>;
    const reqOrigin = req.nextUrl?.origin ?? null;
    if (provider === "hubspot") {
      config = await exchangeHubSpotCode(code, reqOrigin);
    } else if (provider === "salesforce") {
      config = await exchangeSalesforceCode(code, verifier || undefined, reqOrigin);
    } else {
      config = await exchangeTeamsCode(code, reqOrigin);
    }

    const existing = await prisma.integration.findFirst({
      where: {
        teamId,
        provider,
      },
    });

    const saved = existing
      ? await prisma.integration.update({
          where: { id: existing.id },
          data: {
            config: encryptConfig(JSON.stringify(config)),
            enabled: true,
            syncedAt: new Date(),
          },
        })
      : await prisma.integration.create({
          data: {
            teamId,
            provider,
            config: encryptConfig(JSON.stringify(config)),
            enabled: true,
            syncedAt: new Date(),
          },
        });

    return NextResponse.json({
      success: true,
      integration: {
        provider,
        connected: true,
        syncedAt: saved.syncedAt?.toISOString() ?? null,
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to save integration" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { provider } = (await req.json()) as { provider?: string };
    if (!provider || !isSupportedProvider(provider)) {
      return NextResponse.json({ error: "provider is required" }, { status: 400 });
    }

    if (!user.teamId) {
      return NextResponse.json({ success: true });
    }

    const { allowed } = await requireRole(user.clerkId, user.teamId, "ADMIN");
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await prisma.integration.updateMany({
      where: {
        teamId: user.teamId,
        provider,
      },
      data: {
        enabled: false,
        config: null,
        syncedAt: null,
      },
    });

    await logAuditAction(user.id, "DISCONNECT_INTEGRATION", user.teamId, "Integration", {
      provider,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to disconnect integration" },
      { status: 500 },
    );
  }
}
