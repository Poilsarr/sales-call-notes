import { CRMCall } from "@/types/crm";
import { CRMFormatterService } from "./formatter";
import { getIntegrationAccess } from "@/lib/integrations/token-refresh";
import { CRMError } from "./error";

export interface SyncCallOptions {
  // Resume an interrupted sync from the opportunity ID already stamped on
  // the Call — skips re-creating the Opportunity (retry protection).
  existingRecordId?: string;
  // Invoked as soon as the provider returns the opportunity ID so callers
  // can stamp the intermediate ID immediately.
  onRecordCreated?: (recordId: string) => Promise<void> | void;
}

type AuthState = { accessToken: string };

const SALESFORCE_API_VERSION = "v59.0";

export class SalesforceService {
  private formatter = new CRMFormatterService();

  constructor(private teamId = "", private instanceUrl?: string | null) {}

  async syncCall(
    call: CRMCall,
    options: SyncCallOptions = {},
  ): Promise<{ contactId: string; opportunityId: string }> {
    const access = this.teamId ? await getIntegrationAccess(this.teamId, "salesforce") : null;
    if (!access) throw new CRMError("Salesforce not connected. Reconnect Salesforce and try again.", 409);

    const instanceUrl = access.instanceUrl || this.instanceUrl;
    if (!instanceUrl) {
      throw new CRMError("Salesforce instance missing. Reconnect Salesforce and try again.", 409);
    }

    const baseUrl = instanceUrl.replace(/\/$/, "");
    const auth: AuthState = { accessToken: access.accessToken };
    const contactInfo = this.extractContactInfo(call.transcript || "");
    const closeDate = call.analytics?.timelineMentioned ? call.nextSteps[0]?.date : null;
    const timestamp = closeDate ? Date.parse(closeDate) : NaN;
    const opportunityDate = Number.isFinite(timestamp) ? new Date(timestamp) : call.createdAt;

    // Search-before-create by email mirrors HubSpot: a retry (or a contact
    // that already exists in the org) reuses the existing Contact instead of
    // duplicating it.
    const contactId = await this.findOrCreateContact(baseUrl, auth, contactInfo);

    let opportunityId = options.existingRecordId;
    if (!opportunityId) {
      opportunityId = await this.createRecord(baseUrl, auth, "Opportunity", {
        Name: `${call.filename} - ${call.createdAt.toLocaleDateString()}`,
        StageName: "Prospecting",
        CloseDate: opportunityDate.toISOString().slice(0, 10),
      });
      await options.onRecordCreated?.(opportunityId);
    }

    const roleAlreadyLinked = options.existingRecordId
      ? await this.hasOpportunityContactRole(baseUrl, auth, contactId, opportunityId)
      : false;
    if (!roleAlreadyLinked) {
      await this.createRecord(baseUrl, auth, "OpportunityContactRole", {
        ContactId: contactId,
        OpportunityId: opportunityId,
        IsPrimary: true,
      });
    }

    await this.createRecord(baseUrl, auth, "Task", {
      Subject: `Follow up on ${call.filename}`,
      Description: this.formatter.formatNote(call, "salesforce"),
      Status: "Not Started",
      Priority: "Normal",
      WhatId: opportunityId,
      WhoId: contactId,
    });

    return { contactId, opportunityId };
  }

  private async findOrCreateContact(
    baseUrl: string,
    auth: AuthState,
    contactInfo: { email: string; firstName: string; lastName: string; phone: string },
  ): Promise<string> {
    const email = (contactInfo.email || "").trim();
    if (email.includes("@")) {
      const existingId = await this.searchContactByEmail(baseUrl, auth, email);
      if (existingId) return existingId;
    }

    return this.createRecord(baseUrl, auth, "Contact", {
      FirstName: contactInfo.firstName,
      LastName: contactInfo.lastName,
      Email: contactInfo.email,
      Phone: contactInfo.phone,
    });
  }

  private async searchContactByEmail(
    baseUrl: string,
    auth: AuthState,
    email: string,
  ): Promise<string | null> {
    const escaped = email.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const soql = `SELECT Id FROM Contact WHERE Email = '${escaped}' LIMIT 1`;
    const response = await this.authedFetch(
      `${baseUrl}/services/data/${SALESFORCE_API_VERSION}/query?${new URLSearchParams({ q: soql })}`,
      {},
      auth,
    );
    if (!response.ok) throw await CRMError.fromResponse("Salesforce", "searchContacts", response);
    const data = (await response.json().catch(() => null)) as {
      records?: Array<{ Id?: string }>;
    } | null;
    if (!Array.isArray(data?.records)) {
      throw new CRMError("Salesforce: searchContacts returned an invalid response", 502);
    }
    const id = data.records[0]?.Id;
    return typeof id === "string" && id ? id : null;
  }

  private async hasOpportunityContactRole(
    baseUrl: string,
    auth: AuthState,
    contactId: string,
    opportunityId: string,
  ): Promise<boolean> {
    const safeContactId = contactId.replace(/'/g, "\\'");
    const safeOpportunityId = opportunityId.replace(/'/g, "\\'");
    const soql =
      `SELECT Id FROM OpportunityContactRole WHERE OpportunityId = '${safeOpportunityId}' ` +
      `AND ContactId = '${safeContactId}' LIMIT 1`;
    const response = await this.authedFetch(
      `${baseUrl}/services/data/${SALESFORCE_API_VERSION}/query?${new URLSearchParams({ q: soql })}`,
      {},
      auth,
    );
    if (!response.ok) {
      throw await CRMError.fromResponse("Salesforce", "searchOpportunityContactRoles", response);
    }
    const data = (await response.json().catch(() => null)) as {
      records?: Array<{ Id?: string }>;
    } | null;
    if (!Array.isArray(data?.records)) {
      throw new CRMError("Salesforce: searchOpportunityContactRoles returned an invalid response", 502);
    }
    return data.records.some((record) => typeof record?.Id === "string" && record.Id.length > 0);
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
      ? await getIntegrationAccess(this.teamId, "salesforce", {
          forceRefresh: true,
          staleAccessToken: auth.accessToken,
        })
      : null;
    if (!refreshed?.accessToken) {
      throw new CRMError("Salesforce not connected. Reconnect Salesforce and try again.", 409);
    }

    auth.accessToken = refreshed.accessToken;
    response = await fetch(url, withAuth(auth.accessToken));
    return response;
  }

  private async createRecord(
    baseUrl: string,
    auth: AuthState,
    object: string,
    fields: Record<string, string | boolean>,
  ) {
    const response = await this.authedFetch(
      `${baseUrl}/services/data/${SALESFORCE_API_VERSION}/sobjects/${object}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(fields),
      },
      auth,
    );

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
