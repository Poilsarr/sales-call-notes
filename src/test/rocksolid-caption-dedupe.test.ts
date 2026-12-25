import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveUser: vi.fn(),
  getByokKeys: vi.fn(),
  analyze: vi.fn(),
  callCreate: vi.fn(),
  callAggregate: vi.fn(),
  callFindUnique: vi.fn(),
  callFindFirst: vi.fn(),
  callUpdate: vi.fn(),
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
    aggregate: mocks.callAggregate,
    create: mocks.callCreate,
    findUnique: mocks.callFindUnique,
    findFirst: mocks.callFindFirst,
    update: mocks.callUpdate,
  };
  return {
    default: {
      call,
      $transaction: (run: (tx: unknown) => unknown) => run({ call }),
    },
  };
});

import { POST as TranscribePOST } from "@/app/api/transcribe/route";

const ANALYSIS = {
  executiveSummary: "Summary text",
  salesScorecard: { overallScore: 72 },
  commitments: ["Agreed to pilot"],
  actionItems: [{ task: "Send proposal", owner: "Rep", due: "Fri", timestamp: 42 }],
  nextSteps: [{ step: "Follow up", date: "Mon" }],
};

function captionsRequest(fields: Record<string, string>): Request {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request("http://x/api/transcribe", { method: "POST", body: fd });
}

function userFor(id: string) {
  return {
    ok: true,
    user: { id, teamId: "t_1", email: "a@b.c", plan: "PRO" },
    authType: "session",
    clerkUserId: "clerk_1",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.callAggregate.mockReset().mockResolvedValue({ _sum: { duration: 0 } });
  mocks.resolveUser.mockResolvedValue(userFor("u_1"));
  mocks.getByokKeys.mockResolvedValue({});
  mocks.analyze.mockResolvedValue(ANALYSIS);
  mocks.callCreate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "call_new_1",
    ...args.data,
  }));
  mocks.callFindUnique.mockResolvedValue(null);
  mocks.callFindFirst.mockResolvedValue(null);
  mocks.callUpdate.mockImplementation(
    async (args: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: args.where.id,
      transcript: "legacy transcript",
      source: "extension",
      title: "Legacy title",
      summary: "Legacy summary",
      ...args.data,
    })
  );
});

