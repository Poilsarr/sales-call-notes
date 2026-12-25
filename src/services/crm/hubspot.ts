import { CRMCall } from "@/types/crm";
import { CRMFormatterService } from "./formatter";
import { getIntegrationAccess, refreshIntegrationToken } from "@/lib/integrations/token-refresh";
import { CRMError } from "./error";

export interface SyncCallOptions {
  // Resume an interrupted sync from the record whose ID was already stamped
  // on the Call — skips re-creating the deal (retry protection).
  existingRecordId?: string;
  // Invoked as soon as the provider returns the deal ID, before the note
  // write, so callers can stamp the intermediate ID immediately.
  onRecordCreated?: (recordId: string) => Promise<void> | void;
}

type AuthState = { accessToken: string };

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

  async syncCall(call: CRMCall, options: SyncCallOptions = {}): Promise<{ contactId?: string; dealId: string }> {
    const accessToken = await this.getToken();
    if (!accessToken) throw new CRMError("HubSpot not connected. Reconnect HubSpot and try again.", 409);
    const auth: AuthState = { accessToken };

    if (options.existingRecordId) {
      // Retry after a partial sync: the deal already exists, so only the
      // note write can still be missing. Never create a second deal/contact.
      await this.createNote(call, options.existingRecordId, auth);
      return { dealId: options.existingRecordId };
    }

    const contact = await this.createContact(call, auth);
    const deal = await this.createDeal(call, contact.id, auth);
    await options.onRecordCreated?.(deal.id);
    await this.createNote(call, deal.id, auth);

    return { contactId: contact.id, dealId: deal.id };
  }

  private async getToken(): Promise<string | null> {
    if (!this.teamId) return null;
    return refreshIntegrationToken(this.teamId, "hubspot");
  }

  /**
   * Runs a HubSpot API request with the current token. On a provider 401
   * (e.g. a token whose expiry was unknown) forces a refresh and retries
   * exactly once; if the refresh fails the workspace must reconnect.
   */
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
      ? await getIntegrationAccess(this.teamId, "hubspot", {
          forceRefresh: true,
          staleAccessToken: auth.accessToken,
        })
      : null;
    if (!refreshed?.accessToken) {
      throw new CRMError("HubSpot not connected. Reconnect HubSpot and try again.", 409);
    }

    auth.accessToken = refreshed.accessToken;
    response = await fetch(url, withAuth(auth.accessToken));
    return response;
  }

  /**
   * Search-before-create by email: reuse the existing contact when HubSpot
   * already has one for this email instead of creating duplicates. A
   * missing/invalid email is an explicit error — never create a junk
   * `"Contact Name"` / empty-email contact.
   */
  private async createContact(call: CRMCall, auth: AuthState): Promise<HubSpotContact> {
    const contactInfo = this.extractContactInfo(call.transcript || "");
    const email = (contactInfo.email || "").trim();

    if (!email || !email.includes("@")) {
      throw new CRMError("HubSpot: cannot sync contact — missing or invalid email extracted from transcript", 422);
    }

    const existing = await this.searchContactByEmail(email, auth);
    if (existing) return existing;

    const response = await this.authedFetch(`${this.baseUrl}/crm/v3/objects/contacts`, {
      method: "POST",
      headers: {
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
    }, auth);

    if (response.status === 409) {
      // Search indexing can lag a concurrent contact creation.
      const query = new URLSearchParams({ idProperty: "email" });
      const existingContact = await this.authedFetch(`${this.baseUrl}/crm/v3/objects/contacts/${encodeURIComponent(email)}?${query}`, {
        headers: {},
      }, auth);
      return this.readRecord<HubSpotContact>(existingContact, "getContactByEmail");
    }
    return this.readRecord<HubSpotContact>(response, "createContact");
  }

  private async searchContactByEmail(
    email: string,
    auth: AuthState,
  ): Promise<HubSpotContact | null> {
    const response = await this.authedFetch(`${this.baseUrl}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: {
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
    }, auth);

    if (!response.ok) throw await CRMError.fromResponse("HubSpot", "searchContacts", response);

    const data = (await response.json().catch(() => null)) as {
      results?: HubSpotContact[];
    } | null;

    if (!Array.isArray(data?.results) || (data.results.length && !data.results[0]?.id)) {
      throw new CRMError("HubSpot: searchContacts returned an invalid response", 502);
    }
    return data.results[0] ?? null;
  }

  private async createDeal(call: CRMCall, contactId: string, auth: AuthState): Promise<HubSpotDeal> {
    const closeDate = call.analytics?.timelineMentioned ? call.nextSteps[0]?.date : null;
    const timestamp = closeDate ? Date.parse(closeDate) : NaN;
    const response = await this.authedFetch(`${this.baseUrl}/crm/v3/objects/deals`, {
      method: "POST",
      headers: {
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
    }, auth);

    return this.readRecord<HubSpotDeal>(response, "createDeal");
  }

  private async createNote(call: CRMCall, dealId: string, auth: AuthState) {
    const noteContent = this.formatter.formatNote(call, 'hubspot');
    // Append-only deep-link: never replaces existing note fields.
    const callId = call.id;
    const bodyWithLink = callId
      ? `${noteContent}\nView in Gauge: ${buildCallDeepLink(callId)}`
      : noteContent;

    const response = await this.authedFetch(`${this.baseUrl}/crm/v3/objects/notes`, {
      method: "POST",
      headers: {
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
    }, auth);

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
