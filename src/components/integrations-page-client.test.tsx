import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import IntegrationsPageClient from "@/components/integrations-page-client";
import { toast } from "sonner";

// The page's actions navigate via useRouter().replace; hoist the mock
// so assertions can inspect exactly where it was pointed. The search
// params are read from a mutable holder so tests can simulate
// OAuth callback URLs (e.g. ?google=connected). Auth + pathname are also
// mutable so tests can simulate signed-out bounces and intent URLs.
const { replaceMock, searchParamsMock, authMock, pathnameMock } = vi.hoisted(() => ({
  replaceMock: vi.fn(),
  searchParamsMock: { params: new URLSearchParams() },
  authMock: { isLoaded: true, isSignedIn: true },
  pathnameMock: { value: "/integrations" },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn() }),
  useSearchParams: () => searchParamsMock.params,
  usePathname: () => pathnameMock.value,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => authMock,
}));

vi.mock("@/components/nav", () => ({
  default: () => <nav data-testid="nav-mock" />,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

// jsdom has no IntersectionObserver; the page instantiates one to
// drive the .reveal scroll-in animation. Provide a no-op stub.
class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

// The GET /api/integrations response the component consumes:
// `data.integrations` must be the full provider-status record (see
// src/app/api/integrations/route.ts serializeStatuses → the component
// calls setProviderStates(data.integrations)).
const providerState = (overrides: Record<string, unknown> = {}) => ({
  connected: false,
  enabled: false,
  syncedAt: null,
  configured: false,
  ...overrides,
});

const unconfiguredStates = {
  hubspot: providerState(),
  salesforce: providerState(),
  teams: providerState(),
  slack: providerState(),
  google_calendar: providerState(),
};

const okResponse = (payload: unknown) =>
  ({
    ok: true,
    status: 200,
    json: async () => payload,
  }) as Response;

describe("IntegrationsPageClient", () => {
  beforeEach(() => {
    replaceMock.mockReset();
    searchParamsMock.params = new URLSearchParams();
    authMock.isLoaded = true;
    authMock.isSignedIn = true;
    pathnameMock.value = "/integrations";
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    globalThis.IntersectionObserver = IntersectionObserverStub as unknown as typeof IntersectionObserver;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the hero, nav, and the integrations grid", async () => {
    vi.mocked(fetch).mockResolvedValue(
      okResponse({ integrations: unconfiguredStates, configuredProviders: {} })
    );

    render(<IntegrationsPageClient />);

    expect(screen.getByTestId("nav-mock")).toBeInTheDocument();
    expect(screen.getByText("Connect your stack")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "HubSpot" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Salesforce" })).toBeInTheDocument();
    // Drain the on-mount /api/integrations fetch so the state update
    // happens inside the test (no act() warning). Unconfigured providers
    // render disabled Connect buttons (no dead-end settings redirect).
    await screen.findAllByRole("button", { name: /^connect$/i });
  });

  it("starts the OAuth flow from a configured CRM card's Connect button", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        okResponse({
          integrations: {
            ...unconfiguredStates,
            salesforce: providerState({ configured: true }),
          },
          configuredProviders: {},
        })
      )
      .mockResolvedValueOnce(
        okResponse({ authUrl: "https://test.salesforce.com/services/oauth2/authorize?x=1" })
      );

    const realLocation = window.location;
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      value: { ...realLocation, assign: assignMock },
      writable: true,
    });

    try {
      render(<IntegrationsPageClient />);

      const heading = await screen.findByRole("heading", { name: "Salesforce" });
      const card = heading.closest(".doppel-outer-dark, .doppel-outer") as HTMLElement;
      fireEvent.click(within(card).getByRole("button", { name: /^connect$/i }));

      await waitFor(() => {
        expect(fetch).toHaveBeenCalledWith("/api/integrations?action=auth-url&provider=salesforce");
      });
      await waitFor(() => {
        expect(assignMock).toHaveBeenCalledWith(
          "https://test.salesforce.com/services/oauth2/authorize?x=1"
        );
      });
      expect(replaceMock).not.toHaveBeenCalledWith("/settings?tab=integrations");
    } finally {
      Object.defineProperty(window, "location", { value: realLocation, writable: true });
    }
  });

  it("shows an honest server-credentials hint instead of a dead-end settings link", async () => {
    vi.mocked(fetch).mockResolvedValue(
      okResponse({ integrations: unconfiguredStates, configuredProviders: {} })
    );

    render(<IntegrationsPageClient />);

    const hints = await screen.findAllByText(/server oauth credentials are not set/i);
    // One per unconfigured provider card (hubspot, salesforce, teams, slack, google_calendar).
    expect(hints).toHaveLength(5);
    expect(screen.queryByRole("link", { name: /add oauth credentials/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /add credentials/i })).toBeNull();
  });

  it("renders Connected + Disconnect (no Manage detour) for a connected CRM", async () => {
    vi.mocked(fetch).mockResolvedValue(
      okResponse({
        integrations: {
          ...unconfiguredStates,
          hubspot: providerState({
            connected: true,
            enabled: true,
            syncedAt: new Date().toISOString(),
            configured: true,
          }),
        },
        configuredProviders: { hubspot: true, salesforce: false, teams: false, slack: false },
      })
    );

    render(<IntegrationsPageClient />);

    const heading = await screen.findByRole("heading", { name: "HubSpot" });
    const card = heading.closest(".doppel-outer-dark, .doppel-outer") as HTMLElement;
    // Connected status + Disconnect button, and no Manage/Add-credentials
    // detour to settings.
    expect(within(card).getByText("Connected")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /disconnect/i })).toBeInTheDocument();
    expect(within(card).queryByRole("link", { name: /manage/i })).toBeNull();
    expect(within(card).queryByRole("button", { name: /add credentials/i })).toBeNull();

    expect(screen.queryByText("Sync CRM")).toBeNull();
    expect(screen.queryByText(/CRM sync started/)).toBeNull();
  });

  it("handles ?google=connected with a success toast and refetches the integration list", async () => {
    vi.mocked(fetch).mockResolvedValue(
      okResponse({ integrations: unconfiguredStates, configuredProviders: {} })
    );

    searchParamsMock.params = new URLSearchParams("google=connected");
    render(<IntegrationsPageClient />);

    // Success toast fires (and no generic error toast).
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Google Calendar connected");
    });
    expect(toast.error).not.toHaveBeenCalled();

    // On-mount list load + the callback-triggered refetch = 2 calls to the
    // list endpoint.
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
    });
    expect(fetch).toHaveBeenNthCalledWith(1, "/api/integrations", expect.objectContaining({ cache: "no-store" }));
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/integrations", expect.objectContaining({ cache: "no-store" }));

    // The callback param is cleared so it is not re-processed on re-render.
    expect(replaceMock).toHaveBeenCalledWith("/integrations");
  });

  it("renders the Google Calendar provider card as a live provider", async () => {
    vi.mocked(fetch).mockResolvedValue(
      okResponse({
        integrations: {
          ...unconfiguredStates,
          google_calendar: providerState({ configured: true }),
        },
        configuredProviders: {},
      })
    );

    render(<IntegrationsPageClient />);

    const heading = await screen.findByRole("heading", { name: "Google Calendar" });
    expect(heading).toBeInTheDocument();

    const card = heading.closest(".doppel-outer-dark, .doppel-outer") as HTMLElement;
    // Live provider badge, an actionable Connect button, and no "Coming Soon".
    expect(within(card).getByText("Live")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /connect/i })).toBeInTheDocument();
    expect(within(card).queryByText("Coming Soon")).toBeNull();
  });

  it("redirects signed-out users to /sign-in with redirect_url preserving intent", async () => {
    authMock.isLoaded = true;
    authMock.isSignedIn = false;
    pathnameMock.value = "/integrations";
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: "Unauthorized" }),
    } as Response);

    render(<IntegrationsPageClient />);

    // Settle-retry: the bounce fires only after auth is loaded and the
    // initial fetch has settled (failed here), and it preserves intent.
    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith(
        `/sign-in?redirect_url=${encodeURIComponent("/integrations")}`
      );
    });
    expect(toast.error).toHaveBeenCalled();
  });

  it("preserves the query string in redirect_url", async () => {
    authMock.isLoaded = true;
    authMock.isSignedIn = false;
    pathnameMock.value = "/integrations";
    searchParamsMock.params = new URLSearchParams("foo=bar");
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: "Unauthorized" }),
    } as Response);

    render(<IntegrationsPageClient />);

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith(
        `/sign-in?redirect_url=${encodeURIComponent("/integrations?foo=bar")}`
      );
    });
  });

  it("does not bounce signed-in users", async () => {
    authMock.isLoaded = true;
    authMock.isSignedIn = true;
    vi.mocked(fetch).mockResolvedValue(
      okResponse({ integrations: unconfiguredStates, configuredProviders: {} })
    );

    render(<IntegrationsPageClient />);

    // Let the on-mount fetch settle, then assert no sign-in bounce.
    await screen.findAllByRole("button", { name: /^connect$/i });
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    expect(replaceMock).not.toHaveBeenCalledWith(expect.stringContaining("/sign-in"));
  });

  it("stays when the fetch succeeds despite transient signed-out auth (settle-retry)", async () => {
    authMock.isLoaded = true;
    authMock.isSignedIn = false;
    pathnameMock.value = "/integrations";
    vi.mocked(fetch).mockResolvedValue(
      okResponse({ integrations: unconfiguredStates, configuredProviders: {} })
    );

    render(<IntegrationsPageClient />);

    // A successful fetch proves the session is valid — no bounce even
    // though Clerk transiently reports signed-out.
    await screen.findAllByRole("button", { name: /^connect$/i });
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    expect(replaceMock).not.toHaveBeenCalledWith(expect.stringContaining("/sign-in"));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("allows saving Microsoft Teams Planner planId directly on the Integrations card", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        okResponse({
          integrations: {
            ...unconfiguredStates,
            teams: providerState({ connected: true, enabled: true, configured: true, planId: "plan-old" }),
          },
          configuredProviders: {},
        })
      )
      .mockResolvedValueOnce(
        okResponse({ success: true, provider: "teams", planId: "plan-new-123" })
      );

    render(<IntegrationsPageClient />);
    const input = await screen.findByLabelText("Planner Plan ID");
    expect(input).toHaveValue("plan-old");
    fireEvent.change(input, { target: { value: "plan-new-123" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/integrations",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ provider: "teams", planId: "plan-new-123" }),
        }),
      );
    });
    expect(toast.success).toHaveBeenCalledWith("Microsoft Planner plan ID saved");
  });

  it("does not redirect on transient API 401 for signed-in users — toasts instead", async () => {
    authMock.isLoaded = true;
    authMock.isSignedIn = true;
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: "Unauthorized" }),
    } as Response);

    render(<IntegrationsPageClient />);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    expect(replaceMock).not.toHaveBeenCalledWith(expect.stringContaining("/sign-in"));
  });
});
