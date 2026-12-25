import prisma from "@/lib/prisma";
import { getSecret } from "@/lib/secrets";
import { decryptConfig, encryptConfig } from "@/lib/integrations/config-crypto";

type IntegrationConfig = {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string | null;
  instanceUrl?: string | null;
  planId?: string;
  scope?: string;
  tokenType?: string;
};

type IntegrationAccess = IntegrationConfig & { accessToken: string };

export type IntegrationAccessOptions = {
  // Force a refresh even when the stored token still looks unexpired
  // (used after a provider 401). When `staleAccessToken` is supplied and the
  // stored token has already rotated past it, the stored token is returned
  // without hitting the token endpoint again.
  forceRefresh?: boolean;
  staleAccessToken?: string;
};

// Coalesces concurrent refreshes per integration so a single-use refresh
// token is never spent twice (e.g. parallel workers / retried requests).
const inFlightRefreshes = new Map<string, Promise<IntegrationAccess | null>>();

export async function refreshIntegrationToken(
  teamId: string,
  provider: string,
  options?: IntegrationAccessOptions,
): Promise<string | null> {
  return (await getIntegrationAccess(teamId, provider, options))?.accessToken ?? null;
}

export async function getIntegrationAccess(
  teamId: string,
  provider: string,
  options: IntegrationAccessOptions = {},
): Promise<IntegrationAccess | null> {
  const integration = await prisma.integration.findFirst({
    where: { teamId, provider, enabled: true },
  });

  if (!integration?.config) return null;

  // Config may be a legacy plaintext JSON blob or a `v1:` encrypted
  // envelope (config-crypto). decryptConfig handles both transparently and
  // never throws; an undecryptable row is treated as unconfigured.
  const rawConfig = decryptConfig(integration.config);
  if (!rawConfig) return null;

  let config: IntegrationConfig;
  try {
    config = JSON.parse(rawConfig);
  } catch {
    return null;
  }

  if (!config || typeof config !== "object") return null;

  const storedAccessToken = config.accessToken;

  if (options.forceRefresh) {
    if (
      options.staleAccessToken &&
      storedAccessToken &&
      storedAccessToken !== options.staleAccessToken
    ) {
      return { ...config, accessToken: storedAccessToken };
    }
  } else {
    const expiresAt = config.expiresAt ? Date.parse(config.expiresAt) : NaN;
    const refreshUnknownExpiry = (provider === "salesforce" || provider === "teams") && config.refreshToken;
    if (expiresAt > Date.now() || (!config.expiresAt && !refreshUnknownExpiry)) {
      return storedAccessToken ? { ...config, accessToken: storedAccessToken } : null;
    }
  }

  const refreshToken = config.refreshToken;
  if (!refreshToken) return null;

  const key = `${teamId}:${provider}`;
  const inFlight = inFlightRefreshes.get(key);
  if (inFlight) return inFlight;

  const refreshPromise = (async (): Promise<IntegrationAccess | null> => {
    let updated: { accessToken: string; refreshToken: string; expiresAt: string | null; instanceUrl?: string | null } | null = null;

    if (provider === "hubspot") {
      updated = await refreshHubSpotToken(refreshToken);
    } else if (provider === "salesforce") {
      updated = await refreshSalesforceToken(refreshToken, config.instanceUrl ?? undefined);
    } else if (provider === "google_calendar") {
      updated = await refreshGoogleToken(refreshToken);
    } else if (provider === "teams") {
      updated = await refreshTeamsToken(refreshToken);
    }

    if (!updated?.accessToken) return null;

    const nextConfig = { ...config, ...updated, accessToken: updated.accessToken };

    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        // Re-encrypt on refresh: this doubles as the lazy migration that
        // upgrades a legacy plaintext row to the `v1:` envelope.
        config: encryptConfig(JSON.stringify(nextConfig)),
        syncedAt: new Date(),
      },
    });

    return nextConfig;
  })();

  inFlightRefreshes.set(key, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    if (inFlightRefreshes.get(key) === refreshPromise) {
      inFlightRefreshes.delete(key);
    }
  }
}

async function refreshHubSpotToken(refreshToken: string) {
  const clientId = getSecret("HUBSPOT_CLIENT_ID");
  const clientSecret = getSecret("HUBSPOT_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;

  const res = await fetch("https://api.hubapi.com/oauth/v1/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });

  if (!res.ok) return null;

  const data = await res.json() as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : null,
  };
}

async function refreshSalesforceToken(refreshToken: string, instanceUrl?: string) {
  const clientId = getSecret("SALESFORCE_CLIENT_ID");
  // PKCE public client: the connected app runs with "Require Secret for
  // Web Server Flow" unchecked, so refresh must work WITHOUT a client
  // secret (grant_type + client_id + refresh_token only). If a secret
  // happens to be configured (confidential client), send it for
  // back-compat.
  const clientSecret = getSecret("SALESFORCE_CLIENT_SECRET");
  if (!clientId) return null;

  const authUrl = (getSecret("SALESFORCE_AUTH_URL") || "https://login.salesforce.com").replace(/\/$/, "");

  const params = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: refreshToken,
  });
  if (clientSecret) params.set("client_secret", clientSecret);

  const res = await fetch(`${authUrl}/services/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });

  if (!res.ok) return null;

  const data = await res.json() as {
    access_token: string;
    refresh_token?: string;
    instance_url?: string;
    expires_in?: number;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    instanceUrl: data.instance_url ?? instanceUrl ?? null,
    expiresAt: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : null,
  };
}

async function refreshTeamsToken(refreshToken: string) {
  const clientId = getSecret("TEAMS_CLIENT_ID") || getSecret("MICROSOFT_CLIENT_ID");
  const clientSecret = getSecret("TEAMS_CLIENT_SECRET") || getSecret("MICROSOFT_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;

  const tenant = getSecret("MICROSOFT_TENANT_ID") || getSecret("TEAMS_TENANT_ID") || "common";

  const res = await fetch(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      }),
    },
  );

  if (!res.ok) return null;

  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : null,
  };
}

async function refreshGoogleToken(refreshToken: string) {
  const clientId = getSecret("GOOGLE_CLIENT_ID");
  const clientSecret = getSecret("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });

  if (!res.ok) return null;

  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? refreshToken,
    expiresAt: data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : null,
  };
}
