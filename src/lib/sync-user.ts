import { createClerkClient } from "@clerk/backend";
import * as Sentry from "@sentry/nextjs";
import prisma from "@/lib/prisma";
import { captureServerEvent } from "@/lib/posthog-server";
import { getSafeRedirectTarget } from "@/lib/auth-redirect";

const clerk = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY || "",
});

export interface SyncUserOptions {
  source?: string;
  entryPath?: string | null;
  clerkUserSnapshot?: {
    emailAddresses?: Array<{
      id: string;
      emailAddress: string;
      verification?: { status?: string | null } | null;
    }>;
    primaryEmailAddressId?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    username?: string | null;
    imageUrl?: string | null;
    externalAccounts?: Array<{ provider?: string | null }> | null;
  };
}

export interface SyncUserResult {
  user: {
    id: string;
    clerkId: string;
    email: string;
    name: string | null;
    avatar: string | null;
    plan: string;
    hasOnboarded: boolean;
  };
  created: boolean;
  provider: string;
}

function detectProvider(
  externalAccounts?: Array<{ provider?: string | null }> | null,
): string {
  if (!externalAccounts || externalAccounts.length === 0) return "email";
  for (const acct of externalAccounts) {
    const p = (acct.provider ?? "").toLowerCase();
    if (p.includes("google")) return "google";
    if (p.includes("github")) return "github";
    if (p) return p.replace(/^oauth_/, "");
  }
  return "email";
}

function extractProfile(
  clerkId: string,
  snapshot: SyncUserOptions["clerkUserSnapshot"],
): {
  email: string;
  hasRealEmail: boolean;
  name: string | null;
  avatar: string | null;
  provider: string;
} {
  const addresses = snapshot?.emailAddresses ?? [];
  const primary = addresses.find(
    (entry) => entry.id === snapshot?.primaryEmailAddressId,
  );
  const verified = addresses.find(
    (entry) => entry.verification?.status === "verified",
  );
  const resolvedEmail =
    (primary?.verification?.status === "verified" ? primary.emailAddress : null) ??
    verified?.emailAddress ??
    primary?.emailAddress ??
    addresses[0]?.emailAddress ??
    null;

  const hasRealEmail = Boolean(resolvedEmail);
  const email = resolvedEmail ?? `${clerkId}@placeholder.dev`;

  const fullName = `${snapshot?.firstName ?? ""} ${snapshot?.lastName ?? ""}`.trim();
  const fallbackName =
    snapshot?.username?.trim() ||
    (hasRealEmail ? email.split("@")[0] : null);
  const name = fullName || fallbackName || `User ${clerkId.slice(0, 8)}`;

  const avatar = snapshot?.imageUrl?.trim() || null;
  const provider = detectProvider(snapshot?.externalAccounts);

  return { email, hasRealEmail, name, avatar, provider };
}

function isPlaceholderName(name: string | null, clerkId: string): boolean {
  if (!name) return true;
  return name === `User ${clerkId.slice(0, 8)}`;
}

function isPlaceholderEmail(email: string, clerkId: string): boolean {
  return (
    email === `${clerkId}@placeholder.dev` ||
    email === `${clerkId}+dup@placeholder.dev`
  );
}

function isDupPlaceholderEmail(email: string, clerkId: string): boolean {
  return email === `${clerkId}+dup@placeholder.dev`;
}

/**
 * Synchronously persist / enrich a Clerk-authenticated user into PostgreSQL
 * and emit an audit trail without blocking on asynchronous Clerk webhooks.
 * Safe under concurrent requests (handles Prisma P2002 races cleanly).
 */
