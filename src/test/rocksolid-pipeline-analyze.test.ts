import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  resolveUser: vi.fn(),
  getByokKeys: vi.fn(),
  transcribe: vi.fn(),
  postProcess: vi.fn(),
  analyze: vi.fn(),
  indexCall: vi.fn(),
  redact: vi.fn(),
  analyzeCall: vi.fn(),
  preprocess: vi.fn(),
  selectModel: vi.fn(),
  diarize: vi.fn(),
  validate: vi.fn(),
  enforceRetention: vi.fn(),
  webhookTrigger: vi.fn(),
  hubspotSync: vi.fn(),
  salesforceSync: vi.fn(),
  teamsSync: vi.fn(),
  teamsCtor: vi.fn(),
  getIntegrationAccess: vi.fn(),
  callCreate: vi.fn(),
  callUpdate: vi.fn(),
  callInsightUpsert: vi.fn(),
  integrationFindMany: vi.fn(),
}));

vi.mock("@/lib/resolve-request-user", () => ({ resolveRequestUser: m.resolveUser }));
vi.mock("@/lib/byok-resolver", () => ({ getByokKeys: m.getByokKeys }));
vi.mock("@/lib/prisma", () => {
  const call = { aggregate: async () => ({ _sum: { duration: 0 } }), create: m.callCreate, count: vi.fn().mockResolvedValue(1), update: m.callUpdate };
  return {
    default: {
      call,
      $transaction: (run: (tx: unknown) => unknown) => run({ call }),
      callInsight: { upsert: m.callInsightUpsert },
      knowledgeEntity: { upsert: vi.fn().mockResolvedValue({}), findUnique: vi.fn().mockResolvedValue(null) },
      knowledgeRelation: { create: vi.fn() },
      integration: { findMany: m.integrationFindMany },
      vocabularyEntry: { findMany: vi.fn().mockResolvedValue([]) },
      trackedCompetitor: { findMany: vi.fn().mockResolvedValue([]) },
      team: { findUnique: vi.fn().mockResolvedValue({ companyName: null }) },
      user: { update: vi.fn() },
    },
  };
});
vi.mock("@/services/ai/transcription-v2", () => ({
  TranscriptionServiceV2: class { transcribe = m.transcribe; },
}));
vi.mock("@/services/ai/post-processing", () => ({
  PostProcessingService: class { correctEntities = m.postProcess; },
}));
vi.mock("@/services/ai/analysis", () => ({
  AnalysisService: class { analyze = m.analyze; },
}));
vi.mock("@/services/ai/knowledge-graph", () => ({
  KnowledgeGraphService: class { indexCall = m.indexCall; },
}));
vi.mock("@/services/ai/pii-redactor", () => ({
  PIIRedactorService: class { redact = m.redact; },
}));
vi.mock("@/services/ai/analytics", () => ({
  AnalyticsService: class { analyzeCall = m.analyzeCall; },
}));
vi.mock("@/services/ai/personalization", () => ({
  PersonalizationService: class { generatePersonalizedHooks = vi.fn().mockResolvedValue({ hooks: [] }); },
}));
vi.mock("@/services/ai/audio-preprocessing", () => ({
  AudioPreprocessingService: class { preprocess = m.preprocess; selectModel = m.selectModel; },
}));
vi.mock("@/services/ai/diarization", () => ({
  DiarizationService: class { diarize = m.diarize; },
}));
vi.mock("@/services/validation/file-validation", () => ({
  FileValidationService: class { validate = m.validate; },
}));
vi.mock("@/services/call-retention", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/call-retention")>(), enforceCallRetention: m.enforceRetention }));
vi.mock("@/services/slack", () => ({ SlackService: class {} }));
vi.mock("@/services/webhooks", () => ({
  WebhookService: class { trigger = m.webhookTrigger; },
}));
vi.mock("@/services/email", () => ({ sendTranscriptReadyEmail: vi.fn() }));
vi.mock("@/services/crm/hubspot", () => ({
  HubSpotService: class { syncCall = m.hubspotSync; },
}));
vi.mock("@/services/crm/salesforce", () => ({
  SalesforceService: class { syncCall = m.salesforceSync; },
}));
vi.mock("@/services/crm/teams", () => ({
  TeamsService: class {
    constructor(...args: any[]) { m.teamsCtor(...args); }
    syncCall = m.teamsSync;
  },
}));
vi.mock("@/lib/audit-logger", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/lib/integrations/token-refresh", () => ({
  refreshIntegrationToken: vi.fn(),
  getIntegrationAccess: m.getIntegrationAccess,
}));
vi.mock("@/lib/posthog-server", () => ({ captureServerEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/transcription-options", () => ({
  parseRemoveFillers: vi.fn().mockReturnValue(true),
  buildTranscriptionPrompt: vi.fn().mockReturnValue("prompt"),
}));
vi.mock("@/lib/quota-guard", () => ({
  isQuotaError: (e: unknown) => Boolean(e && typeof e === "object" && (e as { status?: number }).status === 429),
  quotaErrorResponse: () => new Response(JSON.stringify({ error: "service_overloaded" }), { status: 503 }),
  captureQuotaEvent: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ put: vi.fn(), del: vi.fn() }));

