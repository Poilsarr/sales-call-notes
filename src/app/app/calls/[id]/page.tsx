'use client';

import { use, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Download, MessageSquarePlus, Share2, UserRoundCheck, Link as LinkIcon, AlertCircle, FileQuestion, Play, Pause, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import Link from 'next/link';

import { TranscriptViewer, type TranscriptViewerHandle } from '@/components/transcript-viewer';
import { AnalysisPanel } from '@/components/analysis-panel';
import { ChatSidebar } from '@/components/chat-sidebar';
import { CallTitleEditor } from '@/components/call-title-editor';
import { normalizeScorecard } from '@/lib/scorecard';
import type { CollaborationComment, SpeakerMetric } from '@/types';

interface TeamMember {
  id: string;
  name: string | null;
  email: string;
}

interface CallData {
  id: string;
  transcript: string;
  summary: string;
  healthScore: number;
  actionItems: any[];
  decisions: any[];
  nextSteps: any[];
  sharedWithTeam: boolean;
  isPublic: boolean;
  assignee: TeamMember | null;
  owner: TeamMember;
  hasAudio?: boolean;
  audioUrl?: string | null;
  crmSynced?: boolean;
  crmProvider?: string | null;
  comments: CollaborationComment[];
  canManageCollaboration: boolean;
  analytics?: {
    interruptions?: number | null;
    questionsAsked?: number | null;
    speakerMetrics?: SpeakerMetric[] | null;
  } | null;
  salesScorecard?: any;
  title?: string | null;
  displayName?: string;
  filename?: string;
}

// Providers the POST /api/calls/[id]/sync-crm endpoint accepts. The
// team's configured provider is discovered from /api/integrations on
// mount; hubspot is the fallback when none is reported.
type CrmProvider = 'hubspot' | 'salesforce' | 'teams';
const CRM_PROVIDERS: CrmProvider[] = ['hubspot', 'salesforce', 'teams'];

export default function CallDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<CallData | null>(null);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [savingComment, setSavingComment] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [syncingCrm, setSyncingCrm] = useState(false);
  const [crmProvider, setCrmProvider] = useState<CrmProvider>('hubspot');
  const [availableCrmProviders, setAvailableCrmProviders] = useState<CrmProvider[]>([]);
  const [playing, setPlaying] = useState(false);
  const transcriptViewerRef = useRef<TranscriptViewerHandle>(null);

  const audioSrc = useMemo(
    () => (data?.hasAudio || data?.audioUrl ? `/api/calls/${data.id}/audio` : null),
    [data],
  );

  useEffect(() => {
    async function fetchCall() {
      try {
        const [callRes, teamRes, integrationsRes] = await Promise.all([
          fetch(`/api/history/${id}`),
          fetch('/api/team'),
          fetch('/api/integrations'),
        ]);
        const call = await callRes.json();
        const team = await teamRes.json();

        if (!callRes.ok) throw new Error(call.error || 'Failed to load call');

        // Pick the CRM provider this team has configured so the sync
        // button POSTs a provider the endpoint accepts. Non-fatal: the
        // endpoint still owns the real auth/config gate, and hubspot is
        // the fallback if integrations can't be read.
        const integrations = await integrationsRes.json().catch(() => null);
        const connectedList = CRM_PROVIDERS.filter(
          (p) => integrations?.integrations?.[p]?.connected,
        );
        const configuredList = CRM_PROVIDERS.filter(
          (p) => integrations?.configuredProviders?.[p],
        );
        const availableProviders = connectedList.length > 0 ? connectedList : configuredList;
        setAvailableCrmProviders(availableProviders);

        const existingCallProvider =
          call.crmProvider === 'hubspot' ||
          call.crmProvider === 'salesforce' ||
          call.crmProvider === 'teams'
            ? (call.crmProvider as CrmProvider)
            : null;
        if (existingCallProvider) {
          setCrmProvider(existingCallProvider);
        } else if (availableProviders.length > 0) {
          setCrmProvider(availableProviders[0]);
        }

        setData({
          id: call.id,
          transcript: call.transcript,
          summary: call.summary,
          healthScore: call.healthScore || 0,
          actionItems: call.actionItems || [],
          decisions: call.decisions || [],
          nextSteps: call.nextSteps || [],
          sharedWithTeam: call.sharedWithTeam || false,
          isPublic: call.isPublic || false,
          assignee: call.assignee || null,
          owner: call.user,
          hasAudio: Boolean(call.hasAudio ?? call.audioUrl),
          audioUrl: call.audioUrl || null,
          crmSynced: Boolean(call.crmSynced),
          crmProvider: call.crmProvider ?? null,
          comments: call.comments || [],
          canManageCollaboration: call.canManageCollaboration || false,
          analytics: call.analytics || null,
          salesScorecard: normalizeScorecard(call.insight?.salesScorecard),
          title: call.title ?? null,
          filename: call.filename,
          displayName: call.title || call.filename,
        });
        setTeamMembers(team.members || []);
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Failed to load call';
        setError(message);
      } finally {
        setLoading(false);
      }
    }

    fetchCall();
  }, [id]);

  const segments = useMemo(() => {
    return (data?.transcript || '')
      .split('\n\n')
      .filter(Boolean)
      .map((text, i) => {
        const [speaker, ...content] = text.split(': ');
        return {
          speaker: speaker || 'Unknown',
          text: content.join(': ') || text,
          timestamp: i * 10,
        };
      });
  }, [data?.transcript]);

  const renameCall = async (title: string | null) => {
    try {
      const res = await fetch(`/api/history/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      const updated = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(updated.error || `Failed to rename (${res.status})`);
      const displayName = updated.displayName ?? title ?? data?.filename ?? 'Call Details';
      setData((current) =>
        current
          ? {
              ...current,
              title: updated.title ?? null,
              displayName,
            }
          : current,
      );
      toast.success('Call renamed');
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to rename call');
      return false;
    }
  };

  const syncToCrm = async () => {
    setSyncingCrm(true);
    try {
      const res = await fetch(`/api/calls/${id}/sync-crm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: crmProvider }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Sync failed (${res.status})`);
      setData((current) =>
        current
          ? { ...current, crmSynced: true, crmProvider }
          : current,
      );
      toast.success(body.message || 'Call synced to CRM');
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Sync failed');
      return false;
    } finally {
      setSyncingCrm(false);
    }
  };

  const updateCollaboration = async (payload: Record<string, unknown>) => {
    setSavingSettings(true);
    try {
      const res = await fetch(`/api/history/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const updated = await res.json();
      if (!res.ok) throw new Error(updated.error || 'Failed to update collaboration settings');

      setData((current) =>
        current
          ? {
              ...current,
              sharedWithTeam:
                typeof updated.sharedWithTeam === 'boolean'
                  ? updated.sharedWithTeam
                  : current.sharedWithTeam,
              assignee: updated.assignee ?? current.assignee,
            }
          : current,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update collaboration settings');
    } finally {
      setSavingSettings(false);
    }
  };

  const addComment = async () => {
    if (!commentBody.trim()) return;

    setSavingComment(true);
    try {
      const res = await fetch(`/api/history/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: commentBody }),
      });
      const created = await res.json();
      if (!res.ok) throw new Error(created.error || 'Failed to save comment');

      setData((current) =>
        current
          ? {
              ...current,
              comments: [...current.comments, created],
            }
          : current,
      );
      setCommentBody('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save comment');
    } finally {
      setSavingComment(false);
    }
  };

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center text-white">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-white" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center p-6">
        <div className="doppel-outer-dark max-w-md w-full">
          <div className="doppel-inner-dark p-8 text-center">
            <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-6 h-6 text-red-400" />
            </div>
            <h2 className="text-lg font-medium text-white mb-2">Couldn&apos;t load this call</h2>
            <p className="text-sm text-zinc-400 mb-6">{error}</p>
            <Link
              href="/app/calls"
              className="inline-flex items-center justify-center gap-2 rounded-full bg-zinc-800 hover:bg-zinc-700 text-white text-sm font-medium px-5 py-2.5 transition-colors"
            >
              Back to calls
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center p-6">
        <div className="doppel-outer-dark max-w-md w-full">
          <div className="doppel-inner-dark p-8 text-center">
            <div className="w-12 h-12 rounded-full bg-zinc-800 flex items-center justify-center mx-auto mb-4">
              <FileQuestion className="w-6 h-6 text-zinc-400" />
            </div>
            <h2 className="text-lg font-medium text-white mb-2">Call not found</h2>
            <p className="text-sm text-zinc-400 mb-6">
              This call may have been deleted, archived, or you don&apos;t have permission to view it.
            </p>
            <Link
              href="/app/calls"
              className="inline-flex items-center justify-center gap-2 rounded-full bg-zinc-800 hover:bg-zinc-700 text-white text-sm font-medium px-5 py-2.5 transition-colors"
            >
              Back to calls
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5 }}
      className="min-h-[calc(100vh-4rem)] space-y-6"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-2xl font-semibold text-white truncate">
            {data.displayName ?? data.filename ?? 'Call Details'}
          </h1>
          <CallTitleEditor
            displayName={data.displayName ?? data.filename ?? 'Call Details'}
            onSave={renameCall}
          />
        </div>
        <div className="flex items-center gap-2">
          {data.crmSynced && (
            <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-xs font-medium text-emerald-300">
              Synced{data.crmProvider ? ` · ${data.crmProvider}` : ''}
            </span>
          )}
          {availableCrmProviders.length > 1 && (
            <select
              aria-label="CRM provider"
              value={crmProvider}
              onChange={(e) => setCrmProvider(e.target.value as CrmProvider)}
              disabled={syncingCrm}
              className="rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-600"
            >
              {availableCrmProviders.map((provider) => (
                <option key={provider} value={provider}>
                  {provider === 'hubspot' ? 'HubSpot' : provider === 'salesforce' ? 'Salesforce' : 'Teams'}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => void syncToCrm()}
            disabled={syncingCrm}
            title="Sync this call's notes and transcript to your connected CRM (admins only)"
            className="inline-flex items-center gap-2 rounded-full bg-zinc-900/70 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={syncingCrm ? 'w-4 h-4 animate-spin' : 'w-4 h-4'} />
            {syncingCrm ? 'Syncing...' : 'Sync to CRM'}
          </button>
        </div>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-[0.95fr_0.95fr_0.7fr] gap-6 xl:h-[calc(100vh-12rem)] xl:min-h-0">
      <div className="doppel-outer-dark xl:min-h-0 xl:h-full xl:overflow-hidden">
        <div className="doppel-inner-dark p-6 xl:h-full xl:min-h-0 overflow-hidden flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-4">
            <h2 className="text-lg font-medium text-white">Transcript</h2>
            {audioSrc && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPlaying(!playing)}
                  className="inline-flex items-center gap-2 rounded-full bg-zinc-900/70 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800 transition-colors"
                >
                  {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {playing ? 'Pause' : 'Play audio'}
                </button>
                <a
                  href={audioSrc}
                  download
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-full bg-zinc-900/70 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Download
                </a>
              </div>
            )}
          </div>
          {audioSrc && playing && (
            <audio
              src={audioSrc}
              controls
              autoPlay
              className="w-full mb-4 rounded-lg"
              onEnded={() => setPlaying(false)}
            />
          )}
          <div className="flex-1 min-h-0 overflow-hidden">
            <TranscriptViewer ref={transcriptViewerRef} segments={segments} />
          </div>
        </div>
      </div>

      <div className="space-y-6 xl:h-full xl:min-h-0 xl:overflow-y-auto xl:pr-1">
        <div className="doppel-outer-dark">
          <div className="doppel-inner-dark p-6 xl:min-h-0">
            <AnalysisPanel
              onSeek={(ts) => transcriptViewerRef.current?.seekTo(ts)}
              analysis={{
                executiveSummary: data.summary,
                healthScore: data.healthScore,
                actionItems: data.actionItems.map((item: any) => ({
                  task: item.task || item.content,
                  owner: item.owner || 'Unknown',
                  priority: item.priority || 'medium',
                  timestamp: item.timestamp,
                })),
                keyDecisions: data.decisions.map((d: any) => d.content || d),
                nextSteps: data.nextSteps.map((s: any) => ({
                  step: s.step || s.content,
                  date: s.date || 'TBD',
                })),
                salesScorecard: data.salesScorecard,
                interruptions: data.analytics?.interruptions || 0,
                questionsAsked: data.analytics?.questionsAsked || 0,
                speakerMetrics: data.analytics?.speakerMetrics || [],
              }}
            />
          </div>
        </div>

        <div className="doppel-outer-dark">
          <div className="doppel-inner-dark p-6 space-y-4">
            <div className="flex items-center gap-2 text-white">
              <Share2 className="w-4 h-4 text-emerald-400" />
              <h2 className="text-lg font-medium">Collaboration</h2>
            </div>
            <p className="text-sm text-zinc-400">
              Owner: {data.owner.name || data.owner.email}
            </p>

            {data.canManageCollaboration && (
              <>
                <label className="flex items-center justify-between gap-4 rounded-lg bg-zinc-900/70 px-4 py-3 text-sm">
                  <span className="text-zinc-300">Share this call with the team</span>
                  <input
                    type="checkbox"
                    checked={data.sharedWithTeam}
                    disabled={savingSettings}
                    onChange={(e) => void updateCollaboration({ sharedWithTeam: e.target.checked })}
                    className="h-4 w-4 accent-emerald-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 rounded-lg bg-zinc-900/70 px-4 py-3 text-sm">
                  <span className="flex items-center gap-2 text-zinc-300">
                    <LinkIcon className="w-3.5 h-3.5" />
                    Public share link
                  </span>
                  <input
                    type="checkbox"
                    checked={data.isPublic}
                    disabled={savingSettings}
                    onChange={async (e) => {
                      try {
                        const res = await fetch(`/api/calls/${id}/share`, { method: 'POST' });
                        const updated = await res.json();
                        if (!res.ok) throw new Error(updated.error || `Request failed (${res.status})`);
                        setData((c) => c ? { ...c, isPublic: updated.isPublic } : c);
                        toast.success(updated.isPublic ? 'Share link enabled' : 'Share link disabled');
                      } catch (err: any) {
                        toast.error(`Could not toggle share: ${err?.message || 'Unknown error'}`);
                      }
                    }}
                    className="h-4 w-4 accent-emerald-500"
                  />
                </label>

                {data.isPublic && (
                  <button
                    onClick={async () => {
                      // ponytail: clipboard.writeText rejects on insecure context, missing permission, or focus loss. wrap with try/catch + toast so the user knows the click worked (or didn't).
                      const link = `${window.location.origin}/share/${id}`;
                      try {
                        await navigator.clipboard.writeText(link);
                        toast.success('Share link copied to clipboard');
                      } catch (err: any) {
                        toast.error('Could not copy. Long-press the link below to copy manually.');
                        console.error('Copy share link failed:', err?.message);
                      }
                    }}
                    className="w-full rounded-lg bg-zinc-800 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-700 transition-colors"
                  >
                    Copy share link
                  </button>
                )}

                <div className="space-y-2">
                  <label className="text-sm text-zinc-400 flex items-center gap-2">
                    <UserRoundCheck className="w-4 h-4" />
                    Assign owner
                  </label>
                  <select
                    value={data.assignee?.id || ''}
                    disabled={savingSettings}
                    onChange={(e) =>
                      void updateCollaboration({
                        assigneeId: e.target.value ? e.target.value : null,
                      })
                    }
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="">Unassigned</option>
                    {teamMembers.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name || member.email}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {!data.canManageCollaboration && data.assignee && (
              <p className="text-sm text-zinc-300">
                Assigned to {data.assignee.name || data.assignee.email}
              </p>
            )}

            <div className="space-y-3 pt-2">
              <div className="flex items-center gap-2 text-sm text-zinc-300">
                <MessageSquarePlus className="w-4 h-4 text-emerald-400" />
                Comments
              </div>
              <div className="max-h-56 overflow-y-auto space-y-3">
                {data.comments.length === 0 ? (
                  <p className="text-sm text-zinc-500">No comments yet.</p>
                ) : (
                  data.comments.map((comment) => (
                    <div key={comment.id} className="rounded-lg bg-zinc-900/70 px-4 py-3">
                      <div className="flex items-center justify-between text-xs text-zinc-500 mb-2">
                        <span>{comment.author.name || comment.author.email}</span>
                        <span>{new Date(comment.createdAt).toLocaleString()}</span>
                      </div>
                      <p className="text-sm text-zinc-200">{comment.body}</p>
                    </div>
                  ))
                )}
              </div>

              <div className="space-y-2">
                <textarea
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder="Add a note for your team..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-3 text-sm text-white min-h-[96px]"
                />
                <button
                  onClick={() => void addComment()}
                  disabled={savingComment || !commentBody.trim()}
                  className="rounded-full bg-emerald-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {savingComment ? 'Saving...' : 'Add comment'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="doppel-outer-dark xl:min-h-0 xl:h-full xl:overflow-hidden">
        <div className="doppel-inner-dark p-6 xl:h-full xl:min-h-0 overflow-hidden flex flex-col">
          <ChatSidebar />
        </div>
      </div>
      </div>
    </motion.div>
  );
}
