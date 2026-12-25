import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  resolveRequestUser: vi.fn(),
  getByokKeys: vi.fn(),
  validate: vi.fn(),
  preprocess: vi.fn(),
  selectModel: vi.fn(),
  transcribe: vi.fn(),
  postProcess: vi.fn(),
  analyze: vi.fn(),
  redact: vi.fn(),
  analyzeCall: vi.fn(),
  blobDel: vi.fn(),
  callCreate: vi.fn(),
  callCount: vi.fn(),
  callAggregate: vi.fn(),
  transaction: vi.fn(),
  callFindMany: vi.fn(),
  callUpdateMany: vi.fn(),
  callInsightUpsert: vi.fn(),
}));

vi.mock("@/lib/resolve-request-user", () => ({ resolveRequestUser: m.resolveRequestUser }));
vi.mock("@/lib/byok-resolver", () => ({ getByokKeys: m.getByokKeys }));
vi.mock("@/lib/secrets", () => ({
  getSecret: (k: string) => (k === "OPENAI_API_KEY" ? "sk-test" : undefined),
}));
vi.mock("@/services/validation/file-validation", () => ({
  FileValidationService: class {
    validate = m.validate;
  },
}));
vi.mock("@/services/ai/audio-preprocessing", () => ({
  AudioPreprocessingService: class {
    preprocess = m.preprocess;
    selectModel = m.selectModel;
  },
}));
vi.mock("@/services/ai/transcription-v2", () => ({
  TranscriptionServiceV2: class {
    transcribe = m.transcribe;
  },
}));
vi.mock("@/services/ai/post-processing", () => ({
  PostProcessingService: class {
    postProcess = m.postProcess;
  },
}));
vi.mock("@/services/ai/analysis", () => ({
  AnalysisService: class {
    analyze = m.analyze;
  },
}));
vi.mock("@/services/ai/diarization", () => ({
  DiarizationService: class {
    diarize = vi.fn().mockRejectedValue(new Error("not used"));
  },
}));
vi.mock("@/services/ai/pii-redactor", () => ({
  PIIRedactorService: class {
    redact = m.redact;
  },
}));
vi.mock("@/services/ai/analytics", () => ({
  AnalyticsService: class {
    analyzeCall = m.analyzeCall;
  },
}));
vi.mock("@/services/ai/knowledge-graph", () => ({
  KnowledgeGraphService: class {
    indexCall = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock("@/services/ai/personalization", () => ({
  PersonalizationService: class {
    generatePersonalizedHooks = vi.fn().mockResolvedValue({ hooks: [] });
  },
}));
vi.mock("@/services/email", () => ({ sendTranscriptReadyEmail: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/services/slack", () => ({
  SlackService: class {
    sendCompetitorAlert = vi.fn().mockResolvedValue(false);
  },
}));
vi.mock("@/services/webhooks", () => ({
  WebhookService: class {
    trigger = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock("@/lib/audit-logger", () => ({ logAuditAction: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/posthog-server", () => ({ captureServerEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/sentry", () => ({ captureApiError: vi.fn() }));
vi.mock("@/lib/quota-guard", () => ({
  isQuotaError: () => false,
  quotaErrorResponse: vi.fn(),
  captureQuotaEvent: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ put: vi.fn(), del: m.blobDel }));
vi.mock("@/lib/prisma", () => ({
  default: {
    $transaction: m.transaction,
    call: {
      create: m.callCreate,
      count: m.callCount,
      aggregate: m.callAggregate,
      findMany: m.callFindMany,
      updateMany: m.callUpdateMany,
      update: vi.fn().mockResolvedValue({}),
    },
    callInsight: { upsert: m.callInsightUpsert },
    trackedCompetitor: { findMany: vi.fn().mockResolvedValue([]) },
    integration: { findMany: vi.fn().mockResolvedValue([]) },
    knowledgeEntity: { upsert: vi.fn(), findUnique: vi.fn() },
    knowledgeRelation: { create: vi.fn() },
  },
}));

import { POST } from "@/app/api/analyze/route";

const BLOB_URL = "https://acme123.private.blob.vercel-storage.com/uploads/u1/call.wav";

function blobReq(): Request {
  return new Request("http://x/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ blobUrl: BLOB_URL, filename: "call.wav" }),
  });
}

describe("POST /api/analyze — W4 duration persistence & minute gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BLOB_STORE_ID = "store_acme123";
    process.env.BLOB_READ_WRITE_TOKEN = "rw-token";
    m.resolveRequestUser.mockResolvedValue({
      ok: true,
      authType: "clerk",
      clerkUserId: "ck_1",
      user: { id: "u1", clerkId: "ck_1", email: "a@b.com", plan: "FREE", teamId: null },
    });
    m.getByokKeys.mockResolvedValue({});
    m.validate.mockResolvedValue({ isValid: true, error: null });
    m.preprocess.mockResolvedValue({ buffer: new ArrayBuffer(4), duration: 124.6 });
    m.selectModel.mockReturnValue("whisper-1");
    m.transcribe.mockResolvedValue({
      text: "hello world",
      segments: [{ id: 0, text: "hello world", start: 0, end: 2, words: [] }],
      language: "en",
      confidence: 0.95,
    });
    m.postProcess.mockResolvedValue({ correctedText: "hello world", corrections: [] });
    m.analyze.mockResolvedValue({
      executiveSummary: "Summary",
      actionItems: [],
      commitments: [],
      nextSteps: [],
      salesScorecard: { overallScore: 80 },
      competitorsMentioned: [],
    });
    m.redact.mockImplementation(async (t: string) => ({ redactedText: t }));
    m.analyzeCall.mockResolvedValue({
      sentiment: "neutral",
      talkRatio: {},
      speakerMetrics: {},
      interruptions: 0,
      questionsAsked: 0,
      objections: [],
      budgetMentioned: false,
      timelineMentioned: false,
      decisionMakerPresent: false,
      competitorMentioned: false,
    });
    m.callAggregate.mockResolvedValue({ _sum: { duration: 0 } });
    m.transaction.mockImplementation((run) => run({
      call: { aggregate: m.callAggregate, create: m.callCreate },
    }));
    m.callCount.mockResolvedValue(0);
    m.callFindMany.mockResolvedValue([]);
    m.callCreate.mockResolvedValue({ id: "call-1", createdAt: new Date(), duration: 125 });
    m.callInsightUpsert.mockResolvedValue({});
    global.fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(1024).buffer, { status: 200 }));
  });

  it("persists rounded measured duration onto Call row and allows calls under plan caps", async () => {
    const res = await POST(blobReq());
    expect(res.status).toBe(200);
    expect(m.callCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ duration: 125 }),
      }),
    );
  });

  it("blocks before transcription (429 MINUTE_LIMIT_EXCEEDED) & deletes presigned blob when single call exceeds callDurationLimit (Free = 30 min)", async () => {
    m.preprocess.mockResolvedValueOnce({ buffer: new ArrayBuffer(4), duration: 31 * 60 });
    const res = await POST(blobReq());
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.code).toBe("MINUTE_LIMIT_EXCEEDED");
    expect(m.transcribe).not.toHaveBeenCalled();
    expect(m.blobDel).toHaveBeenCalledWith(BLOB_URL);
  });

  it("blocks before transcription (429 MINUTE_LIMIT_EXCEEDED) & deletes presigned blob when monthly minutes exceed Free 300 min/mo cap", async () => {
    m.callAggregate.mockResolvedValueOnce({ _sum: { duration: 299 * 60 } });
    m.preprocess.mockResolvedValueOnce({ buffer: new ArrayBuffer(4), duration: 120 });
    const res = await POST(blobReq());
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.code).toBe("MINUTE_LIMIT_EXCEEDED");
    expect(m.transcribe).not.toHaveBeenCalled();
    expect(m.blobDel).toHaveBeenCalledWith(BLOB_URL);
  });

  it("rechecks the monthly cap after a concurrent transaction wins", async () => {
    m.preprocess.mockResolvedValueOnce({ buffer: new ArrayBuffer(4), duration: 120 });
    m.callAggregate
      .mockResolvedValueOnce({ _sum: { duration: 298 * 60 } })
      .mockResolvedValueOnce({ _sum: { duration: 298 * 60 } })
      .mockResolvedValueOnce({ _sum: { duration: 300 * 60 } });
    m.transaction.mockImplementationOnce(async (run) => {
      await run({ call: { aggregate: m.callAggregate, create: m.callCreate } });
      throw Object.assign(new Error("Concurrent upload committed first"), { code: "P2034" });
    });

    const response = await POST(blobReq());
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "MINUTE_LIMIT_EXCEEDED" });
    expect(m.transaction).toHaveBeenCalledTimes(2);
    expect(m.transaction).toHaveBeenLastCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    expect(m.transcribe).toHaveBeenCalledOnce();
    expect(m.callInsightUpsert).not.toHaveBeenCalled();
    expect(m.blobDel).not.toHaveBeenCalled();
  });
});