import { POST } from "@/app/api/analyze/route";

const ANALYSIS = {
  executiveSummary: "Summary",
  callType: "discovery",
  participants: [],
  keyEntities: {},
  salesScorecard: { overallScore: 80 },
  stakeholderMap: [],
  painPoints: [],
  goals: [],
  objections: [],
  commitments: [],
  actionItems: [],
  nextSteps: [],
  coachingNotes: { strengths: [], improvements: [], tips: [] },
  riskFlags: [],
  closeProbability: 40,
  talkRatio: { rep: 0.5, prospect: 0.5 },
  sentimentTimeline: [],
};

function setUser(teamId: string | null, plan = "PRO") {
  m.resolveUser.mockResolvedValue({
    ok: true,
    user: { id: "user-1", teamId, plan, email: "a@b.c", companyName: null },
    authType: "session",
    clerkUserId: "clerk-1",
  });
}

function jsonRequest(): Request {
  return new Request("https://usegauge.com/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      blobUrl: "https://test.private.blob.vercel-storage.com/uploads/user-1/call.wav",
      filename: "call.wav",
      removeFillers: true,
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.DIARIZATION_PROVIDER;
  delete process.env.DEEPGRAM_API_KEY;
  process.env.OPENAI_API_KEY = "sk-shared";
  delete process.env.GROQ_API_KEY;
  process.env.BLOB_READ_WRITE_TOKEN = "test-token";
  process.env.BLOB_STORE_ID = "store_test";
  setUser(null);
  m.getByokKeys.mockResolvedValue({});
  m.validate.mockResolvedValue({ isValid: true, error: null });
  m.preprocess.mockResolvedValue({ buffer: new ArrayBuffer(4), duration: 60 });
  m.selectModel.mockReturnValue("whisper-1");
  m.transcribe.mockResolvedValue({
    text: "hello world",
    segments: [{ id: 0, text: "hello world", start: 0, end: 2.5, words: [] }],
    language: "en",
    confidence: 0.95,
    model: "whisper-1",
  });
  m.postProcess.mockResolvedValue({ correctedText: "hello world", corrections: [] });
  m.analyze.mockResolvedValue(ANALYSIS);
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
  m.indexCall.mockResolvedValue(undefined);
  m.enforceRetention.mockResolvedValue(0);
  m.callCreate.mockResolvedValue({ id: "call-1", createdAt: new Date(), duration: null });
  m.callUpdate.mockResolvedValue({});
  m.callInsightUpsert.mockResolvedValue({});
  m.integrationFindMany.mockResolvedValue([]);
  m.diarize.mockRejectedValue(new Error("deepgram unavailable"));
  m.hubspotSync.mockResolvedValue({ contactId: "ct_9", dealId: "deal_9" });
  m.salesforceSync.mockResolvedValue({ opportunityId: "opp_9" });
  m.teamsSync.mockResolvedValue({ taskId: "task_9" });
  m.getIntegrationAccess.mockResolvedValue({ accessToken: "teams-token", planId: "plan-1" });
  global.fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(4096).buffer, { status: 200 }));
});

