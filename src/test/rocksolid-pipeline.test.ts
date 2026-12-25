import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

const mocks = vi.hoisted(() => ({
  resolveUser: vi.fn(),
  getByokKeys: vi.fn(),
  analyze: vi.fn(),
  callCreate: vi.fn(),
  callFindFirst: vi.fn(),
  callFindUnique: vi.fn(),
  callUpdate: vi.fn(),
  botFindFirst: vi.fn(),
  botUpdate: vi.fn(),
  emitMeetingReady: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId: "clerk_1" })) }));
vi.mock("@/lib/resolve-request-user", () => ({ resolveRequestUser: mocks.resolveUser }));
vi.mock("@/lib/byok-resolver", () => ({ getByokKeys: mocks.getByokKeys }));
vi.mock("@/lib/sentry", () => ({ captureApiError: vi.fn() }));
vi.mock("@/lib/secrets", () => ({ getSecret: (k: string) => process.env[k] || "" }));
vi.mock("@/lib/quota-guard", () => ({
  isQuotaError: () => false,
  quotaErrorResponse: () => Response.json({ error: "quota" }, { status: 503 }),
  captureQuotaEvent: vi.fn(),
}));
vi.mock("@/services/ai/analysis", () => ({
  AnalysisService: class MockAnalysis {
    analyze = mocks.analyze;
  },
}));
vi.mock("@/lib/prisma", () => {
  const call = {
    aggregate: async () => ({ _sum: { duration: 0 } }),
    create: mocks.callCreate,
    findFirst: mocks.callFindFirst,
    findUnique: mocks.callFindUnique,
    update: mocks.callUpdate,
  };
  return {
    default: {
      call,
      $transaction: (run: (tx: unknown) => unknown) => run({ call }),
      botSession: { findFirst: mocks.botFindFirst, update: mocks.botUpdate },
      user: { findUnique: vi.fn() },
    },
  };
});
vi.mock("@/lib/meeting-events", () => ({ emitMeetingReady: mocks.emitMeetingReady }));

vi.stubGlobal("fetch", mocks.fetchMock);

import { POST as TranscribePOST } from "@/app/api/transcribe/route";
import { POST as RecallPOST } from "@/app/api/webhooks/recall/route";

const ANALYSIS = {
  executiveSummary: "Summary text",
  callType: "b2b-sales",
  participants: [],
  keyEntities: {},
  competitorsMentioned: [],
  salesScorecard: { overallScore: 72 },
  stakeholderMap: [],
  painPoints: [],
  goals: [],
  objections: [],
  commitments: ["Agreed to pilot"],
  actionItems: [{ task: "Send proposal", owner: "Rep", due: "Fri", timestamp: 42 }],
  nextSteps: [{ step: "Follow up", date: "Mon" }],
  coachingNotes: { strengths: [], improvements: [], tips: [] },
  riskFlags: [],
  closeProbability: 55,
  talkRatio: { rep: 0.5, prospect: 0.5 },
  sentimentTimeline: [],
};

function captionsRequest(fields: Record<string, string>): Request {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request("http://x/api/transcribe", { method: "POST", body: fd });
}

function recallRequest(raw: string, secret = "test-recall-secret"): Request {
  const sig = createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return new Request("http://x/api/webhooks/recall", {
    method: "POST",
    headers: { "content-type": "application/json", "x-recall-signature": sig },
    body: raw,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RECALL_WEBHOOK_SECRET = "test-recall-secret";
  mocks.resolveUser.mockResolvedValue({
    ok: true,
    user: { id: "u_1", teamId: "t_1", email: "a@b.c", plan: "PRO" },
    authType: "session",
    clerkUserId: "clerk_1",
  });
  mocks.getByokKeys.mockResolvedValue({});
  mocks.analyze.mockResolvedValue(ANALYSIS);
  mocks.callCreate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "call_real_1",
    ...args.data,
  }));
  mocks.callFindFirst.mockResolvedValue(null);
  mocks.callFindUnique.mockResolvedValue(null);
  mocks.callUpdate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "legacy-id",
    ...args.data,
  }));
  mocks.botFindFirst.mockResolvedValue({
    id: "bs_1",
    recallBotId: "rb_1",
    teamId: "t_1",
    userId: "u_1",
    title: "Sync",
    status: "pending",
    transcriptUrl: null,
  });
  mocks.botUpdate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "bs_1",
    ...args.data,
  }));
  mocks.emitMeetingReady.mockResolvedValue({ enqueued: 1 });
  mocks.fetchMock.mockResolvedValue(
    new Response("Rep: hello there\n\nProspect: budget is approved", { status: 200 })
  );
});

