import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  auth: { isLoaded: true, isSignedIn: false },
  search: "",
  replace: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => state.auth,
  SignUp: ({ fallbackRedirectUrl }: { fallbackRedirectUrl?: string }) => (
    <div data-testid="clerk-sign-up" data-fallback={fallbackRedirectUrl} />
  ),
  SignOutButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => new URLSearchParams(state.search),
  usePathname: () => "/sign-up",
}));

import SignUpPage from "@/app/sign-up/[[...sign-up]]/page";

describe("sign-up redirect parity with sign-in", () => {
  beforeEach(() => {
    state.auth = { isLoaded: true, isSignedIn: false };
    state.search = "";
    state.replace.mockClear();
  });

  it("defaults fallbackRedirectUrl to /app", () => {
    render(<SignUpPage />);
    expect(screen.getByTestId("clerk-sign-up").getAttribute("data-fallback")).toBe("/app");
  });

  it("passes a safe redirect_url to Clerk sign-up", () => {
    state.search = "redirect_url=%2Fpricing";
    render(<SignUpPage />);
    expect(screen.getByTestId("clerk-sign-up").getAttribute("data-fallback")).toBe("/pricing");
  });

  it("keeps legacy ?redirect= links working", () => {
    state.search = "redirect=%2Fpricing";
    render(<SignUpPage />);
    expect(screen.getByTestId("clerk-sign-up").getAttribute("data-fallback")).toBe("/pricing");
  });

  it.each([
    "redirect_url=https%3A%2F%2Fevil.example%2Fphish",
    "redirect_url=%2F%2Fevil.example",
    "redirect_url=javascript%3Aalert(1)",
    "redirect_url=app%2Fpricing",
  ])("rejects unsafe redirect (%s)", (search) => {
    state.search = search;
    render(<SignUpPage />);
    expect(screen.getByTestId("clerk-sign-up").getAttribute("data-fallback")).toBe("/app");
  });

  it("auto-redirects an already-signed-in visitor to the safe target", async () => {
    state.auth = { isLoaded: true, isSignedIn: true };
    state.search = "redirect_url=%2Fpricing";
    render(<SignUpPage />);
    await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/pricing"));
    expect(screen.getByRole("link", { name: /go to app/i }).getAttribute("href")).toBe("/pricing");
  });

  it("does not auto-redirect a signed-out visitor", () => {
    state.search = "redirect_url=%2Fpricing";
    render(<SignUpPage />);
    expect(state.replace).not.toHaveBeenCalled();
  });
});
