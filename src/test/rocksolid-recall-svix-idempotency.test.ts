import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

const mocks = vi.hoisted(() => ({
  callCreate: vi.fn(),
  callFindFirst: vi.fn(),
  callFindUnique: vi.fn(),
  callUpdate: vi.fn(),
  botFindFirst: vi.fn(),
  botUpdate: vi.fn(),
  analyze: vi.fn(),
  emitMeetingReady: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    call: {
      create: mocks.callCreate,
      findFirst: mocks.callFindFirst,
      findUnique: mocks.callFindUnique,
      update: mocks.callUpdate,
    },
    botSession: { findFirst: mocks.botFindFirst, update: mocks.botUpdate },
  },
}));
vi.mock("@/services/ai/analysis", () => ({
  AnalysisService: class MockAnalysis {
    analyze = mocks.analyze;
  },
}));
vi.mock("@/lib/meeting-events", () => ({ emitMeetingReady: mocks.emitMeetingReady }));

vi.stubGlobal("fetch", mocks.fetch);

import { POST as RecallPOST } from "@/app/api/webhooks/recall/route";
import {
  verifySvixSignature,
  verifyRecallSignature,
  fetchRecallTranscriptFromApi,
  extractTranscriptText,
} from "@/services/recall";

const SVIX_KEY_TEXT = "0123456789abcdef0123456789abcdef";
const SVIX_SECRET = `whsec_${Buffer.from(SVIX_KEY_TEXT, "utf8").toString("base64")}`;
const RAW_SECRET = "raw-legacy-webhook-secret";

const ANALYSIS = {
  executiveSummary: "Summary text",
  salesScorecard: { overallScore: 72 },
  commitments: [],
  actionItems: [],
  nextSteps: [],
};

function svixKey(secret: string): Buffer {
  return secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf8");
}

function svixSignature(
  raw: string,
  opts: { id?: string; timestamp?: number; secret?: string } = {},
): string {
  const id = opts.id ?? "msg_1";
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const secret = opts.secret ?? SVIX_SECRET;
  const sig = createHmac("sha256", svixKey(secret)).update(`${id}.${timestamp}.${raw}`, "utf8").digest("base64");
  return `v1,${sig}`;
}

function svixRequest(
  raw: string,
  opts: {
    id?: string;
    timestamp?: number;
    signature?: string;
    secret?: string;
  } = {},
): Request {
  const id = opts.id ?? "msg_1";
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = opts.signature ?? svixSignature(raw, { id, timestamp, secret: opts.secret });
  return new Request("http://x/api/webhooks/recall", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": String(timestamp),
      "svix-signature": signature,
    },
    body: raw,
  });
}

function legacyRequest(raw: string, secret: string = RAW_SECRET): Request {
  const sig = createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return new Request("http://x/api/webhooks/recall", {
    method: "POST",
    headers: { "content-type": "application/json", "x-recall-signature": sig },
    body: raw,
  });
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: "bs_1",
    recallBotId: "rb_1",
    teamId: "t_1",
    userId: "u_1",
    title: "Sync",
    status: "pending",
    transcriptUrl: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RECALL_WEBHOOK_SECRET = SVIX_SECRET;
  delete process.env.RECALL_API_KEY;
  mocks.botFindFirst.mockResolvedValue(session());
  mocks.botUpdate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "bs_1",
    ...args.data,
  }));
  mocks.callFindUnique.mockResolvedValue(null);
  mocks.callFindFirst.mockResolvedValue(null);
  mocks.callUpdate.mockImplementation(async (args: { where: { id: string }; data: Record<string, unknown> }) => ({
    id: args.where.id,
    ...args.data,
  }));
  mocks.callCreate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "call_1",
    ...args.data,
  }));
  mocks.analyze.mockResolvedValue(ANALYSIS);
  mocks.emitMeetingReady.mockResolvedValue({ enqueued: 1 });
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url.startsWith("https://api.recall.ai/")) {
      return new Response(JSON.stringify({ id: "tr_1", transcript: "Alice: Hello\nBob: Hi there" }), {
        status: 200,
      });
    }
    return new Response("Alice: Hello\nBob: Hi there", { status: 200 });
  });
});