describe("POST /api/transcribe captions path (ROCKSOLID)", () => {
  it("creates a real Call, runs analysis, returns real callId + analysisAvailable:true", async () => {
    const res = await TranscribePOST(
      captionsRequest({
        transcript: "Rep: hello\nProspect: we have budget",
        source: "extension",
        sessionId: "ext-meeting-abc",
        meetingTitle: "Acme sync",
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("call_real_1");
    expect(body.analysisAvailable).toBe(true);
    expect(body.analysisDegraded).toBeUndefined();
    expect(body.diarization).toBe("fallback");
    expect(body.crmErrors).toEqual([]);
    expect(body.transcript).toContain("budget");

    expect(mocks.analyze).toHaveBeenCalledWith(expect.stringContaining("budget"));
    expect(mocks.callCreate).toHaveBeenCalledTimes(1);
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.userId).toBe("u_1");
    expect(data.summary).toBe("Summary text");
    expect(data.healthScore).toBe(72);
    expect(data.source).toBe("extension");
    expect(data.transcript).toContain("budget");
  });

  it("on analysis throw still persists the Call with analysisAvailable:false (never fakes success)", async () => {
    mocks.analyze.mockRejectedValue(new Error("ANALYSIS_PARSE_FAILED: invalid JSON"));
    const res = await TranscribePOST(
      captionsRequest({ transcript: "Rep: hi\nProspect: hello", source: "extension", sessionId: "s1" }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("call_real_1");
    expect(body.analysisAvailable).toBe(false);
    expect(body.analysisDegraded).toBe(true);
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.transcript).toContain("hello");
    expect(data.summary).toBeNull();
  });

  it("still rejects requests with neither audio nor transcript", async () => {
    const res = await TranscribePOST(captionsRequest({ source: "extension" }) as never);
    expect(res.status).toBe(400);
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("retains speaker labels and creates Speaker rows from consecutive caption runs (R5)", async () => {
    const res = await TranscribePOST(
      captionsRequest({
        transcript: "Rep: hello there\nRep: quick follow up\nProspect: budget approved\nRep: closing ask",
        source: "extension",
        sessionId: "ext-speaker-1",
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.transcript).toBe(
      "Rep: hello there\nRep: quick follow up\nProspect: budget approved\nRep: closing ask"
    );
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.transcript).toContain("Rep: hello there");
    expect(data.transcript).toContain("Prospect: budget approved");
    expect(data.speakers).toBeTruthy();
    const created = data.speakers.create as Array<{
      label: string;
      segments: string;
      duration: number;
    }>;
    expect(created.map((s) => s.label)).toEqual(["Rep", "Prospect"]);
    // Consecutive lines from the same speaker coalesce; a returning speaker
    // gets a second segment.
    expect(JSON.parse(created[0].segments)).toHaveLength(2);
    expect(JSON.parse(created[0].segments).map((s: { speaker: string }) => s.speaker)).toEqual([
      "Rep",
      "Rep",
    ]);
    expect(JSON.parse(created[1].segments)).toHaveLength(1);
    expect(JSON.parse(created[1].segments)[0]).toMatchObject({ speaker: "Prospect" });
    expect(created[0].duration).toBeGreaterThan(0);
    expect(created[1].duration).toBeGreaterThan(0);
  });

  it("writes no Speaker rows for unlabeled captions (R5 unchanged behavior)", async () => {
    const res = await TranscribePOST(
      captionsRequest({ transcript: "hi there\nplain notes", source: "extension" }) as never
    );
    expect(res.status).toBe(200);
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.speakers).toBeUndefined();
  });
});

describe("POST /api/webhooks/recall import (ROCKSOLID)", () => {
  it("fetches plain-text transcript, creates Call + analysis, then marks bot done and emits", async () => {
    const raw = JSON.stringify({
      event: "bot.done",
      recallBotId: "rb_1",
      transcriptUrl: "https://example.com/t.txt",
    });
    const res = await RecallPOST(recallRequest(raw));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBe(true);
    expect(body.callId).toBe("call_real_1");
    expect(body.analysisAvailable).toBe(true);

    expect(mocks.fetchMock).toHaveBeenCalledWith(
      "https://example.com/t.txt",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.source).toBe("recall");
    expect(data.tags).toBe("recall-bot:bs_1");
    expect(data.recallBotSessionId).toBe("bs_1");
    expect(data.transcript).toContain("budget is approved");
    expect(data.summary).toBe("Summary text");

    expect(mocks.botUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "done", error: null }) })
    );
    expect(mocks.emitMeetingReady).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: "t_1", userId: "u_1", botSessionId: "bs_1" })
    );
  });

  it("extracts JSON segment shapes tolerantly", async () => {
    mocks.fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ segments: [{ text: "Alpha one" }, { text: "Beta two" }] }), { status: 200 })
    );
    const raw = JSON.stringify({ event: "transcript.ready", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.json" });
    const res = await RecallPOST(recallRequest(raw));
    const body = await res.json();
    expect(body.imported).toBe(true);
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.transcript).toContain("Alpha one");
    expect(data.transcript).toContain("Beta two");
  });

  it("strips VTT timing lines and tags", async () => {
    const vtt = "WEBVTT\n\n00:00.000 --> 00:02.000\n<v Rep>Hello <b>there</b></v>\n\n00:02.000 --> 00:04.000\nBudget talk\n";
    mocks.fetchMock.mockResolvedValue(new Response(vtt, { status: 200 }));
    const raw = JSON.stringify({ event: "bot.done", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.vtt" });
    const res = await RecallPOST(recallRequest(raw));
    expect((await res.json()).imported).toBe(true);
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.transcript).not.toContain("-->");
    expect(data.transcript).not.toContain("WEBVTT");
    expect(data.transcript).toContain("Hello there");
    expect(data.transcript).toContain("Budget talk");
  });

  it("fetch failure → bot NOT done (pending + recorded error), 503 for Svix retry, no emit, no Call", async () => {
    mocks.fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    const raw = JSON.stringify({ event: "bot.done", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.txt" });
    const res = await RecallPOST(recallRequest(raw));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.imported).toBe(false);
    expect(body.callId).toBeNull();
    expect(mocks.callCreate).not.toHaveBeenCalled();
    expect(mocks.emitMeetingReady).not.toHaveBeenCalled();
    const upd = mocks.botUpdate.mock.calls.at(-1)?.[0];
    expect(upd.data.status).toBe("pending");
    expect(upd.data.status).not.toBe("done");
    expect(String(upd.data.error)).toContain("500");
  });

  it("unparseable transcript payload → bot NOT done, 503 for retry", async () => {
    mocks.fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "rb_1", status: "joining" }), { status: 200 }));
    const raw = JSON.stringify({ event: "bot.done", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.json" });
    const res = await RecallPOST(recallRequest(raw));
    expect(res.status).toBe(503);
    expect((await res.json()).imported).toBe(false);
    const upd = mocks.botUpdate.mock.calls.at(-1)?.[0];
    expect(upd.data.status).not.toBe("done");
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("unknown event with no transcriptUrl never defaults to done", async () => {
    const raw = JSON.stringify({ event: "bot.ping", recallBotId: "rb_1" });
    const res = await RecallPOST(recallRequest(raw));
    expect(res.status).toBe(200);
    expect((await res.json()).imported).toBe(false);
    expect(mocks.botUpdate).not.toHaveBeenCalled();
    expect(mocks.emitMeetingReady).not.toHaveBeenCalled();
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("failed event marks bot failed and does not emit", async () => {
    const raw = JSON.stringify({ event: "bot.failed", recallBotId: "rb_1" });
    const res = await RecallPOST(recallRequest(raw));
    expect(res.status).toBe(200);
    expect(mocks.botUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) })
    );
    expect(mocks.emitMeetingReady).not.toHaveBeenCalled();
  });

  it("redelivery returns the existing call and its actual analysis state", async () => {
    mocks.botFindFirst.mockResolvedValue({
      id: "bs_1", recallBotId: "rb_1", teamId: "t_1", userId: "u_1", title: "Sync", status: "done", transcriptUrl: "https://example.com/t.txt",
    });
    mocks.callFindFirst.mockResolvedValueOnce({ id: "call_real_1", summary: null });
    const raw = JSON.stringify({ event: "bot.done", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.txt" });
    const res = await RecallPOST(recallRequest(raw));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      imported: true, callId: "call_real_1", analysisAvailable: false, analysisDegraded: true,
    });
    expect(mocks.fetchMock).not.toHaveBeenCalled();
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("repairs an old done state when no call was imported", async () => {
    mocks.botFindFirst.mockResolvedValueOnce({
      id: "bs_1", userId: "u_1", status: "done", transcriptUrl: "https://example.com/t.txt",
    });
    const res = await RecallPOST(recallRequest(JSON.stringify({ event: "bot.done", recallBotId: "rb_1" })));
    expect(await res.json()).toMatchObject({ imported: true, callId: "call_real_1" });
    expect(mocks.callCreate).toHaveBeenCalledOnce();
  });

  it("analysis failure during recall import still creates the Call (done = imported, degraded flagged)", async () => {
    mocks.analyze.mockRejectedValue(new Error("ANALYSIS_PARSE_FAILED: invalid JSON"));
    const raw = JSON.stringify({ event: "bot.done", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.txt" });
    const res = await RecallPOST(recallRequest(raw));
    const body = await res.json();
    expect(body.imported).toBe(true);
    expect(body.analysisAvailable).toBe(false);
    expect(body.analysisDegraded).toBe(true);
    expect(mocks.botUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "done" }) })
    );
  });

  it("still rejects a bad signature before any work", async () => {
    const raw = JSON.stringify({ event: "bot.done", recallBotId: "rb_1", transcriptUrl: "https://example.com/t.txt" });
    const res = await RecallPOST(recallRequest(raw, "wrong-secret"));
    expect(res.status).toBe(401);
    expect(mocks.botFindFirst).not.toHaveBeenCalled();
  });
});
