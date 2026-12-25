import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { NextRequest } from "next/server";
import { syncUserFromClerk } from "@/lib/sync-user";
import { purgeUserByClerkId } from "@/lib/purge-user";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let evt;
  try {
    evt = await verifyWebhook(req);
  } catch {
    return new Response("Verification failed", { status: 400 });
  }

  if (evt.type === "user.created" || evt.type === "user.updated") {
    const { id, email_addresses, primary_email_address_id, first_name, last_name, username, image_url, external_accounts } = evt.data;
    const result = await syncUserFromClerk(id, {
      source: "clerk_webhook",
      clerkUserSnapshot: {
        emailAddresses: email_addresses?.map((e) => ({
          id: e.id,
          emailAddress: e.email_address,
          verification: e.verification,
        })),
        primaryEmailAddressId: primary_email_address_id,
        firstName: first_name,
        lastName: last_name,
        username,
        imageUrl: image_url,
        externalAccounts: external_accounts?.map((a) => ({
          provider: (a as { provider?: string }).provider ?? null,
        })),
      },
    });

    if (evt.type === "user.updated" && !result.created) {
      await prisma.auditLog
        .create({
          data: {
            userId: result.user.id,
            action: "user.updated",
            entityType: "User",
            entityId: result.user.id,
            metadata: { provider: result.provider, source: "clerk_webhook" },
          },
        })
        .catch(() => {});
    }
  }

  if (evt.type === "user.deleted" && evt.data.id) {
    await purgeUserByClerkId(evt.data.id).catch(() => {});
  }

  return new Response("OK", { status: 200 });
}
