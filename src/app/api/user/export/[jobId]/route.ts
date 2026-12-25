import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { getUserByClerkId } from "@/lib/get-user";
import { isExportTokenValid } from "@/lib/gdpr-token";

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
 * GET /api/user/export/[jobId] — export status without BullMQ. Exports are
 * minted synchronously in POST (AuditLog action `gdpr_export_completed` holds
 * the signed token in metadata); unknown/legacy-requested ids 404.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  try {
    const { jobId } = await params;
    const { userId: clerkId } = await auth();
    if (!clerkId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await getUserByClerkId(clerkId);
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const job = await prisma.auditLog.findUnique({ where: { id: jobId } });
    if (!job || job.action !== "gdpr_export_completed") {
      return NextResponse.json(
        { error: "Job not found or expired", jobId: jobId },
        { status: 404 }
      );
    }

    // Verify ownership
    if (job.userId !== user.id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const metadata = (job.metadata ?? {}) as Record<string, unknown>;
    const token = typeof metadata.token === "string" ? metadata.token : null;
    const expiresAt = typeof metadata.expiresAt === "string" ? metadata.expiresAt : null;
    if (!token || !isExportTokenValid(token, user.id)) {
      return NextResponse.json(
        { error: "Job not found or expired", jobId: jobId },
        { status: 404 }
      );
    }

    const downloadUrl = `${resolveAppUrl(req)}/api/user/export/download?token=${encodeURIComponent(token)}`;

    return NextResponse.json({
      jobId: jobId,
      state: "completed",
      progress: 100,
      downloadUrl,
      expiresAt,
    });
  } catch (err) {
    console.error("[/api/user/export/[jobId] GET]", err);
    return NextResponse.json({ error: "Failed to fetch status" }, { status: 500 });
  }
}