describe("POST /api/transcribe captions dedupe (ROCKSOLID 1.2)", () => {
  it("(a) sequential replay: pre-check hit returns existing, no analysis, no create", async () => {
    mocks.callFindUnique.mockResolvedValueOnce({
      id: "existing_1",
      transcript: "stored transcript",
      source: "extension",
      title: "Stored title",
      summary: "Stored summary",
    });
    const res = await TranscribePOST(
      captionsRequest({
        transcript: "Rep: new attempt",
        source: "extension",
        sessionId: "sess1",
        meetingTitle: "Other title",
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("existing_1");
    expect(body.transcript).toBe("stored transcript");
    expect(body.source).toBe("extension");
    expect(body.meetingTitle).toBe("Stored title");
    expect(body.analysisAvailable).toBe(true);
    expect(body.analysisDegraded).toBeUndefined();
    expect(body.diarization).toBe("fallback");
    expect(body.crmErrors).toEqual([]);
    expect(mocks.callFindUnique).toHaveBeenCalledWith({
      where: { captionSessionKey: "u_1:sess1" },
    });
    expect(mocks.callFindFirst).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(mocks.callCreate).not.toHaveBeenCalled();
    expect(mocks.callUpdate).not.toHaveBeenCalled();
  });

  it("(b) concurrent replay: create P2002 → refetch returns winner", async () => {
    const winner = {
      id: "winner_1",
      transcript: "winner transcript",
      source: "extension",
      title: "Winner title",
      summary: "Winner summary",
    };
    mocks.callFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    mocks.callCreate.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed on the fields: (`captionSessionKey`)"), {
        code: "P2002",
      })
    );
    const res = await TranscribePOST(
      captionsRequest({
        transcript: "Rep: racing attempt",
        source: "extension",
        sessionId: "sess-race",
        meetingTitle: "Race",
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("winner_1");
    expect(body.transcript).toBe("winner transcript");
    expect(body.analysisAvailable).toBe(true);
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    expect(mocks.callCreate).toHaveBeenCalledTimes(1);
    expect(mocks.callCreate.mock.calls[0][0].data.captionSessionKey).toBe("u_1:sess-race");
    expect(mocks.callFindUnique).toHaveBeenCalledTimes(2);
    expect(mocks.callFindUnique.mock.calls[1][0]).toEqual({
      where: { captionSessionKey: "u_1:sess-race" },
    });
  });

  it("(b2) concurrent replay via message-only P2002 (no code) also refetches winner", async () => {
    const winner = {
      id: "winner_msg",
      transcript: "winner transcript",
      source: "extension",
      title: null,
      summary: "Winner summary",
    };
    mocks.callFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    mocks.callCreate.mockRejectedValueOnce(new Error("P2002: unique constraint failed"));
    const res = await TranscribePOST(
      captionsRequest({ transcript: "hi there", source: "extension", sessionId: "sess-msg" }) as never
    );
    expect(res.status).toBe(200);
    expect((await res.json()).callId).toBe("winner_msg");
  });

  it("returns the winning caption call even when it consumed the last minute quota", async () => {
    mocks.callFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "winner_at_limit",
      transcript: "Rep: racing attempt",
      source: "extension",
      title: null,
      summary: "Saved",
    });
    mocks.callAggregate
      .mockResolvedValueOnce({ _sum: { duration: 1200 * 60 - 1 } })
      .mockResolvedValueOnce({ _sum: { duration: 1200 * 60 } });

    const response = await TranscribePOST(captionsRequest({
      transcript: "Rep: racing attempt",
      source: "extension",
      sessionId: "sess-at-limit",
    }) as never);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ callId: "winner_at_limit" });
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("(c) two users same sessionId → different keys, both create", async () => {
    mocks.resolveUser
      .mockResolvedValueOnce(userFor("u_1"))
      .mockResolvedValueOnce(userFor("u_2"));
    const fields = { transcript: "Rep: hello", source: "extension", sessionId: "sess-shared" };
    const res1 = await TranscribePOST(captionsRequest(fields) as never);
    const res2 = await TranscribePOST(captionsRequest(fields) as never);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(mocks.callCreate).toHaveBeenCalledTimes(2);
    const keys = mocks.callCreate.mock.calls.map((c: any) => c[0].data.captionSessionKey);
    expect(keys).toEqual(["u_1:sess-shared", "u_2:sess-shared"]);
    expect(keys[0]).not.toBe(keys[1]);
    const lookedUp = mocks.callFindUnique.mock.calls.map(
      (c: any) => c[0].where.captionSessionKey
    );
    expect(lookedUp).toEqual(["u_1:sess-shared", "u_2:sess-shared"]);
    expect(mocks.analyze).toHaveBeenCalledTimes(2);
  });

  it("(d) sessionless → no findUnique, create with null key (unchanged behavior)", async () => {
    const res = await TranscribePOST(
      captionsRequest({ transcript: "Rep: hi", source: "extension" }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("call_new_1");
    expect(body.analysisAvailable).toBe(true);
    expect(mocks.callFindUnique).not.toHaveBeenCalled();
    expect(mocks.callFindFirst).not.toHaveBeenCalled();
    expect(mocks.callCreate).toHaveBeenCalledTimes(1);
    const data = mocks.callCreate.mock.calls[0][0].data;
    expect(data.captionSessionKey).toBeNull();
    expect(data.tags).toBeNull();
  });

  it("(e) legacy tags-only row → returned + heal update attempted, no analysis/create", async () => {
    mocks.callFindFirst.mockResolvedValueOnce({
      id: "legacy_1",
      userId: "u_1",
      tags: "sess-legacy",
      transcript: "legacy transcript",
      source: "extension",
      title: "Legacy title",
      summary: "Legacy summary",
    });
    const res = await TranscribePOST(
      captionsRequest({
        transcript: "Rep: retry of legacy",
        source: "extension",
        sessionId: "sess-legacy",
        meetingTitle: "Retry title",
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("legacy_1");
    expect(body.transcript).toBe("legacy transcript");
    expect(body.analysisAvailable).toBe(true);
    expect(mocks.callFindFirst).toHaveBeenCalledWith({
      where: { userId: "u_1", tags: "sess-legacy" },
      orderBy: { createdAt: "asc" },
    });
    expect(mocks.callUpdate).toHaveBeenCalledWith({
      where: { id: "legacy_1" },
      data: { captionSessionKey: "u_1:sess-legacy" },
    });
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });

  it("(e2) legacy heal P2002 race → refetch by key returns winner", async () => {
    mocks.callFindFirst.mockResolvedValueOnce({
      id: "legacy_1",
      userId: "u_1",
      tags: "sess-race2",
      transcript: "legacy transcript",
      source: "extension",
      title: "Legacy title",
      summary: "Legacy summary",
    });
    mocks.callUpdate.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
    );
    mocks.callFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "winner_heal",
        transcript: "winner transcript",
        source: "extension",
        title: "Winner",
        summary: "Winner summary",
      });
    const res = await TranscribePOST(
      captionsRequest({ transcript: "retry", source: "extension", sessionId: "sess-race2" }) as never
    );
    expect(res.status).toBe(200);
    expect((await res.json()).callId).toBe("winner_heal");
    expect(mocks.callCreate).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
  });

  it("(f) degraded existing (summary null) → analysisAvailable:false + analysisDegraded:true", async () => {
    mocks.callFindUnique.mockResolvedValueOnce({
      id: "existing_deg",
      transcript: "stored degraded transcript",
      source: "web",
      title: null,
      summary: null,
    });
    const res = await TranscribePOST(
      captionsRequest({
        transcript: "Rep: retry",
        source: "extension",
        sessionId: "sess-deg",
        meetingTitle: "Fallback Title",
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("existing_deg");
    expect(body.transcript).toBe("stored degraded transcript");
    expect(body.meetingTitle).toBe("Fallback Title");
    expect(body.analysisAvailable).toBe(false);
    expect(body.analysisDegraded).toBe(true);
    expect(body.diarization).toBe("fallback");
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(mocks.callCreate).not.toHaveBeenCalled();
  });
});
