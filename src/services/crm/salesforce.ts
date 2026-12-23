import { CRMCall } from "@/types/crm";
import { CRMFormatterService } from "./formatter";
import { getIntegrationAccess } from "@/lib/integrations/token-refresh";
import { CRMError } from "./error";

export class SalesforceService {
  private formatter = new CRMFormatterService();

  constructor(private teamId = "", private instanceUrl?: string | null) {}

  async syncCall(call: CRMCall) {
    const access = this.teamId ? await getIntegrationAccess(this.teamId, "salesforce") : null;
    if (!access) throw new CRMError("Salesforce not connected. Reconnect Salesforce and try again.", 409);

    const instanceUrl = access.instanceUrl || this.instanceUrl;
    if (!instanceUrl) {
      throw new CRMError("Salesforce instance missing. Reconnect Salesforce and try again.", 409);
    }

    const baseUrl = instanceUrl.replace(/\/$/, "");
    const contactInfo = this.extractContactInfo(call.transcript || "");
    const closeDate = call.analytics?.timelineMentioned ? call.nextSteps[0]?.date : null;
    const timestamp = closeDate ? Date.parse(closeDate) : NaN;
    const opportunityDate = Number.isFinite(timestamp) ? new Date(timestamp) : call.createdAt;

    const contactId = await this.createRecord(baseUrl, access.accessToken, "Contact", {
      FirstName: contactInfo.firstName,
      LastName: contactInfo.lastName,
      Email: contactInfo.email,
      Phone: contactInfo.phone,
    });
    const opportunityId = await this.createRecord(baseUrl, access.accessToken, "Opportunity", {
      Name: `${call.filename} - ${call.createdAt.toLocaleDateString()}`,
      StageName: "Prospecting",
      CloseDate: opportunityDate.toISOString().slice(0, 10),
    });
    await this.createRecord(baseUrl, access.accessToken, "OpportunityContactRole", {
      ContactId: contactId,
      OpportunityId: opportunityId,
      IsPrimary: true,
    });
    await this.createRecord(baseUrl, access.accessToken, "Task", {
      Subject: `Follow up on ${call.filename}`,
      Description: this.formatter.formatNote(call, "salesforce"),
      Status: "Not Started",
      Priority: "Normal",
      WhatId: opportunityId,
      WhoId: contactId,
    });

    return { contactId, opportunityId };
  }

  private async createRecord(
    baseUrl: string,
    accessToken: string,
    object: string,
    fields: Record<string, string | boolean>,
  ) {
    const response = await fetch(`${baseUrl}/services/data/v59.0/sobjects/${object}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(fields),
    });

    if (!response.ok) throw await CRMError.fromResponse("Salesforce", `create${object}`, response);
    const record = await response.json().catch(() => null);
    if (typeof record?.id !== "string" || !record.id) {
      throw new CRMError(`Salesforce: create${object} did not return a record ID`, 502);
    }
    return record.id as string;
  }

  private extractContactInfo(transcript: string) {
    const emailMatch = transcript.match(/[\w.+-]+@[\w.-]+\.\w+/);
    const phoneMatch = transcript.match(/\d{3}[-.\s]?\d{3}[-.\s]?\d{4}/);

    return {
      email: emailMatch?.[0] || "",
      firstName: "Contact",
      lastName: "Name",
      phone: phoneMatch?.[0] || "",
    };
  }
}