export async function syncUserFromClerk(
  clerkId: string,
  options: SyncUserOptions = {},
): Promise<SyncUserResult> {
  let snapshot = options.clerkUserSnapshot;
  if (!snapshot) {
    try {
      const clerkUser = await clerk.users.getUser(clerkId);
      snapshot = {
        emailAddresses: clerkUser.emailAddresses,
        primaryEmailAddressId: clerkUser.primaryEmailAddressId,
        firstName: clerkUser.firstName,
        lastName: clerkUser.lastName,
        username: clerkUser.username,
        imageUrl: clerkUser.imageUrl,
        externalAccounts: clerkUser.externalAccounts,
      };
    } catch (err) {
      console.warn(
        `[syncUserFromClerk] Clerk API unavailable for ${clerkId}`,
        err instanceof Error ? err.message : "",
      );
    }
  }

  const profile = extractProfile(clerkId, snapshot);
  const safeEntryPath = options.entryPath
    ? getSafeRedirectTarget(options.entryPath, "/")
    : null;

  const existing = await prisma.user.findUnique({ where: { clerkId } });
  let user = existing;
  let created = false;

  if (existing) {
    const updateData: {
      email?: string;
      name?: string;
      avatar?: string;
    } = {};

    if (
      profile.hasRealEmail &&
      existing.email !== profile.email &&
      !isDupPlaceholderEmail(existing.email, clerkId)
    ) {
      updateData.email = profile.email;
    }
    if (
      profile.name &&
      !isPlaceholderName(profile.name, clerkId) &&
      (isPlaceholderName(existing.name, clerkId) ||
        (options.source === "clerk_webhook" && existing.name !== profile.name))
    ) {
      updateData.name = profile.name;
    }
    if (profile.avatar && existing.avatar !== profile.avatar) {
      updateData.avatar = profile.avatar;
    }

    if (Object.keys(updateData).length > 0) {
      try {
        user = await prisma.user.update({
          where: { clerkId },
          data: updateData,
        });
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          err.code === "P2002"
        ) {
          Sentry.captureException(err, {
            tags: { source: "sync-user", reason: "P2002_update" },
            extra: { clerkId },
          });
          user = existing;
        } else {
          throw err;
        }
      }
    }
  } else {
    try {
      user = await prisma.user.create({
        data: {
          clerkId,
          email: profile.email,
          name: profile.name,
          avatar: profile.avatar ?? undefined,
        },
      });
      created = true;
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        err.code === "P2002"
      ) {
        const raced = await prisma.user.findUnique({ where: { clerkId } });
        if (raced) {
          user = raced;
        } else {
          // Email collision with a legacy clerkId row: do not crash gated loads;
          // persist a disambiguated clerk-scoped email and alert Sentry once.
          Sentry.captureException(err, {
            tags: { source: "sync-user", reason: "P2002_email_collision" },
            extra: { clerkId },
          });
          try {
            user = await prisma.user.create({
              data: {
                clerkId,
                email: `${clerkId}+dup@placeholder.dev`,
                name: profile.name,
                avatar: profile.avatar ?? undefined,
              },
            });
            created = true;
          } catch (dupErr) {
            if (
              typeof dupErr === "object" &&
              dupErr !== null &&
              "code" in dupErr &&
              dupErr.code === "P2002"
            ) {
              user = await prisma.user.findUnique({ where: { clerkId } });
            } else {
              throw dupErr;
            }
          }
        }
      } else {
        throw err;
      }
    }
  }

  if (!user) {
    throw new Error(`Failed to resolve user for ${clerkId}`);
  }

  try {
    if (created) {
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: "user.signup",
          entityType: "User",
          entityId: user.id,
          metadata: {
            provider: profile.provider,
            entryPath: safeEntryPath,
            source: options.source ?? "auth_sync",
            hasRealEmail: !isPlaceholderEmail(user.email, clerkId),
          },
        },
      });
      await captureServerEvent("signup_completed", clerkId, {
        plan: "free",
        provider: profile.provider,
      });
    } else if (options.source === "auth_sync" || safeEntryPath) {
      const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
      const recent = await prisma.auditLog.findFirst({
        where: {
          userId: user.id,
          action: { in: ["user.signin", "user.signup"] },
          createdAt: { gte: thirtyMinutesAgo },
        },
        select: { id: true },
      });
      if (!recent && Date.now() - (existing?.createdAt?.getTime?.() ?? 0) > 5_000) {
        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: "user.signin",
            entityType: "User",
            entityId: user.id,
            metadata: {
              provider: profile.provider,
              entryPath: safeEntryPath,
              source: options.source ?? "auth_sync",
            },
          },
        });
      }
    }
  } catch {
    // Audit logging must never block authentication or page rendering.
  }

  return {
    user: {
      id: user.id,
      clerkId: user.clerkId,
      email: user.email,
      name: user.name,
      avatar: user.avatar,
      plan: user.plan,
      hasOnboarded: user.hasOnboarded,
    },
    created,
    provider: profile.provider,
  };
}
