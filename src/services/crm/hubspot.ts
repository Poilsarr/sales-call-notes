import { CRMCall } from "@/types/crm";
import { CRMFormatterService } from "./formatter";
import { refreshIntegrationToken } from "@/lib/integrations/token-refresh";
import { CRMError } from "./error";

export interface HubSpotContact {
  id: string;
  properties: {
    email: string;
    firstname: string;
    lastname: string;
    phone?: string;
  };
}

export interface HubSpotDeal {
  id: string;
  properties: {
    dealname: string;
    dealstage: string;
    amount?: string;
    closedate?: string;
  };
}

/**
 * Builds the canonical "View in Gauge" deep-link for a call.
 * Pure helper (env-read only) so it is unit-testable without network.
 * Base URL comes from NEXT_PUBLIC_APP_URL with a local fallback.
 */
export function buildCallDeepLink(callId: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  return `${base}/app/calls/${callId}`;
}

export class HubSpotService {
  private baseUrl = "https://api.hubapi.com";
  private formatter = new CRMFormatterService();
  private teamId: string;

  constructor(teamId?: string) {
    this.teamId = teamId || "";
  }

  async syncCall(call: CRMCall) {
    const accessToken = await this.getToken();
    if (!accessToken) throw new CRMError("HubSpot not connected. Reconnect HubSpot and try again.", 409);

    const contact = await this.createContact(call, accessToken);
    const deal = await this.createDeal(call, contact.id, accessToken);
    await this.createNote(call, deal.id, accessToken);

    return { contactId: contact.id, dealId: deal.id };
  }

  private async getToken(): Promise<string | null> {
    if (!this.teamId) return null;
    return refreshIntegrationToken(this.teamId, "hubspot");
  }

  /**
   * Search-before-create by email: reuse the existing contact when HubSpot
   * already has one for this email instead of creating duplicates. A
   * missing/invalid email is an explicit error — never create a junk
   * `"Contact Name"` / empty-email contact.
   */
  private async createContact(call: CRMCall, accessToken: string): Promise<HubSpotContact> {
    const contactInfo = this.extractContactInfo(call.transcript || "");
    const email = (contactInfo.email || "").trim();

    if (!email || !email.includes("@")) {
      throw new CRMError("HubSpot: cannot sync contact — missing or invalid email extracted from transcript", 422);
    }

    const existing = await this.searchContactByEmail(email, accessToken);
    if (existing) return existing;

    const response = await fetch(`${this.baseUrl}/crm/v3/objects/contacts`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        properties: {
          email,
          firstname: contactInfo.firstName,
          lastname: contactInfo.lastName,
          phone: contactInfo.phone,
        },
      }),
    });

    if (response.status === 409) {
      // Search indexing can lag a concurrent contact creation.
      const query = new URLSearchParams({ idProperty: "email" });
      const existingContact = await fetch(`${this.baseUrl}/crm/v3/objects/contacts/${encodeURIComponent(email)}?${query}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      return this.readRecord<HubSpotContact>(existingContact, "getContactByEmail");
    }
    return this.readRecord<HubSpotContact>(response, "createContact");
  }

  private async searchContactByEmail(
    email: string,
    accessToken: string,
  ): Promise<HubSpotContact | null> {
    const response = await fetch(`${this.baseUrl}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        filterGroups: [
          {
            filters: [
              { propertyName: "email", operator: "EQ", value: email },
            ],
          },
        ],
        properties: ["email", "firstname", "lastname", "phone"],
      }),
    });

    if (!response.ok) throw await CRMError.fromResponse("HubSpot", "searchContacts", response);

    const data = (await response.json().catch(() => null)) as {
      results?: HubSpotContact[];
    } | null;

    if (!Array.isArray(data?.results) || (data.results.length && !data.results[0]?.id)) {
      throw new CRMError("HubSpot: searchContacts returned an invalid response", 502);
    }
    return data.results[0] ?? null;
  }

  private async createDeal(call: CRMCall, contactId: string, accessToken: string): Promise<HubSpotDeal> {
    const closeDate = call.analytics?.timelineMentioned ? call.nextSteps[0]?.date : null;
    const timestamp = closeDate ? Date.parse(closeDate) : NaN;
    const response = await fetch(`${this.baseUrl}/crm/v3/objects/deals`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        properties: {
          dealname: `${call.filename} - ${new Date(call.createdAt).toLocaleDateString()}`,
          dealstage: "appointmentscheduled",
          closedate: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined,
        },
        associations: [
          {
            to: { id: contactId },
            types: [
              { associationCategory: "HUBSPOT_DEFINED", associationTypeId: 3 },
            ],
          },
        ],
      }),
    });

    return this.readRecord<HubSpotDeal>(response, "createDeal");
  }

  private async createNote(call: CRMCall, dealId: string, accessToken: string) {
    const noteContent = this.formatter.formatNote(call, 'hubspot');
    // Append-only deep-link: never replaces existing note fields.
    const callId = call.id;
    const bodyWithLink = callId
      ? `${noteContent}\nView in Gauge: ${buildCallDeepLink(callId)}`
      : noteContent;

    const response = await fetch(`${this.baseUrl}/crm/v3/objects/notes`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        properties: {
          hs_note_body: bodyWithLink,
          hs_timestamp: Date.now().toString(),
        },
        associations: [{
          to: { id: dealId },
          types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }],
        }],
      }),
    });

    return this.readRecord(response, "createNote");
  }

  private async readRecord<T extends { id: string }>(response: Response, operation: string): Promise<T> {
    if (!response.ok) throw await CRMError.fromResponse("HubSpot", operation, response);
    const record = await response.json().catch(() => null);
    if (typeof record?.id !== "string" || !record.id) {
      throw new CRMError(`HubSpot: ${operation} did not return a record ID`, 502);
    }
    return record;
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
