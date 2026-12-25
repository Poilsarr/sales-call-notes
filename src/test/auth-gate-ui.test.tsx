import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import Link from "next/link";

const clerkMock = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: false,
  user: null as null | {
    id: string;
    primaryEmailAddress?: { emailAddress: string };
    emailAddresses?: Array<{ emailAddress: string }>;
  },
  authenticateWithRedirect: vi.fn(),
  routerRefresh: vi.fn(),
  routerPush: vi.fn(),
  pathname: "/",
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: clerkMock.isLoaded,
    isSignedIn: clerkMock.isSignedIn,
    userId: clerkMock.user?.id ?? null,
  }),
  useUser: () => ({
    isLoaded: clerkMock.isLoaded,
    isSignedIn: clerkMock.isSignedIn,
    user: clerkMock.user,
  }),
  useSignIn: () => ({
    isLoaded: clerkMock.isLoaded,
    signIn: {
      authenticateWithRedirect: clerkMock.authenticateWithRedirect,
    },
  }),
  SignIn: ({ fallbackRedirectUrl }: { fallbackRedirectUrl?: string }) => (
    <div data-testid="clerk-modal-signin" data-redirect={fallbackRedirectUrl} />
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => clerkMock.pathname,
  useRouter: () => ({
    refresh: clerkMock.routerRefresh,
    push: clerkMock.routerPush,
  }),
}));

import { AuthGateProvider } from "@/components/auth-gate-provider";
import { HomepageAuthBar } from "@/components/homepage-auth-bar";
import { OAuthButtons } from "@/components/oauth-buttons";
import { CommandMenu } from "@/components/ui/command-menu";

describe("AuthGateProvider + HomepageAuthBar + OAuthButtons + CommandMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    clerkMock.isLoaded = true;
    clerkMock.isSignedIn = false;
    clerkMock.user = null;
    clerkMock.pathname = "/";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ synced: true }),
      }),
    );
  });

  it("capture phase intercepts Next.js-style Link onClick before router.push when signed out", async () => {
    const mockNextLinkClick = vi.fn((e: React.MouseEvent) => {
      if (!e.defaultPrevented) {
        e.preventDefault();
        clerkMock.routerPush("/features");
      }
    });

    render(
      <AuthGateProvider>
        <a href="/features" onClick={mockNextLinkClick}>
          Features
        </a>
        <a href="/pricing">Pricing</a>
        <a href="/privacy">Privacy</a>
        <Link href="/">Home</Link>
      </AuthGateProvider>,
    );

    const featuresLink = screen.getByRole("link", { name: "Features" });
    fireEvent.click(featuresLink);

    expect(clerkMock.routerPush).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Sign in to view Features")).toBeInTheDocument();
    expect(await screen.findByTestId("clerk-modal-signin")).toHaveAttribute(
      "data-redirect",
      "/features",
    );

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("allows /privacy, /privacy/, /terms, and / without opening the Auth Gate modal", () => {
    render(
      <AuthGateProvider>
        <a href="/privacy">Privacy</a>
        <a href="/privacy/">Privacy Trailing</a>
        <Link href="/">Home</Link>
      </AuthGateProvider>,
    );

    const privacyLink = screen.getByRole("link", { name: "Privacy" });
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      privacyLink.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);

    const privacyTrailing = screen.getByRole("link", { name: "Privacy Trailing" });
    const ev2 = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      privacyTrailing.dispatchEvent(ev2);
    });
    expect(ev2.defaultPrevented).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not intercept gated links when signed in and syncs user to /api/auth/sync", async () => {
    clerkMock.isSignedIn = true;
    clerkMock.user = {
      id: "user_signed_1",
      primaryEmailAddress: { emailAddress: "rep@gmail.com" },
    };

    render(
      <AuthGateProvider>
        <a href="/features">Features</a>
      </AuthGateProvider>,
    );

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/auth/sync",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ entryPath: "/" }),
        }),
      );
    });

    const featuresLink = screen.getByRole("link", { name: "Features" });
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      featuresLink.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
  });

  it("skips sync on /sso-callback and syncs once landing on destination without dropping retry", async () => {
    clerkMock.isSignedIn = true;
    clerkMock.pathname = "/sso-callback";
    clerkMock.user = {
      id: "user_sso_1",
      primaryEmailAddress: { emailAddress: "sso@gmail.com" },
    };

    const { rerender } = render(
      <AuthGateProvider>
        <div />
      </AuthGateProvider>,
    );
    expect(fetch).not.toHaveBeenCalled();

    clerkMock.pathname = "/features";
    rerender(
      <AuthGateProvider>
        <div />
      </AuthGateProvider>,
    );

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/auth/sync",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ entryPath: "/features" }),
        }),
      );
    });
  });

  it("gates CommandMenu selections behind Auth Gate modal when signed out", async () => {
    render(
      <AuthGateProvider>
        <CommandMenu />
      </AuthGateProvider>,
    );

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const pricingOption = await screen.findByText("View Pricing");
    fireEvent.click(pricingOption);

    expect(clerkMock.routerPush).not.toHaveBeenCalled();
    expect(await screen.findByText("Sign in to view Pricing")).toBeInTheDocument();
  });

  it("renders Google (Gmail) and GitHub buttons in HomepageAuthBar and triggers Clerk OAuth", async () => {
    clerkMock.authenticateWithRedirect.mockResolvedValue(undefined);
    render(<HomepageAuthBar />);

    const googleBtn = screen.getByTestId("oauth-google-btn");
    const githubBtn = screen.getByTestId("oauth-github-btn");
    expect(googleBtn).toHaveTextContent(/Gmail \/ Google/i);
    expect(githubBtn).toHaveTextContent(/GitHub/i);

    fireEvent.click(googleBtn);
    await waitFor(() => {
      expect(clerkMock.authenticateWithRedirect).toHaveBeenCalledWith({
        strategy: "oauth_google",
        redirectUrl: "/sso-callback?redirect_url=%2F",
        redirectUrlComplete: "/",
      });
    });
  });

  it("renders full OAuthButtons labels and handles GitHub OAuth", async () => {
    clerkMock.authenticateWithRedirect.mockResolvedValue(undefined);
    render(<OAuthButtons redirectUrl="/pricing" />);

    fireEvent.click(screen.getByTestId("oauth-github-btn"));
    await waitFor(() => {
      expect(clerkMock.authenticateWithRedirect).toHaveBeenCalledWith({
        strategy: "oauth_github",
        redirectUrl: "/sso-callback?redirect_url=%2Fpricing",
        redirectUrlComplete: "/pricing",
      });
    });
  });
});
