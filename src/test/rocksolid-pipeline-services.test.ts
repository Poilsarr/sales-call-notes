import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateClient } = vi.hoisted(() => ({ mockCreateClient: vi.fn() }));

vi.mock("@/lib/openai-client", () => ({ createOpenAIClient: mockCreateClient }));
vi.mock("@/lib/secrets", () => ({ getSecret: (k: string) => process.env[k] || "" }));
vi.mock("@/lib/transcription-options", () => ({ buildTranscriptionPrompt: () => "prompt" }));

import { AnalysisService } from "@/services/ai/analysis";
import { TranscriptionServiceV2 } from "@/services/ai/transcription-v2";
import { extractTranscriptText, fetchRecallTranscript } from "@/services/recall";

const OPENAI_KEY = "sk-proj-openai-key-1234567890abcdef";

function makeClient(content: string) {
  return {
    chat: {
      completions: {
        create: vi.fn().mockResolvedValue({ choices: [{ message: { content } }] }),
      },
    },
    audio: { transcriptions: { create: vi.fn() } },
  };
}

describe("AnalysisService degraded honesty (ROCKSOLID)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
  });

  it("throws ANALYSIS_PARSE_FAILED on malformed JSON instead of zeroed defaults", async () => {
    mockCreateClient.mockImplementation(() => makeClient("this is not json {"));
    const service = new AnalysisService({ openaiKey: OPENAI_KEY });
    await expect(service.analyze("some transcript")).rejects.toThrow(/ANALYSIS_PARSE_FAILED/);
  });

  it("throws ANALYSIS_PARSE_FAILED on empty provider content", async () => {
    mockCreateClient.mockImplementation(() => makeClient(""));
    const service = new AnalysisService({ openaiKey: OPENAI_KEY });
    await expect(service.analyze("some transcript")).rejects.toThrow(/ANALYSIS_PARSE_FAILED/);
  });

  it.each(["{}", "null", '{"executiveSummary":" "}'])("rejects incomplete provider JSON %s", async (content) => {
    mockCreateClient.mockImplementation(() => makeClient(content));
    const service = new AnalysisService({ openaiKey: OPENAI_KEY });
    await expect(service.analyze("some transcript")).rejects.toThrow(/missing executive summary/);
  });
});

describe("TranscriptionServiceV2 non-WAV >25MB (ROCKSOLID)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
    mockCreateClient.mockImplementation(() => makeClient("{}"));
  });

  it("fails with typed TRANSCRIPTION_FILE_TOO_LARGE_UNCONVERTED for >25MB non-WAV", async () => {
    const service = new TranscriptionServiceV2({ openaiKey: OPENAI_KEY });
    const big = Buffer.alloc(26 * 1024 * 1024, 0); // not a WAV header
    await expect(service.transcribe(big, "whisper-1")).rejects.toThrow(
      /TRANSCRIPTION_FILE_TOO_LARGE_UNCONVERTED/
    );
  });
});

describe("extractTranscriptText tolerance (ROCKSOLID)", () => {
  it("passes plain text through", () => {
    expect(extractTranscriptText("Rep: hello\nProspect: hi")).toContain("hello");
  });

  it("extracts {transcript} and nested segment shapes", () => {
    expect(extractTranscriptText(JSON.stringify({ transcript: "Alpha text" }))).toBe("Alpha text");
    expect(extractTranscriptText(JSON.stringify({ data: { text: "Nested text" } }))).toBe("Nested text");
    expect(
      extractTranscriptText(JSON.stringify([{ text: "One" }, { text: "Two" }]))
    ).toContain("One");
  });

  it("joins word arrays", () => {
    const raw = JSON.stringify({ words: [{ word: "hello" }, { word: "world", speaker: 0 }, { word: "again", speaker: 1 }] });
    const out = extractTranscriptText(raw);
    expect(out).toContain("hello world");
    expect(out).toContain("again");
  });

  it("strips VTT/SRT timing lines, cue ids and tags", () => {
    const vtt = "WEBVTT\n\n1\n00:00.000 --> 00:02.000\n<v Speaker>Hi <b>there</b></v>\n";
    const out = extractTranscriptText(vtt);
    expect(out).not.toContain("-->");
    expect(out).not.toContain("<b>");
    expect(out).toContain("Hi there");
  });

  it("returns empty for JSON without transcript fields (caller must fail honestly)", () => {
    expect(extractTranscriptText(JSON.stringify({ id: "rb_1", status: "joining" }))).toBe("");
    expect(extractTranscriptText("")).toBe("");
  });
});

describe("fetchRecallTranscript (ROCKSOLID)", () => {
  it("fetches with an AbortSignal timeout and extracts text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ transcript: "Fetched text" }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchRecallTranscript("https://example.com/t.json")).resolves.toBe("Fetched text");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/t.json",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("throws on HTTP failure instead of returning empty success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("no", { status: 404 })));
    await expect(fetchRecallTranscript("https://example.com/missing")).rejects.toThrow(/404/);
  });
});
