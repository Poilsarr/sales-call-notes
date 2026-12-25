import { CRMCall } from "@/types/crm";
import { getSecret } from "@/lib/secrets";
import { getIntegrationAccess } from "@/lib/integrations/token-refresh";

import { CRMError } from "./error";

export interface SyncCallOptions {
  // Resume an interrupted sync from the Planner task ID already stamped on
  // the Call — skips re-creating the task and only saves its details.
  existingRecordId?: string;
  // Invoked as soon as Graph returns the task ID so callers can stamp the
  // intermediate ID immediately.
  onRecordCreated?: (recordId: string) => Promise<void> | void;
}

type AuthState = { accessToken: string };

export class TeamsService {
  private baseUrl = "https://graph.microsoft.com/v1.0";

  constructor(private planId?: string, private teamId?: string) {}

  async syncCall(
    call: CRMCall,
    accessToken: string,
    planId?: string,
    options: SyncCallOptions = {},
  ) {
    const resolvedPlanId = planId?.trim() || this.planId?.trim() || getSecret("TEAMS_PLANNER_PLAN_ID");
    if (!resolvedPlanId) {
      throw new CRMError("Teams Planner not configured (planId missing)", 409);
    }
    if (!accessToken) throw new CRMError("Teams not connected. Reconnect Teams and try again.", 409);

    const auth: AuthState = { accessToken };
    const date = call.nextSteps[0]?.date;
    const timestamp = date ? Date.parse(date) : NaN;

    let taskId = options.existingRecordId;
    if (!taskId) {
      const response = await this.authedFetch(`${this.baseUrl}/planner/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planId: resolvedPlanId,
          title: `Call Follow-up: ${call.filename}`.slice(0, 255),
          dueDateTime: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined,
        }),
      }, auth);

      if (!response.ok) throw await CRMError.fromResponse("Teams", "createPlannerTask", response);
      const task = await response.json().catch(() => null);
      if (typeof task?.id !== "string" || !task.id) {
        throw new CRMError("Teams: createPlannerTask did not return a task ID", 502);
      }
      taskId = task.id as string;
      await options.onRecordCreated?.(taskId);
    }

    const detailsUrl = `${this.baseUrl}/planner/tasks/${encodeURIComponent(taskId)}/details`;
    const detailsResponse = await this.authedFetch(detailsUrl, { headers: {} }, auth);
    if (!detailsResponse.ok) {
      throw await CRMError.fromResponse("Teams", "read details for the created Planner task", detailsResponse);
    }
    const details = await detailsResponse.json().catch(() => null);
    const etag = details?.["@odata.etag"];
    if (typeof etag !== "string" || !etag) {
      throw new CRMError("Teams: the created Planner task details did not return an ETag", 502);
    }

    const updated = await this.authedFetch(detailsUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": etag },
      body: JSON.stringify({ description: this.formatNote(call).slice(0, 4000) }),
    }, auth);
    if (!updated.ok) {
      throw await CRMError.fromResponse("Teams", "save details for the created Planner task", updated);
    }

    return { taskId };
  }

  private async authedFetch(url: string, init: RequestInit, auth: AuthState): Promise<Response> {
    const withAuth = (token: string): RequestInit => ({
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${token}`,
      },
    });

    let response = await fetch(url, withAuth(auth.accessToken));
    if (response.status !== 401) return response;

    const refreshed = this.teamId
      ? await getIntegrationAccess(this.teamId, "teams", {
          forceRefresh: true,
          staleAccessToken: auth.accessToken,
        })
      : null;
    if (!refreshed?.accessToken) {
      throw new CRMError("Teams not connected. Reconnect Teams and try again.", 409);
    }

    auth.accessToken = refreshed.accessToken;
    response = await fetch(url, withAuth(auth.accessToken));
    return response;
  }

  async sendChannelMessage(call: CRMCall, channelId: string, accessToken: string) {
    const message = this.formatChannelMessage(call);

    const response = await fetch(`${this.baseUrl}/teams/${channelId}/channels/General/messages`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        body: { content: message },
      }),
    });

    if (!response.ok) throw await CRMError.fromResponse("Teams", "sendChannelMessage", response);
    return response.json();
  }

  private formatNote(call: CRMCall): string {
    let note = `Call Summary: ${call.summary}\n\n`;
    note += `**Action Items:**\n`;
    call.actionItems.forEach((item) => {
      note += `- ${item.task} (Owner: ${item.owner}, Due: ${item.due})\n`;
    });
    note += `\n**Key Decisions:**\n`;
    call.decisions.forEach((decision) => {
      note += `- ${decision.content}\n`;
    });
    note += `\n**Next Steps:**\n`;
    call.nextSteps.forEach((step) => {
      note += `- ${step.step} (Date: ${step.date})\n`;
    });
    return note;
  }

  private formatChannelMessage(call: CRMCall): string {
    let msg = `## Call Notes: ${call.filename}\n\n`;
    msg += `**Summary:** ${call.summary}\n\n`;
    msg += `### Action Items\n`;
    call.actionItems.forEach((item) => {
      msg += `- [ ] **${item.task}** — *${item.owner}* (due: ${item.due})\n`;
    });
    msg += `\n### Key Decisions\n`;
    call.decisions.forEach((d) => {
      msg += `- ${d.content}\n`;
    });
    return msg;
  }
}
