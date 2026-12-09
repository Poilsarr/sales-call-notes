import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import OnboardingPage from "@/app/onboarding/page";

const ONBOARDING_PATH = join(process.cwd(), "src/app/onboarding/page.tsx");

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn<(key: string) => string | null>((key: string) => store[key] ?? null),
    setItem: vi.fn<(key: string, value: string) => void>((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn<(key: string) => void>((key: string) => {
      delete store[key];
    }),
    clear: vi.fn<() => void>(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(window, "localStorage", { value: localStorageMock, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, configurable: true });

describe("Onboarding Page — Source Code Structure & Theme Gate", () => {
  it("page file exists", () => {
    expect(existsSync(ONBOARDING_PATH)).toBe(true);
  });

  it("applies obsidian dark theme and eliminates white flashbang", () => {
    const src = readFileSync(ONBOARDING_PATH, "utf8");
    // Main container uses obsidian dark background
    expect(src).toContain("bg-linear-black text-white");
    // Cards and borders use dark theme tokens
    expect(src).toContain("border-linear-secondary");
    // No light theme flashbang on the main container
    expect(src).not.toContain('className="min-h-screen bg-white text-gray-900"');
  });

  it("wires audio upload and analysis pipeline correctly", () => {
    const src = readFileSync(ONBOARDING_PATH, "utf8");
    // TranscriptionProgress component integration
    expect(src).toContain('from "@/components/transcription-progress"');
    expect(src).toContain("<TranscriptionProgress");
    // compressAudio for > 50MB
    expect(src).toContain('from "@/lib/audio-compress"');
    expect(src).toContain("compressAudio");
    expect(src).toMatch(/fileSizeMB\s*>\s*50/);
    // Multipart <= 4MB branch
    expect(src).toMatch(/fileSizeMB\s*<=\s*BLOB_LIMIT_MB/);
    expect(src).toContain("/api/analyze");
    // Presigned upload > 4MB branch
    expect(src).toContain("/api/upload-url");
    // Handles all processing stages
    expect(src).toContain("uploading");
    expect(src).toContain("transcribing");
    expect(src).toContain("analyzing");
    expect(src).toContain("done");
    expect(src).toContain("error");
  });

  it("offers View Call Notes to /app/calls/[id] and Go to Dashboard in Step 2", () => {
    const src = readFileSync(ONBOARDING_PATH, "utf8");
    expect(src).toContain("/app/calls/");
    expect(src).toContain("View Call Notes");
    expect(src).toContain("Go to Dashboard");
    expect(src).toContain("markOnboarded");
  });
});

describe("Onboarding Page — React Component Flow", () => {
  const originalLocation = window.location;
  const mockFetch = vi.fn();

  beforeEach(() => {
    localStorageMock.clear();
    vi.clearAllMocks();
    mockFetch.mockReset();
    globalThis.fetch = mockFetch;

    // Mock window.location
    delete (window as any).location;
    (window as any).location = {
      ...originalLocation,
      href: "",
    };
  });

  afterEach(() => {
    (window as any).location = originalLocation;
  });

  it("renders Welcome step and advances to Step 1 on click", async () => {
    render(React.createElement(OnboardingPage));

    expect(await screen.findByText("Get to your first call summary in 2 minutes.")).toBeDefined();
    expect(screen.getByText("Welcome")).toBeDefined();

    const getStartedBtn = screen.getByRole("button", { name: /get started/i });
    fireEvent.click(getStartedBtn);

    expect(await screen.findByText("Drop a sample call recording.")).toBeDefined();
    expect(screen.getByText("Step 1 of 2")).toBeDefined();
    expect(localStorageMock.setItem).toHaveBeenCalledWith("callnote_onboarding_step", "1");
  });

  it("allows selecting an audio file and triggers upload & analysis", async () => {
    mockFetch.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : url.toString();
      if (u === "/api/analyze") {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({
            id: "call-test-123",
            summary: "Prospect interested in annual enterprise plan with 50 seats.",
            actionItems: ["Send proposal by Friday", "Schedule security review"],
          }),
        } as unknown as Response;
      }
      if (u === "/api/user") {
        return { ok: true, json: async () => ({ success: true }) } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    });

    // Start directly at Step 1
    localStorageMock.getItem.mockImplementation((k: string) => (k === "callnote_onboarding_step" ? "1" : null));
    render(React.createElement(OnboardingPage));

    expect(await screen.findByText("Drop a sample call recording.")).toBeDefined();

    // Select a mock 2MB audio file (<= 4MB direct path)
    const file = new File(["dummy audio bytes"], "test-call.mp3", { type: "audio/mp3" });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeDefined();

    fireEvent.change(fileInput, { target: { files: [file] } });

    // File name is displayed
    expect(await screen.findByText("test-call.mp3")).toBeDefined();

    // Click Upload & Transcribe
    const uploadBtn = screen.getByRole("button", { name: /upload & transcribe/i });
    fireEvent.click(uploadBtn);

    // /api/analyze was called
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/analyze",
        expect.objectContaining({ method: "POST" })
      );
    });

    // Call ID is stored in localStorage
    await waitFor(() => {
      expect(localStorageMock.setItem).toHaveBeenCalledWith("callnote_onboarding_call_id", "call-test-123");
    });
  });

  it("displays call preview in Step 2 and allows navigating to call notes", async () => {
    localStorageMock.getItem.mockImplementation((k: string) => {
      if (k === "callnote_onboarding_step") return "2";
      if (k === "callnote_onboarding_call_id") return "call-xyz-789";
      if (k === "callnote_onboarding_call_summary") return "Executive summary: Deal closed for $40k ARR.";
      return null;
    });

    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    } as unknown as Response);

    render(React.createElement(OnboardingPage));

    expect(await screen.findByText("You're set. Welcome to Gauge.")).toBeDefined();
    expect(screen.getByText("First Call Processed")).toBeDefined();
    expect(screen.getByText(/Executive summary: Deal closed for \$40k ARR\./)).toBeDefined();

    const viewNotesBtn = screen.getByRole("button", { name: /view call notes/i });
    fireEvent.click(viewNotesBtn);

    // markOnboarded PATCH called
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/user",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ hasOnboarded: true }),
      })
    );

    // Directed to the call notes route
    expect(window.location.href).toBe("/app/calls/call-xyz-789");
  });

  it("skip onboarding marks user as onboarded and routes to /app", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    } as unknown as Response);

    render(React.createElement(OnboardingPage));

    const skipBtn = await screen.findByRole("button", { name: /skip onboarding/i });
    fireEvent.click(skipBtn);

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/user",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ hasOnboarded: true }),
      })
    );
    expect(window.location.href).toBe("/app");
    expect(localStorageMock.setItem).toHaveBeenCalledWith("callnote_onboarding_step", "2");
  });
});
