'use client';

import { useState, useEffect } from 'react';
import { useUser } from '@clerk/nextjs';
import { StatCard, BentoGrid } from '@/components/bento-stats';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { Upload, Calendar, Video, ExternalLink } from 'lucide-react';

interface AnalyticsData {
  totalCalls: number;
  totalActionItems: number;
  completionRate: number;
  avgHealthScore: number;
  avgCloseProbability: number;
  recentCalls: Array<{
    id: string;
    filename: string;
    title?: string | null;
    displayName?: string;
    date: string;
    healthScore: number | null;
    sentiment: string | null;
    actionItemCount: number;
    closeProbability: number | null;
  }>;
}

export default function DashboardPage() {
  // `isLoaded` distinguishes "Clerk hasn't hydrated yet" from
  // "Clerk hydrated and the user is not signed in". Without this,
  // the previous useEffect bailed out on `!user?.id` and never set
  // `loading=false`, leaving the dashboard stuck on "..." / "Loading..."
  // forever on a hard refresh of a signed-in tab (the bug from the
  // 2026-06-30 video walkthrough).
  const { user, isLoaded: clerkLoaded } = useUser();
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cal, setCal] = useState<{ upcoming: Array<{ title: string; startTime: string; meetingLink: string | null; hasLink: boolean }>; active: Array<{ title: string }>; error?: string; code?: string } | null>(null);
  const [calLoading, setCalLoading] = useState(true);

  useEffect(() => {
    if (!clerkLoaded) return;
    if (!user?.id) {
      // Clerk is done hydrating and there's no signed-in user. The
      // route is gated, so this branch is rare (the layout would
      // normally redirect), but handle it gracefully instead of
      // leaving the cards stuck on "...".
      setLoading(false);
      return;
    }
    setError(null);
    setLoading(true);
    fetch(`/api/analytics?userId=${user.id}&days=30`)
      .then(r => { if (!r.ok) throw new Error('Failed to load analytics'); return r.json(); })
      .then(setData)
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [user?.id, clerkLoaded]);

  useEffect(() => {
    if (!clerkLoaded || !user?.id) return;
    setCalLoading(true);
    fetch('/api/calendar?action=check-meetings', { cache: 'no-store' })
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return { upcoming: [], active: [], error: j.error || 'Calendar not connected', code: j.code || null };
        return j;
      })
      .then(setCal)
      .catch(() => setCal({ upcoming: [], active: [], error: 'Failed to load calendar' }))
      .finally(() => setCalLoading(false));
  }, [clerkLoaded, user?.id]);

  const pendingActions = data
    ? data.totalActionItems - Math.round(data.totalActionItems * data.completionRate)
    : 0;

  // Show skeleton placeholders during load, real numbers once data arrives.
  // The loading prop on StatCard renders a fixed-size pulse skeleton so the
  // card dimensions don't change when data arrives (prevents CLS).
  const num = (
    getter: () => number,
    format: (n: number) => string = String,
    opts?: { emptyWhen?: (n: number, d: AnalyticsData | null) => boolean }
  ): string => {
    if (loading) return '0';
    const val = getter();
    if (opts?.emptyWhen?.(val, data)) return '—';
    return format(val);
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-semibold text-white mb-2">Dashboard</h1>
        <p className="text-zinc-400">Overview of your call analytics and performance</p>
      </div>

      <BentoGrid>
        <StatCard
          title="Total Calls"
          value={num(() => data?.totalCalls ?? 0)}
          subtitle="Last 30 days"
          delay={0}
          loading={loading}
        />
        <StatCard
          title="Avg Health Score"
          value={num(() => data?.avgHealthScore ?? 0, n => `${n}%`, {
            emptyWhen: (n, d) => n === 0 && (d?.totalCalls ?? 0) > 0,
          })}
          subtitle="Across all calls"
          delay={0.1}
          loading={loading}
        />
        <StatCard
          title="Pending Actions"
          value={pendingActions}
          subtitle="Require attention"
          delay={0.2}
          loading={loading}
        />
        <StatCard
          title="Avg Close Rate"
          value={num(() => data?.avgCloseProbability ?? 0, n => `${n}%`, {
            emptyWhen: (n, d) => n === 0 && (d?.totalCalls ?? 0) > 0,
          })}
          subtitle="Enrollment calls"
          delay={0.3}
          loading={loading}
        />
        <StatCard
          title="Completion Rate"
          value={num(() => data?.completionRate ?? 0, n => `${Math.round(n * 100)}%`)}
          subtitle="Action items completed"
          delay={0.4}
          loading={loading}
        />
        <StatCard
          title="Recent Calls"
          value={num(() => data?.recentCalls.length ?? 0)}
          subtitle="In last 30 days"
          delay={0.5}
          loading={loading}
        />
      </BentoGrid>

      {/* Calendar — easy access after Connect */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3 flex items-center justify-between" role="region" aria-label="Calendar status">
        <div className="flex items-center gap-3">
          <span className="w-8 h-8 rounded-lg bg-[#F26522]/10 flex items-center justify-center">
            <Calendar className="w-4 h-4 text-[#F26522]" />
          </span>
          <div>
            <p className="text-sm font-medium text-white">
              {calLoading ? 'Checking calendar…' : cal?.active?.length ? `${cal.active.length} live now` : cal?.upcoming?.length ? `${cal.upcoming.length} upcoming in 30 min` : 'Calendar connected — no meetings in next 30 min'}
            </p>
            <p className="text-xs text-zinc-400">
              {cal?.code === 'NOT_CONNECTED' || cal?.error?.includes('not connected') ? 'Connect Google Calendar to see meetings here' : 'Primary calendar · Next 7 days at /app/calendar'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {cal?.upcoming?.[0]?.meetingLink ? (
            <a
              href={cal.upcoming[0].meetingLink}
              target="_blank"
              rel="noreferrer"
              aria-label={`Join meeting: ${cal.upcoming[0].title}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-900"
            >
              <Video className="w-3.5 h-3.5" /> Join <ExternalLink className="w-3 h-3 opacity-70" />
            </a>
          ) : null}
          <Link
            href="/app/calendar"
            aria-label="Open Calendar"
            className="rounded-full bg-white text-zinc-900 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522] focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-900"
          >
            Open Calendar →
          </Link>
        </div>
      </div>

      {cal?.code === 'NOT_CONNECTED' && (
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 flex items-center justify-between">
          <p className="text-sm text-amber-200">Calendar not connected — connect once, then meetings appear here automatically.</p>
          <Link
            href="/integrations"
            aria-label="Connect Google Calendar"
            className="text-sm font-medium text-amber-300 underline hover:text-amber-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
          >
            Connect →
          </Link>
        </div>
      )}

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, delay: 0.6, ease: [0.32, 0.72, 0, 1] }}
        className="doppel-outer-dark"
      >
        <div className="doppel-inner-dark p-6">
          <h2 className="text-lg font-medium text-white mb-4">Recent Calls</h2>
          {error ? (
            <p className="text-red-400 text-center py-8">{error}</p>
          ) : loading ? (
            // Fixed-height skeleton to prevent CLS when data arrives
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="flex items-center justify-between py-3 px-3 rounded-lg">
                  <div className="flex-1">
                    <div className="h-4 w-32 rounded bg-zinc-800 animate-pulse" />
                    <div className="h-3 w-24 rounded bg-zinc-800/60 animate-pulse mt-2" />
                  </div>
                  <div className="h-6 w-12 rounded-full bg-zinc-800 animate-pulse" />
                </div>
              ))}
            </div>
          ) : !data || data.recentCalls.length === 0 ? (
            // Visual empty state — not a single line of "no calls yet".
            // Three concrete actions the user can take to get their first
            // call on the dashboard, with the most impactful (upload) at
            // the top. Replaces the one-line message that made the
            // dashboard feel empty/broken (the "made through vibecoding"
            // feel from the 2026-06-30 video walkthrough).
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-6 sm:p-8">
              <div className="flex items-center gap-3 mb-5">
                <div className="w-9 h-9 rounded-lg bg-[#F26522]/10 flex items-center justify-center">
                  <Upload className="w-4 h-4 text-[#F26522]" />
                </div>
                <div>
                  <p className="text-[15px] font-medium text-white">
                    Your first call shows up here in under 60 seconds.
                  </p>
                  <p className="text-[12.5px] text-zinc-400 mt-0.5">
                    Pick whichever path is easiest &mdash; same result either way.
                  </p>
                </div>
              </div>
              <ol className="space-y-2.5 text-[13px]">
                <li className="flex items-center gap-3 p-3 rounded-lg bg-zinc-900/60 border border-zinc-800/60 hover:border-zinc-700 transition-colors">
                  <span className="shrink-0 w-6 h-6 rounded-full bg-[#F26522] text-white text-[11px] font-mono font-semibold flex items-center justify-center">
                    1
                  </span>
                  <Link
                    href="/app/record"
                    aria-label="Upload an MP3 or record in browser, takes about 30 seconds"
                    className="flex-1 flex items-center justify-between rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522]"
                  >
                    <span className="text-white font-medium">
                      Upload an MP3 / record in browser
                    </span>
                    <span className="text-[11px] text-zinc-400">~30s</span>
                  </Link>
                </li>
                <li className="flex items-center gap-3 p-3 rounded-lg bg-zinc-900/60 border border-zinc-800/60 hover:border-zinc-700 transition-colors">
                  <span className="shrink-0 w-6 h-6 rounded-full bg-zinc-800 text-zinc-300 text-[11px] font-mono font-semibold flex items-center justify-center">
                    2
                  </span>
                  <Link
                    href="/extension"
                    aria-label="Capture live from Google Meet with auto-save"
                    className="flex-1 flex items-center justify-between rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522]"
                  >
                    <span className="text-white font-medium">
                      Capture live from Google Meet
                    </span>
                    <span className="text-[11px] text-zinc-400">auto-save</span>
                  </Link>
                </li>
                <li className="flex items-center gap-3 p-3 rounded-lg bg-zinc-900/60 border border-zinc-800/60">
                  <span className="shrink-0 w-6 h-6 rounded-full bg-zinc-800 text-zinc-300 text-[11px] font-mono font-semibold flex items-center justify-center">
                    3
                  </span>
                  <span className="flex-1 text-zinc-400">
                    <span className="text-white font-medium">Paste a Zoom/Meet link</span>
                    <span className="text-zinc-400"> &mdash; coming soon</span>
                  </span>
                </li>
              </ol>
            </div>
          ) : (
            <div className="space-y-3">
              {data?.recentCalls.map((call) => {
                const score = call.healthScore ?? call.closeProbability ?? 0;
                const scoreColor = score >= 70 ? 'bg-emerald-500/10 text-emerald-400' : score >= 40 ? 'bg-yellow-500/10 text-yellow-400' : 'bg-red-500/10 text-red-400';
                return (
                  <Link
                    key={call.id}
                    href={`/app/calls/${call.id}`}
                    aria-label={`View call: ${call.displayName ?? call.filename}`}
                    className="flex items-center justify-between py-3 border-b border-zinc-800 hover:bg-zinc-800/50 px-3 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522]"
                  >
                    <div>
                      <p className="text-white font-medium">{call.displayName ?? call.filename}</p>
                      <p className="text-sm text-zinc-400">
                        {call.date ? new Date(call.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Unknown date'}
                        {call.actionItemCount > 0 && ` · ${call.actionItemCount} action items`}
                      </p>
                    </div>
                    <span className={`px-3 py-1 rounded-full text-sm ${scoreColor}`}>
                      {Math.round(score)}%
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