describe("verifySvixSignature (R1)", () => {
  it("accepts a valid whsec_ signature and ignores extra bad entries", () => {
    const raw = JSON.stringify({ event: "bot.done" });
    const ts = Math.floor(Date.now() / 1000);
    const good = svixSignature(raw, { id: "msg_9", timestamp: ts });
    expect(
      verifySvixSignature(raw, {
        id: "msg_9",
        timestamp: String(ts),
        signature: `v1,AAAA ${good}`,
      }),
    ).toBe(true);
  });

  it("rejects wrong signatures, stale timestamps and missing headers", () => {
    const raw = JSON.stringify({ event: "bot.done" });
    const ts = Math.floor(Date.now() / 1000);
    const good = svixSignature(raw, { id: "msg_1", timestamp: ts });
    expect(
      verifySvixSignature(raw, {
        id: "msg_1",
        timestamp: String(ts),
        signature: good.replace(/v1,./, "v1,B"),
      }),
    ).toBe(false);
    // 6 minutes old → outside the 5-minute tolerance.
    expect(
      verifySvixSignature(
        raw,
        { id: "msg_1", timestamp: String(ts - 360), signature: good },
        Date.now(),
      ),
    ).toBe(false);
    expect(verifySvixSignature(raw, { id: "msg_1", timestamp: String(ts), signature: null })).toBe(false);
    expect(verifySvixSignature(raw, {})).toBe(false);
  });

  it("supports a non-whsec_ secret as raw-string HMAC key", () => {
    const raw = JSON.stringify({ event: "bot.done" });
    const ts = Math.floor(Date.now() / 1000);
    process.env.RECALL_WEBHOOK_SECRET = RAW_SECRET;
    const sig = svixSignature(raw, { id: "msg_raw", timestamp: ts, secret: RAW_SECRET });
    expect(
      verifySvixSignature(raw, { id: "msg_raw", timestamp: String(ts), signature: sig }),
    ).toBe(true);
    // Legacy body-only HMAC verification remains intact for custom senders.
    const legacySig = createHmac("sha256", RAW_SECRET).update(raw, "utf8").digest("hex");
    expect(verifyRecallSignature(raw, legacySig)).toBe(true);
  });
});

