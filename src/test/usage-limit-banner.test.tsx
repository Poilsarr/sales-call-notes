import { describe, it, expect, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import UsageLimitBanner from "@/components/usage-limit-banner";

describe("UsageLimitBanner (D-QUOTA B kept calls vs monthly minutes)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("hides below 80% on both meters and on paid plans", () => {
    const { rerender, container } = render(
      <UsageLimitBanner plan="free" usage={3} limit={5} minuteUsage={100} minuteLimit={300} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(<UsageLimitBanner plan="pro" usage={100} limit="unlimited" minuteUsage={1200} minuteLimit={1200} />);
    expect(container.firstChild).toBeNull();
  });

  it("frames call capacity honestly as kept calls (archived, not deleted) rather than a monthly limit", () => {
    render(<UsageLimitBanner plan="free" usage={4} limit={5} minuteUsage={50} minuteLimit={300} />);
    expect(screen.getByText(/4 of 5/)).toBeInTheDocument();
    expect(screen.getByText(/archived, not deleted/i)).toBeInTheDocument();
    expect(screen.queryByText(/monthly limit/i)).toBeNull();
  });

  it("shows monthly minutes usage accurately when >= 80% of minuteLimit is consumed", () => {
    render(<UsageLimitBanner plan="free" usage={2} limit={5} minuteUsage={255} minuteLimit={300} />);
    expect(screen.getByText(/85%/)).toBeInTheDocument();
    expect(screen.getByText(/255\/300 min/)).toBeInTheDocument();
  });

  it("persists dismiss state cleanly", () => {
    render(<UsageLimitBanner plan="free" usage={5} limit={5} minuteUsage={10} minuteLimit={300} />);
    fireEvent.click(screen.getByRole("button", { name: /dismiss usage banner/i }));
    expect(screen.queryByText(/5 of 5/)).toBeNull();
    expect(localStorage.getItem("usage-upgrade-banner-dismissed")).toBe("true");
  });
});
