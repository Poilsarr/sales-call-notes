"use client";

import { Suspense, useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import Nav from "@/components/nav";
import { AppShell } from "@/components/app-shell";
import {
  Code, Layers, Users, Download, ArrowRight,
  CheckCircle2, Loader2, Link2, Unplug, Zap, AlertCircle,
} from "lucide-react";
import { toast } from "sonner";
import { BrandLogo } from "@/components/brand-logos";

type SupportedProvider = "hubspot" | "salesforce" | "teams" | "slack" | "google_calendar";

type ProviderStatus = {
  connected: boolean;
  enabled: boolean;
  syncedAt: string | null;
  configured: boolean;
  sandbox?: boolean;
  planId?: string | null;
  error?: string;
};

const integrations = [
  { brandId: "hubspot" as const, name: "HubSpot", desc: "Sync call notes and action items directly to HubSpot CRM deals and contacts.", status: "Live", provider: "hubspot" as const },
  { brandId: "salesforce" as const, name: "Salesforce", desc: "Push transcripts, summaries, and tasks to Salesforce opportunities.", status: "Live", provider: "salesforce" as const },
  { brandId: "teams" as const, name: "Microsoft Teams", desc: "Create Planner tasks and send channel messages with call summaries.", status: "Live", provider: "teams" as const },
  { brandId: "google_calendar" as const, name: "Google Calendar", desc: "Auto-detect meetings and join them for transcription.", category: "Calendar", status: "Live", provider: "google_calendar" as const },
  { brandId: "outlook_calendar" as const, name: "Outlook Calendar", desc: "Sync meetings from Microsoft 365 calendar for automatic capture.", status: "Coming Soon" },
  { brandId: "zoom" as const, name: "Zoom", desc: "Record and transcribe Zoom meetings directly from the platform.", status: "Coming Soon" },
  { brandId: "google_meet" as const, name: "Google Meet", desc: "Live captions via Chrome extension — no bot joins your call.", status: "Live", href: "/extension" },
  { brandId: "chrome_extension" as const, name: "Chrome Extension", desc: "Capture Google Meet captions live and save calls to your dashboard on meeting end.", status: "Live", href: "/extension" },
  { brandId: "slack" as const, name: "Slack", desc: "Post call summaries, action items, and weekly digests to Slack.", status: "Live", provider: "slack" as const },
  { brandId: "zapier" as const, name: "Zapier", desc: "Push Gauge events into 5,000+ apps via Zapier workflows.", status: "Live", href: "/integrations/zapier" },
  { icon: <Code size={22} />, name: "REST API", desc: "Build custom integrations with our full-featured REST API.", status: "Business+" },
  { icon: <Download size={22} />, name: "Webhooks", desc: "Receive real-time events when calls are transcribed and analyzed.", status: "Business+" },
  { icon: <Users size={22} />, name: "SSO / SAML 2.0", desc: "Enterprise single sign-on via SAML 2.0, Google, or Microsoft.", status: "Enterprise" },
];

function IntegrationsContent() {
  const { isLoaded: authLoaded, isSignedIn } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [fetchSucceeded, setFetchSucceeded] = useState(false);
  const [initialLoadDone, setInitialLoadDone] = useState(false);

  useEffect(() => {
    // Settle-retry: only bounce once auth has loaded, the initial
    // /api/integrations load has settled, the user is signed out, and the
    // fetch did not succeed (a successful fetch proves the session is valid
    // even if Clerk state is transiently cold). Transient API 401s only toast.
    if (!authLoaded || !initialLoadDone || isSignedIn || fetchSucceeded) return;
    const query = searchParams.toString();
    const current = `${pathname || "/integrations"}${query ? `?${query}` : ""}`;
    router.replace(`/sign-in?redirect_url=${encodeURIComponent(current)}`);
  }, [authLoaded, initialLoadDone, isSignedIn, fetchSucceeded, pathname, searchParams, router]);

  const [providerStates, setProviderStates] = useState<Record<SupportedProvider, ProviderStatus>>({
    hubspot: { connected: false, enabled: false, syncedAt: null, configured: false },
    salesforce: { connected: false, enabled: false, syncedAt: null, configured: false },
    teams: { connected: false, enabled: false, syncedAt: null, configured: false },
    slack: { connected: false, enabled: false, syncedAt: null, configured: false },
    google_calendar: { connected: false, enabled: false, syncedAt: null, configured: false },
  });
  const [providerLoading, setProviderLoading] = useState<Record<SupportedProvider, boolean>>({
    hubspot: false,
    salesforce: false,
    teams: false,
    slack: false,
    google_calendar: false,
  });
  const [teamsPlanId, setTeamsPlanId] = useState("");
  const [savingTeamsPlan, setSavingTeamsPlan] = useState(false);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const handledCallbackRef = useRef(false);

  const loadProviderStates = useCallback(async () => {
    try {
      const response = await fetch("/api/integrations", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Failed to load integrations");
      }
      setProviderStates(data.integrations);
      setTeamsPlanId(
        typeof data.integrations?.teams?.planId === "string"
          ? data.integrations.teams.planId
          : "",
      );
      // A successful fetch proves the session is valid — cancel any pending
      // signed-out bounce (cold Clerk state / transient 401 elsewhere).
      setFetchSucceeded(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load integrations");
    } finally {
      setInitialLoadDone(true);
    }
  }, []);

  useEffect(() => {
    observerRef.current = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add("is-visible");
            observerRef.current?.unobserve(e.target);
          }
        });
      }, { threshold: 0.1 }
    );
    document.querySelectorAll(".reveal").forEach((el) => observerRef.current?.observe(el));
    return () => observerRef.current?.disconnect();
  }, []);

  useEffect(() => {
    void loadProviderStates();
  }, [loadProviderStates]);

  const code = searchParams.get("code");
  const stateParam = searchParams.get("state");
  const providerParam = stateParam?.split(":")[0] ?? null;
  const slackConnected = searchParams.get("slack");
  const teamsConnected = searchParams.get("teams");
  const googleConnected = searchParams.get("google");
  const errorParam = searchParams.get("error");

  useEffect(() => {
    const provider = providerParam;

    if (handledCallbackRef.current) return;

    const error = searchParams.get("error");
    const errorDescription = searchParams.get("error_description");

    if (error && provider !== "slack") {
      handledCallbackRef.current = true;
      toast.error(errorDescription || `Connection failed: ${error}`);
      router.replace("/integrations");
      return;
    }

    if (slackConnected === "connected") {
      handledCallbackRef.current = true;
      toast.success("Slack connected");
      setProviderStates((prev) => ({
        ...prev,
        slack: { ...prev.slack, connected: true, enabled: true, syncedAt: new Date().toISOString(), error: undefined },
      }));
      router.replace("/integrations");
      return;
    }

    if (teamsConnected === "connected") {
      handledCallbackRef.current = true;
      toast.success("Microsoft Teams connected");
      setProviderStates((prev) => ({
        ...prev,
        teams: { ...prev.teams, connected: true, enabled: true, syncedAt: new Date().toISOString(), error: undefined },
      }));
      router.replace("/integrations");
      return;
    }

    if (googleConnected === "connected") {
      handledCallbackRef.current = true;
      toast.success("Google Calendar connected");
      // The server has already persisted the connection; refetch so the
      // provider state reflects the authoritative list.
      void loadProviderStates();
      router.replace("/integrations");
      return;
    }

    if (errorParam && errorParam.startsWith("slack_")) {
      handledCallbackRef.current = true;
      toast.error(decodeURIComponent(errorParam.replace("slack_", "")));
      router.replace("/integrations");
      return;
    }

    if (errorParam && errorParam.startsWith("teams_")) {
      handledCallbackRef.current = true;
      toast.error(decodeURIComponent(errorParam.replace("teams_", "")));
      router.replace("/integrations");
      return;
    }

    if (errorParam && errorParam.startsWith("google_")) {
      handledCallbackRef.current = true;
      const decoded = decodeURIComponent(errorParam.replace("google_", "")).replace(/_/g, " ");
      toast.error(`Google Calendar: ${decoded}`);
      router.replace("/integrations");
      return;
    }

    if (errorParam && !errorParam.startsWith("slack_") && !errorParam.startsWith("teams_") && !errorParam.startsWith("google_")) {
      // Catch-all for OAuth errors routed via ?error= (e.g. missing_params, invalid_nonce, forbidden)
      handledCallbackRef.current = true;
      toast.error(decodeURIComponent(errorParam).replace(/_/g, " "));
      router.replace("/integrations");
      return;
    }

    if (!code || (provider !== "hubspot" && provider !== "salesforce" && provider !== "teams")) return;

    handledCallbackRef.current = true;
    setProviderLoading((current) => ({ ...current, [provider]: true }));

    void (async () => {
      try {
        const response = await fetch("/api/integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider, code, state: stateParam }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Failed to save integration");
        setProviderStates((prev) => ({
          ...prev,
          [provider]: { ...prev[provider], connected: true, enabled: true, syncedAt: new Date().toISOString(), error: undefined },
        }));
        toast.success(`${integrations.find((item) => item.provider === provider)?.name || "Provider"} connected`);
      } catch (callbackError) {
        const msg = callbackError instanceof Error ? callbackError.message : "Could not complete connection";
        setProviderStates((prev) => ({
          ...prev,
          [provider]: { ...prev[provider], error: msg },
        }));
        toast.error(msg);
      } finally {
        setProviderLoading((current) => ({ ...current, [provider]: false }));
        router.replace("/integrations");
      }
    })();
  }, [router, code, providerParam, searchParams, stateParam, slackConnected, teamsConnected, googleConnected, errorParam, loadProviderStates]);

  const connectProvider = async (provider: SupportedProvider) => {
    if (!providerStates[provider].configured) {
      toast.error("OAuth credentials are not configured for this provider yet.");
      return;
    }
    setProviderLoading((current) => ({ ...current, [provider]: true }));
    setProviderStates((prev) => ({
      ...prev,
      [provider]: { ...prev[provider], error: undefined },
    }));
    try {
      const authUrl = provider === "slack"
        ? "/api/integrations/slack/connect"
        : provider === "teams"
        ? "/api/integrations/teams/connect"
        : await fetch(`/api/integrations?action=auth-url&provider=${provider}`).then(async (r) => {
            const data = await r.json();
            if (!r.ok) throw new Error(data.error || "Failed to start OAuth flow");
            return data.authUrl;
          });
      window.location.assign(authUrl);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Could not start OAuth flow";
      setProviderStates((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], error: msg },
      }));
      toast.error(msg);
      setProviderLoading((current) => ({ ...current, [provider]: false }));
    }
  };

  const disconnectProvider = async (provider: SupportedProvider) => {
    setProviderLoading((current) => ({ ...current, [provider]: true }));
    try {
      const response = await fetch("/api/integrations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to disconnect integration");
      setProviderStates((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], connected: false, enabled: false, syncedAt: null, error: undefined },
      }));
      if (provider === "teams") setTeamsPlanId("");
      toast.success(`${integrations.find((item) => item.provider === provider)?.name || "Provider"} disconnected`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Could not disconnect integration";
      setProviderStates((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], error: msg },
      }));
      toast.error(msg);
    } finally {
      setProviderLoading((current) => ({ ...current, [provider]: false }));
    }
  };

  const saveTeamsPlannerPlanId = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = teamsPlanId.trim();
    if (!trimmed) {
      toast.error("Enter a Microsoft Planner plan ID first");
      return;
    }
    setSavingTeamsPlan(true);
    try {
      const response = await fetch("/api/integrations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "teams", planId: trimmed }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Failed to save Planner plan ID");
      }
      setProviderStates((prev) => ({
        ...prev,
        teams: { ...prev.teams, planId: data.planId ?? trimmed, error: undefined },
      }));
      toast.success("Microsoft Planner plan ID saved");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Could not save Planner plan ID";
      setProviderStates((prev) => ({
        ...prev,
        teams: { ...prev.teams, error: msg },
      }));
      toast.error(msg);
    } finally {
      setSavingTeamsPlan(false);
    }
  };

  const pageContent = (
    <div className="min-h-screen bg-linear-black text-white">
      <div className={isSignedIn ? "hidden" : ""}>
        <Nav />
      </div>

      {/* Hero */}
      <section className={isSignedIn ? "pt-10 pb-12 sm:pt-14 sm:pb-16 px-5 sm:px-8 lg:px-12 bg-linear-black overflow-hidden border-b border-linear-secondary/40" : "pt-36 pb-16 sm:pt-40 sm:pb-20 px-5 sm:px-8 lg:px-12 bg-linear-black overflow-hidden border-b border-linear-secondary/40"}>
        <div className="max-w-[1440px] mx-auto text-center">
          <div className="eyebrow inline-flex items-center gap-2 mb-6 reveal text-zinc-300 border-white/10 bg-white/5">
            <Link2 size={12} /> Connect your stack
          </div>
          <h1 className="text-[clamp(2rem,5vw,4.5rem)] font-medium leading-[1.08] tracking-[-0.03em] mb-4 text-white">
            Works where<br />
            <span className="text-zinc-400">you already work</span>
          </h1>
          <p className="text-zinc-400 max-w-xl mx-auto text-[14px]">
            Gauge integrates with your CRM, calendar, and communication tools.
          </p>
        </div>
      </section>

      {/* Integrations Grid */}
      <section className="py-12 sm:py-16 lg:py-20 px-5 sm:px-8 lg:px-12 bg-linear-black">
        <div className="max-w-[1440px] mx-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {integrations.map((int, i) => {
            const isConfigured = int.provider ? providerStates[int.provider].configured : true;
            const badgeText = int.provider
              ? isConfigured
                ? int.status
                : "Setup Required"
              : int.status;
            const badgeClass = int.provider && !isConfigured
              ? "bg-amber-500/15 text-amber-400 border border-amber-500/30"
              : int.status === "Live"
              ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
              : int.status === "Coming Soon"
              ? "bg-zinc-800 text-zinc-300 border border-zinc-700/50"
              : int.status === "Business+"
              ? "bg-[#F26522]/15 text-[#F26522] border border-[#F26522]/30"
              : "bg-zinc-800 text-zinc-300 border border-zinc-700/50";
            return (
              <div key={int.name} className="reveal" style={{ transitionDelay: `${i * 0.04}s` }}>
                <div className="doppel-outer-dark h-full group">
                  <div className="doppel-inner-dark bg-linear-surface border-linear-secondary p-6 h-full flex flex-col">
                    <div className="flex items-start justify-between mb-4">
                      {"brandId" in int ? (
                        <BrandLogo id={(int as { brandId: string }).brandId} />
                      ) : (
                        <div className="w-11 h-11 rounded-xl bg-zinc-800/80 border border-linear-secondary flex items-center justify-center text-zinc-400 group-hover:text-white group-hover:bg-zinc-700/80 transition-all duration-500">
                          {(int as { icon: React.ReactNode }).icon}
                        </div>
                      )}
                      <span className={`text-[10px] font-medium px-2.5 py-0.5 rounded-full ${badgeClass}`}>{badgeText}</span>
                    </div>
                    <h3 className="text-[14px] font-semibold tracking-tight mb-1.5 text-white">{int.name}</h3>
                    <p className="text-[13px] text-zinc-400 leading-relaxed flex-1">{int.desc}</p>
                    {int.href ? (
                      <div className="mt-5 pt-4 border-t border-linear-secondary flex justify-end">
                        <a
                          href={int.href}
                          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F26522] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522] rounded"
                        >
                          Set up →
                        </a>
                      </div>
                    ) : int.provider ? (
                      <div className="mt-5 pt-4 border-t border-linear-secondary">
                        {providerStates[int.provider].error && (
                          <div className="flex items-start gap-2 mb-3 text-[12px] text-red-300 bg-red-500/10 border border-red-500/20 px-3 py-2 rounded-lg">
                            <AlertCircle size={14} className="shrink-0 mt-0.5" />
                            <span>{providerStates[int.provider].error}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            {providerStates[int.provider].connected ? (
                              <>
                                <div className="flex items-center gap-2 text-[13px] text-emerald-400">
                                  <CheckCircle2 size={15} />
                                  <span>Connected</span>
                                </div>
                                {providerStates[int.provider].syncedAt && (
                                  <p className="text-[11px] text-zinc-400 mt-0.5">
                                    Updated {new Date(providerStates[int.provider].syncedAt as string).toLocaleDateString()}
                                  </p>
                                )}
                              </>
                            ) : isConfigured ? (
                              <>
                                <div className="flex items-center gap-2 text-[13px] text-zinc-300">
                                  <Link2 size={15} />
                                  <span>OAuth required</span>
                                </div>
                                <p className="text-[11px] text-zinc-400 mt-0.5">Connect to save access tokens.</p>
                              </>
                            ) : (
                              <>
                                <div className="flex items-center gap-2 text-[13px] text-amber-400">
                                  <AlertCircle size={15} />
                                  <span>Credentials not set</span>
                                </div>
                                <p className="text-[11px] text-zinc-400 mt-0.5">
                                  Server OAuth credentials are not set — contact your workspace admin.
                                </p>
                              </>
                            )}
                          </div>

                          {providerStates[int.provider].connected ? (
                            <button
                              onClick={() => disconnectProvider(int.provider)}
                              disabled={providerLoading[int.provider]}
                              className="shrink-0 inline-flex items-center gap-2 px-4 py-2 rounded-full border border-zinc-700 bg-zinc-800/80 text-[11px] font-medium text-zinc-300 hover:text-white hover:bg-zinc-700 transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
                            >
                              {providerLoading[int.provider] ? (
                                <Loader2 size={14} className="animate-spin" />
                              ) : (
                                <Unplug size={14} />
                              )}
                              Disconnect
                            </button>
                          ) : (
                            <button
                              onClick={() => connectProvider(int.provider)}
                              disabled={providerLoading[int.provider] || !isConfigured}
                              title={!isConfigured ? "OAuth credentials not configured" : undefined}
                              className="shrink-0 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#F26522] text-white text-[11px] font-semibold hover:bg-[#e05a1a] transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-[#F26522] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522]"
                            >
                              {providerLoading[int.provider] ? (
                                <Loader2 size={14} className="animate-spin" />
                              ) : (
                                <ArrowRight size={14} />
                              )}
                              Connect
                            </button>
                          )}
                        </div>
                        {int.provider === "teams" && providerStates.teams.connected && (
                          <form
                            onSubmit={(e) => void saveTeamsPlannerPlanId(e)}
                            className="mt-3 pt-3 border-t border-linear-secondary/60 flex items-center gap-2"
                          >
                            <label htmlFor="teams-planner-plan-id" className="sr-only">
                              Planner Plan ID
                            </label>
                            <input
                              id="teams-planner-plan-id"
                              type="text"
                              value={teamsPlanId}
                              onChange={(e) => setTeamsPlanId(e.target.value)}
                              placeholder="Planner Plan ID (for task sync)"
                              className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[12px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#F26522]"
                            />
                            <button
                              type="submit"
                              disabled={savingTeamsPlan || !teamsPlanId.trim()}
                              className="shrink-0 rounded-lg bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50 transition-colors"
                            >
                              {savingTeamsPlan ? "Saving..." : "Save"}
                            </button>
                          </form>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* CTA */}
        <div className="mt-8 reveal">
          <div className="doppel-outer-dark group">
            <div className="doppel-inner-dark bg-linear-surface border-linear-secondary p-10 sm:p-14 lg:p-20 text-center relative overflow-hidden">
              <div className="relative z-10">
                <h2 className="text-[clamp(1.25rem,3vw,2.25rem)] font-medium leading-[1.12] tracking-[-0.02em] mb-3 text-white">
                  Need a custom integration?
                </h2>
                <p className="text-zinc-400 mb-8 text-[14px]">We support custom integrations via our REST API and webhooks.</p>
                <Link
                  href="/sign-up"
                  className="group inline-flex items-center gap-2 bg-[#F26522] hover:bg-[#e05a1a] text-white text-[13px] rounded-full pl-5 pr-2 py-2 transition-colors duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522]"
                >
                  <span className="flex flex-col overflow-hidden h-[20px]">
                    <span className="transition-transform duration-500 ease-[cubic-bezier(0.25,0.1,0.25,1)] group-hover:-translate-y-1/2 leading-[20px]">
                      Get started free
                    </span>
                    <span className="leading-[20px]">Get started free</span>
                  </span>
                  <span className="w-7 h-7 bg-white rounded-full flex items-center justify-center transition-transform duration-300 group-hover:translate-x-0.5">
                    <ArrowRight size={14} className="text-[#F26522]" />
                  </span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );

  if (isSignedIn) {
    return <AppShell>{pageContent}</AppShell>;
  }

  return <main>{pageContent}</main>;
}

export default function IntegrationsPageClient() {
  return (
    <Suspense fallback={
      <main className="min-h-screen bg-linear-black text-white flex items-center justify-center">
        <Loader2 size={24} className="animate-spin text-zinc-400" />
      </main>
    }>
      <IntegrationsContent />
    </Suspense>
  );
}
