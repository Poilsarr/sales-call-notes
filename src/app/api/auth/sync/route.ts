import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { syncUserFromClerk } from "@/lib/sync-user";
import { captureApiError } from "@/lib/sentry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SyncBodySchema = z
  .object({
    entryPath: z.string().max(256).optional(),
  })
  .optional();

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private, max-age=0",
};

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }

    let rawBody: unknown = undefined;
    try {
      const text = await req.text();
      if (text.trim().length > 0) rawBody = JSON.parse(text);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const parsed = SyncBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid payload" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const result = await syncUserFromClerk(userId, {
      entryPath: parsed.data?.entryPath,
      source: "auth_sync",
    });

    return NextResponse.json(
      {
        synced: true,
        created: result.created,
        provider: result.provider,
        user: {
          id: result.user.id,
          email: result.user.email,
          name: result.user.name,
          avatar: result.user.avatar,
          plan: result.user.plan,
          hasOnboarded: result.user.hasOnboarded,
        },
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    captureApiError("api/auth/sync", err, { method: "POST" });
    return NextResponse.json(
      { error: "Sync failed" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }

    const existing = await prisma.user.findUnique({
      where: { clerkId: userId },
      select: {
        id: true,
        email: true,
        name: true,
        avatar: true,
        plan: true,
        hasOnboarded: true,
      },
    });

    return NextResponse.json(
      {
        synced: Boolean(existing),
        user: existing,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    captureApiError("api/auth/sync", err, { method: "GET" });
    return NextResponse.json(
      { error: "Sync check failed" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