describe("POST /api/webhooks/recall Svix + native payloads (R1)", () => {
  it("rejects an invalid Svix signature before any lookup", async () => {
    const raw = JSON.stringify({ event_type: "bot.done", data: { bot: { id: "rb_1" } } });
    const res = await RecallPOST(svixRequest(raw, { signature: "v1,invalid" }));
    expect(res.status).toBe(401);
    expect(mocks.botFindFirst).not.toHaveBeenCalled();
  });

  it("verifies Svix and maps native event_type + data.bot.id + data.transcript.id via Recall API", async () => {
    process.env.RECALL_API_KEY = "recall-test-key";
    const raw = JSON.stringify({
      event_type: "transcript.done",
      data: { bot: { id: "rb_1" }, transcript: { id: "tr_1" } },
    });
    const res = await RecallPOST(svixRequest(raw));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(true);
    expect(body.callId).toBe("call_1");
    expect(mocks.botFindFirst).toHaveBeenCalledWith({ where: { recallBotId: "rb_1" } });
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://api.recall.ai/api/v1/transcript/tr_1/",
      expect.objectContaining({ headers: { Authorization: "Token recall-test-key" } }),
    );
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.transcript).toContain("Alice: Hello");
    expect(data.recallBotSessionId).toBe("bs_1");
    expect(data.tags).toBe("recall-bot:bs_1");
    expect(data.source).toBe("recall");
  });

  it("falls back to the Recall bot endpoint transcript download_url", async () => {
    process.env.RECALL_API_KEY = "recall-test-key";
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url === "https://api.recall.ai/api/v1/bot/rb_1/") {
        return new Response(
          JSON.stringify({
            id: "rb_1",
            recordings: [
              {
                media_shortcuts: {
                  transcript: { data: { download_url: "https://cdn.recall.example/t.json" } },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://cdn.recall.example/t.json") {
        return new Response("Rep: hello\nProspect: budget approved", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    const raw = JSON.stringify({
      event_type: "bot.done",
      data: { bot_id: "rb_1" },
    });
    const res = await RecallPOST(svixRequest(raw));
    expect(res.status).toBe(200);
    expect((await res.json()).imported).toBe(true);
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://api.recall.ai/api/v1/bot/rb_1/",
      expect.anything(),
    );
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://cdn.recall.example/t.json",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.callCreate.mock.calls[0][0].data.transcript).toContain("budget approved");
  });

  it("keeps legacy HMAC verification working when no svix headers are present", async () => {
    process.env.RECALL_WEBHOOK_SECRET = RAW_SECRET;
    const raw = JSON.stringify({
      event: "bot.done",
      recallBotId: "rb_1",
      transcriptUrl: "https://example.com/t.txt",
    });
    const res = await RecallPOST(legacyRequest(raw));
    expect(res.status).toBe(200);
    expect((await res.json()).imported).toBe(true);
  });

  it("maps native bot.failed to failed + 200", async () => {
    const raw = JSON.stringify({ event_type: "bot.failed", data: { bot: { id: "rb_1" } } });
    const res = await RecallPOST(svixRequest(raw));
    expect(res.status).toBe(200);
    expect(mocks.botUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) }),
    );
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("returns 503 + records pending/error when Recall API retrieval fails", async () => {
    process.env.RECALL_API_KEY = "recall-test-key";
    mocks.fetch.mockResolvedValue(new Response("boom", { status: 500 }));
    const raw = JSON.stringify({
      event_type: "transcript.done",
      data: { bot: { id: "rb_1" }, transcript_id: "tr_1" },
    });
    const res = await RecallPOST(svixRequest(raw));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.imported).toBe(false);
    const upd = mocks.botUpdate.mock.calls.at(-1)?.[0];
    expect(upd.data.status).toBe("pending");
    expect(String(upd.data.error)).toContain("500");
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("fetchRecallTranscriptFromApi throws when no key or ids are available", async () => {
    delete process.env.RECALL_API_KEY;
    await expect(fetchRecallTranscriptFromApi({ botId: "rb_1" })).rejects.toThrow(/RECALL_API_KEY/);
    process.env.RECALL_API_KEY = "k";
    await expect(fetchRecallTranscriptFromApi({})).rejects.toThrow(/botId or transcriptId/);
  });

  it("retains speaker labels from Recall word runs (R5)", () => {
    const labeled = extractTranscriptText(
      JSON.stringify({
        words: [
          { text: "Alice", speaker: "Alice" },
          { text: "here", speaker: "Alice" },
          { text: "Bob", speaker: "Bob" },
          { text: "speaking", speaker: "Bob" },
        ],
      }),
    );
    expect(labeled).toContain("Alice: Alice here");
    expect(labeled).toContain("Bob: Bob speaking");

    // Parent-level speaker + Recall transcript word `text` keys.
    const nested = extractTranscriptText(
      JSON.stringify({
        transcript: [
          { speaker: "Rep", words: [{ text: "hello" }, { text: "there" }] },
          { speaker: "Prospect", words: [{ text: "approved" }] },
        ],
      }),
    );
    expect(nested.split("\n")).toEqual(["Rep: hello there", "Prospect: approved"]);
  });
});

describe("POST /api/webhooks/recall idempotency on Call.recallBotSessionId (R3)", () => {
  const donePayload = JSON.stringify({
    event: "bot.done",
    recallBotId: "rb_1",
    transcriptUrl: "https://example.com/t.txt",
  });

  it("sequential replay returns the existing call without fetching/creating", async () => {
    mocks.botFindFirst.mockResolvedValue(session({ status: "done" }));
    mocks.callFindUnique.mockResolvedValueOnce({ id: "call_prev", summary: "existing summary" });
    const res = await RecallPOST(svixRequest(donePayload));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      imported: true,
      callId: "call_prev",
      analysisAvailable: true,
    });
    expect(mocks.callFindUnique).toHaveBeenCalledWith({
      where: { recallBotSessionId: "bs_1" },
      select: { id: true, summary: true },
    });
    expect(mocks.callFindFirst).not.toHaveBeenCalled();
    expect(mocks.callCreate).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.botUpdate).not.toHaveBeenCalled();
  });

  it("concurrent P2002 converges on the winner refetched by recallBotSessionId", async () => {
    mocks.callFindUnique
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce({ id: "winner_1", summary: null }); // refetch after P2002
    mocks.callCreate.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed on the fields: (`recallBotSessionId`)"), {
        code: "P2002",
      }),
    );
    const res = await RecallPOST(svixRequest(donePayload));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      imported: true,
      callId: "winner_1",
      analysisAvailable: false,
      analysisDegraded: true,
    });
    expect(mocks.callCreate).toHaveBeenCalledTimes(1);
    expect(mocks.callFindUnique).toHaveBeenCalledTimes(2);
    expect(mocks.botUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "done" }) }),
    );
  });

  it("heals a legacy tags-only row onto recallBotSessionId and returns it", async () => {
    mocks.callFindFirst.mockResolvedValueOnce({ id: "legacy_1", summary: "legacy summary" });
    const res = await RecallPOST(svixRequest(donePayload));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      imported: true,
      callId: "legacy_1",
      analysisAvailable: true,
    });
    expect(mocks.callFindFirst).toHaveBeenCalledWith({
      where: { userId: "u_1", tags: "recall-bot:bs_1" },
      select: { id: true, summary: true },
    });
    expect(mocks.callUpdate).toHaveBeenCalledWith({
      where: { id: "legacy_1" },
      data: { recallBotSessionId: "bs_1" },
    });
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("legacy heal P2002 race refetches the winner", async () => {
    mocks.callFindFirst.mockResolvedValueOnce({ id: "legacy_1", summary: "legacy summary" });
    mocks.callUpdate.mockRejectedValueOnce(
      Object.assign(new Error("P2002 unique constraint failed"), { code: "P2002" }),
    );
    mocks.callFindUnique
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce({ id: "winner_heal", summary: "winner summary" });
    const res = await RecallPOST(svixRequest(donePayload));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      imported: true,
      callId: "winner_heal",
      analysisAvailable: true,
    });
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("two bots/sessions create two Calls with distinct recallBotSessionId keys", async () => {
    mocks.botFindFirst.mockImplementation(async (args: { where: { recallBotId: string } }) => {
      if (args.where.recallBotId === "rb_1") return session({ id: "bs_1", recallBotId: "rb_1" });
      if (args.where.recallBotId === "rb_2")
        return session({ id: "bs_2", recallBotId: "rb_2", userId: "u_2", teamId: "t_2" });
      return null;
    });
    mocks.callCreate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: `call_${String(args.data.recallBotSessionId)}`,
      ...args.data,
    }));

    const raw1 = JSON.stringify({
      event: "bot.done",
      recallBotId: "rb_1",
      transcriptUrl: "https://example.com/t1.txt",
    });
    const raw2 = JSON.stringify({
      event: "bot.done",
      recallBotId: "rb_2",
      transcriptUrl: "https://example.com/t2.txt",
    });
    const res1 = await RecallPOST(svixRequest(raw1, { id: "msg_a" }));
    const res2 = await RecallPOST(svixRequest(raw2, { id: "msg_b" }));
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect((await res1.json()).callId).toBe("call_bs_1");
    expect((await res2.json()).callId).toBe("call_bs_2");
    expect(mocks.callCreate).toHaveBeenCalledTimes(2);
    expect(mocks.callCreate.mock.calls.map((c: any) => c[0].data.recallBotSessionId)).toEqual([
      "bs_1",
      "bs_2",
    ]);
    expect(mocks.callCreate.mock.calls.map((c: any) => c[0].data.tags)).toEqual([
      "recall-bot:bs_1",
      "recall-bot:bs_2",
    ]);
  });
});