describe("POST /api/analyze honest flags (ROCKSOLID)", () => {
  it("reports diarization fallback (never silent) + callId + empty crmErrors on the happy path", async () => {
    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.callId).toBe("call-1");
    expect(body.analysisAvailable).toBe(true);
    expect(body.analysisDegraded).toBeUndefined();
    expect(body.diarization).toBe("fallback");
    expect(m.diarize).not.toHaveBeenCalled();
    expect(body.crmErrors).toEqual([]);
  });

  it("reports diarization live when Deepgram actually ran", async () => {
    process.env.DIARIZATION_PROVIDER = "deepgram";
    process.env.DEEPGRAM_API_KEY = "test-key";
    m.diarize.mockResolvedValue({
      speakers: [{ label: "Speaker A", segments: [{ speaker: "Speaker A", start: 0, end: 2.5 }], duration: 2.5 }],
      transcript: "hello world",
    });
    const res = await POST(jsonRequest());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(m.diarize).toHaveBeenCalledTimes(1);
    expect(body.diarization).toBe("live");
  });

  it("degraded analysis persists the call but reports analysisAvailable:false + analysisDegraded:true", async () => {
    m.analyze.mockRejectedValue(new Error("ANALYSIS_PARSE_FAILED: invalid JSON"));
    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.analysisAvailable).toBe(false);
    expect(body.analysisDegraded).toBe(true);
    expect(body.callId).toBe("call-1");
  });

  it("auto-CRM success stamps crmSynced/crmProvider/crmRecordId (mirrors manual path)", async () => {
    setUser("t1");
    m.integrationFindMany.mockResolvedValue([{ provider: "hubspot", config: null, enabled: true }]);
    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(m.hubspotSync).toHaveBeenCalledTimes(1);
    expect(m.hubspotSync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "call-1" }),
      expect.objectContaining({ onRecordCreated: expect.any(Function) }),
    );
    expect(m.callUpdate).toHaveBeenCalledWith({
      where: { id: "call-1" },
      data: { crmSynced: true, crmProvider: "hubspot", crmRecordId: "deal_9" },
    });
    expect(body.crmErrors).toEqual([]);
  });

  it("auto-syncs Teams via TeamsService, stamps the task ID immediately, and gates on crm_sync_teams", async () => {
    setUser("t1");
    m.integrationFindMany.mockResolvedValue([{ provider: "teams", enabled: true }]);
    m.teamsSync.mockImplementation(async (_call: any, _token: string, _planId: any, options: any) => {
      await options?.onRecordCreated?.("task_9");
      return { taskId: "task_9" };
    });

    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crmErrors).toEqual([]);
    expect(m.integrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          teamId: "t1",
          enabled: true,
          provider: { in: ["hubspot", "salesforce", "teams"] },
        }),
      }),
    );
    expect(m.getIntegrationAccess).toHaveBeenCalledWith("t1", "teams");
    expect(m.teamsCtor).toHaveBeenCalledWith("plan-1", "t1");
    expect(m.teamsSync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "call-1" }),
      "teams-token",
      undefined,
      expect.objectContaining({ onRecordCreated: expect.any(Function) }),
    );
    expect(m.callUpdate).toHaveBeenCalledWith({
      where: { id: "call-1" },
      data: { crmProvider: "teams", crmRecordId: "task_9" },
    });
    expect(m.callUpdate).toHaveBeenCalledWith({
      where: { id: "call-1" },
      data: { crmSynced: true, crmProvider: "teams", crmRecordId: "task_9" },
    });
  });

  it("skips auto-CRM after the user's plan loses CRM access", async () => {
    setUser("t1", "FREE");
    m.integrationFindMany.mockResolvedValue([{ provider: "hubspot", enabled: true }]);
    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    expect(m.hubspotSync).not.toHaveBeenCalled();
    expect(m.salesforceSync).not.toHaveBeenCalled();
    expect(m.teamsSync).not.toHaveBeenCalled();
    expect(m.getIntegrationAccess).not.toHaveBeenCalled();
  });

  it("auto-CRM Teams auth failure is collected in crmErrors and does not fail the call", async () => {
    setUser("t1");
    m.integrationFindMany.mockResolvedValue([{ provider: "teams", enabled: true }]);
    m.getIntegrationAccess.mockResolvedValue(null);
    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crmErrors).toHaveLength(1);
    expect(body.crmErrors[0]).toContain("teams");
    expect(m.teamsSync).not.toHaveBeenCalled();
    expect(m.callUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ crmSynced: true }) })
    );
  });

  it("auto-CRM failure is collected in crmErrors and does not fail the call", async () => {
    setUser("t1");
    m.integrationFindMany.mockResolvedValue([{ provider: "hubspot", config: null, enabled: true }]);
    m.hubspotSync.mockRejectedValue(new Error("HubSpot: upstream boom"));
    const res = await POST(jsonRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.crmErrors).toHaveLength(1);
    expect(body.crmErrors[0]).toContain("hubspot");
    expect(body.crmErrors[0]).toContain("upstream boom");
    expect(m.callUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ crmSynced: true }) })
    );
  });

  it("surfaces TRANSCRIPTION_FILE_TOO_LARGE_UNCONVERTED as a typed 413", async () => {
    m.transcribe.mockRejectedValue(
      new Error("TRANSCRIPTION_FILE_TOO_LARGE_UNCONVERTED: Audio file is too large (max 25MB)")
    );
    const res = await POST(jsonRequest());
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.code).toBe("TRANSCRIPTION_FILE_TOO_LARGE_UNCONVERTED");
  });
});
