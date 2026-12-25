import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { getUserByClerkId } from "@/lib/get-user";
import { issueExportToken } from "@/lib/gdpr-token";

const EXPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function resolveAppUrl(req?: Request): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  try {
    if (req?.url) return new URL(req.url).origin;
  } catch {
    // fall through to localhost default
  }
  return "http://localhost:3000";
}

/**
 * POST /api/user/export — mint a signed GDPR export download token
 * synchronously (no BullMQ/worker process required). The download route
 * rebuilds the payload on demand from the verified HMAC token; the AuditLog
 * row doubles as the status record for GET /api/user/export/[jobId].
 */
export async function POST(req: Request) {
  try {
    const { userId: clerkId } = await auth();
    if (!clerkId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(clerkId);
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const token = issueExportToken(user.id, EXPORT_TTL_MS);
    if (!token) {
      return NextResponse.json(
        { error: "Export signing is not configured (EXPORT_TOKEN_SECRET)" },
        { status: 503 }
      );
    }
    const expiresAt = new Date(Date.now() + EXPORT_TTL_MS);

    const record = await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: "gdpr_export_completed",
        entityId: user.id,
        entityType: "user",
        metadata: { token, expiresAt: expiresAt.toISOString() },
      },
    });

    const downloadUrl = `${resolveAppUrl(req)}/api/user/export/download?token=${encodeURIComponent(token)}`;

    return NextResponse.json({
      jobId: record.id,
      auditId: record.id,
      status: "completed",
      state: "completed",
      downloadUrl,
      expiresAt: expiresAt.toISOString(),
      message: "Export ready. Download link is valid for 7 days.",
    });
  } catch (err) {
    console.error("[/api/user/export POST]", err);
    return NextResponse.json({ error: "Failed to start export" }, { status: 500 });
  }
}
