import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import prisma from "@/lib/prisma";
import { getUserByClerkId } from "@/lib/get-user";
import { requireRole } from "@/lib/rbac";
import { checkFeatureAccess } from "@/lib/entitlements";
import { cacheDel, makeCacheKey } from "@/lib/cache";
import { getIntegrationAccess } from "@/lib/integrations/token-refresh";
import { CRMError } from "@/services/crm/error";
import { HubSpotService } from "@/services/crm/hubspot";
import { SalesforceService } from "@/services/crm/salesforce";
import { TeamsService } from "@/services/crm/teams";
import type { CRMCall } from "@/types/crm";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    const provider: unknown = body?.provider;
    if (provider !== "hubspot" && provider !== "salesforce" && provider !== "teams") {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }

    const gate = await checkFeatureAccess(clerkUserId, "crm_sync");
    if (!gate.allowed) {
      return NextResponse.json(
        { error: gate.reason ?? "CRM sync requires a paid plan", upgradeUrl: gate.upgradeUrl },
        { status: 403 },
      );
    }

    const user = await getUserByClerkId(clerkUserId);
    const teamId = user.teamId;
    if (!teamId) {
      return NextResponse.json({ error: "Connect your CRM before syncing a call" }, { status: 409 });
    }

    const { allowed } = await requireRole(clerkUserId, teamId, "ADMIN");
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const call = await prisma.call.findUnique({
      where: { id },
      include: {
        actionItems: true,
        decisions: true,
        nextSteps: true,
        analytics: true,
      },
    });

    if (!call) {
      return NextResponse.json({ error: "Call not found" }, { status: 404 });
    }
    if (call.userId !== user.id && !(call.sharedWithTeam && call.teamId === teamId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const crmCall: CRMCall = {
      id: call.id,
      filename: call.filename,
      createdAt: call.createdAt,
      transcript: call.transcript,
      summary: call.summary,
      analytics: call.analytics,
      actionItems: call.actionItems,
      decisions: call.decisions,
      nextSteps: call.nextSteps,
    };

    let result: { contactId?: string; dealId?: string; opportunityId?: string; taskId?: string };
    let recordId: string | undefined;
    if (provider === "hubspot") {
      result = await new HubSpotService(teamId).syncCall(crmCall);
      recordId = result.dealId;
    } else if (provider === "salesforce") {
      result = await new SalesforceService(teamId).syncCall(crmCall);
      recordId = result.opportunityId;
    } else {
      const access = await getIntegrationAccess(teamId, "teams");
      if (!access) throw new CRMError("Teams not connected. Reconnect Teams and try again.", 409);
      result = await new TeamsService(access.planId).syncCall(crmCall, access.accessToken);
      recordId = result.taskId;
    }
    if (!recordId) {
      throw new CRMError("CRM sync did not return a record ID", 502);
    }

    await prisma.call.update({
      where: { id },
      data: { crmSynced: true, crmProvider: provider, crmRecordId: recordId },
    });
    await cacheDel(makeCacheKey("calls", user.id, id));
    if (call.userId !== user.id) await cacheDel(makeCacheKey("calls", call.userId, id));

    return NextResponse.json({ success: true, result });
  } catch (error) {
    if (error instanceof CRMError) {
      if (error.status >= 500) console.error("CRM sync error:", error.message);
      return NextResponse.json({ error: error.clientMessage }, { status: error.status });
    }
    console.error("CRM sync error:", error);
    return NextResponse.json({ error: "CRM sync failed" }, { status: 500 });
  }
}
