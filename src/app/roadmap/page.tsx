import Nav from "@/components/nav";
import { Compass, CheckCircle, Clock, ArrowRight } from "lucide-react";
import Link from "next/link";

export const metadata = {
  title: "Roadmap — Gauge",
  description: "What we've shipped, what we're building, and what's next. Transparent product development.",
};

interface RoadmapItem {
  title: string;
  status: "shipped" | "in-progress" | "next";
  detail: string;
  date?: string;
}

const shipped: RoadmapItem[] = [
  { title: "Landing page rewrite", status: "shipped", detail: "$9/mo flat pricing, no fake social proof, product preview card", date: "PR #42" },
  { title: "/demo money page", status: "shipped", detail: "5 sample calls with curated sample summaries (demo fiction, clearly labeled)", date: "PR #43" },
  { title: "GDPR export + delete", status: "shipped", detail: "HMAC-signed download tokens, settings UI, 30-day deletion", date: "PR #44" },
  { title: "V1 public API + scoped keys", status: "shipped", detail: "Rate limiting (60/600 req/min), per-key usage tracking", date: "PR #52" },
  { title: "API docs page", status: "shipped", detail: "Dedicated /api-docs/v1 with examples", date: "PR #61" },
  { title: "SEO + JSON-LD + sitemap", status: "shipped", detail: "21+ public routes, robots.txt, structured data", date: "PR #53" },
  { title: "Public /changelog page", status: "shipped", detail: "Renders CHANGELOG.md as styled HTML", date: "2026-06" },
  { title: "Public /roadmap page", status: "shipped", detail: "You're looking at it", date: "2026-06" },
  { title: "Bot-free marketing page", status: "shipped", detail: "/no-bot — Otter lawsuit wedge, consent-first design", date: "2026-06" },
  { title: "Pricing toggle + FAQ", status: "shipped", detail: "Monthly/annual with 17% discount, 6-question FAQ accordion", date: "PR #77" },
  { title: "Competitor comparison pages", status: "shipped", detail: "/vs/otter-ai, /vs/fireflies, /vs/fathom, /vs/tldv, /vs/gong, /otter-alternative", date: "PRs #105–#115" },
  { title: "4 vertical prompt templates", status: "shipped", detail: "Sales-BANT, Sales-MEDDIC, Recruiter-fit, Journalist-interview", date: "PR #116" },
  { title: "Cost optimization", status: "shipped", detail: "Whisper-1 → Groq whisper-large-v3 (30x), gpt-4o → gpt-4o-mini (10x), transcript char cap, embedding cap", date: "PRs #124-#127" },
  { title: "Dashboard redesign", status: "shipped", detail: "Actionable stats first, clickable call rows, AI assistant 2-row span", date: "PR #131" },
  { title: "AI chat with meetings", status: "shipped", detail: "RAG over call embeddings — 'Ask Gauge' across all calls (Pro)", date: "2026-08" },
  { title: "Public share links (SEO moat)", status: "shipped", detail: "Opt-in public transcript pages, Google-indexed via sitemap", date: "2026-08" },
  { title: "Manager scorecard view", status: "shipped", detail: "/team/performance — health scores by rep with CSV export", date: "2026-08" },
  { title: "Real-time live transcription", status: "shipped", detail: "Browser SpeechRecognition live captions + SSE streaming, extension live captions", date: "2026-08" },
  { title: "React Doctor CI + doctor.config", status: "shipped", detail: "Score 37 → 0 errors on main, legitimate side-effects ignored", date: "PRs #128-#129" },
];

const inProgress: RoadmapItem[] = [
  { title: "Chrome Web Store submission", status: "in-progress", detail: "Extension is downloadable today; store build + listing in preparation" },
  { title: "Paddle live verification", status: "in-progress", detail: "Checkout code wired; live price IDs + sandbox E2E verification pending" },
];

const next: RoadmapItem[] = [
  { title: "Zoom App Marketplace", status: "next", detail: "4-week submission process, bot-free recording integration" },
  { title: "Self-host Whisper at scale", status: "next", detail: "faster-whisper on Hetzner at 3k+ users, 80% cost saving" },
  { title: "Mobile app (native)", status: "next", detail: "iOS/Android — PWA shipped for v1, native = v2" },
];

function RoadmapSection({
  items,
  icon,
  title,
  accent,
}: {
  items: RoadmapItem[];
  icon: React.ReactNode;
  title: string;
  accent: string;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-6">
        <span className={accent}>{icon}</span>
        <h2 className="text-2xl font-semibold">{title}</h2>
        <span className="ml-2 text-sm text-zinc-400">({items.length})</span>
      </div>
      <div className="grid gap-4">
        {items.map((item) => (
          <div key={item.title} className="doppel-outer">
            <div className="doppel-inner p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <h3 className="font-medium text-zinc-900 mb-1">{item.title}</h3>
                  <p className="text-sm text-zinc-500 leading-relaxed">{item.detail}</p>
                </div>
                {item.date && (
                  <span className="shrink-0 text-xs font-mono text-[#F26522] bg-[#F26522]/10 px-2 py-1 rounded-full">
                    {item.date}
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function RoadmapPage() {
  return (
    <>
      <Nav />
      <main id="main" className="min-h-screen bg-white text-zinc-900">
        <div className="max-w-3xl mx-auto px-6 py-20">
          <div className="eyebrow inline-flex items-center gap-2 mb-6">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F26522]/10 text-[#F26522] text-[11px] font-semibold">
              <Compass className="w-3.5 h-3.5" />
              Roadmap
            </span>
          </div>

          <h1 className="text-4xl font-bold tracking-tight mb-3">Where we&apos;re going</h1>
          <p className="text-zinc-500 text-lg mb-12">
            What we&apos;ve shipped, what we&apos;re building, and what&apos;s next.
            Transparent product development — no vague &quot;coming soon&quot; cards.
          </p>

          <div className="space-y-12">
            <RoadmapSection
              items={shipped}
              icon={<CheckCircle className="w-6 h-6 text-green-500" />}
              title="Shipped"
              accent=""
            />

            <RoadmapSection
              items={inProgress}
              icon={<Clock className="w-6 h-6 text-[#F26522]" />}
              title="In progress"
              accent=""
            />

            <RoadmapSection
              items={next}
              icon={<ArrowRight className="w-6 h-6 text-zinc-400" />}
              title="Next"
              accent=""
            />
          </div>

          <div className="mt-16 p-6 rounded-2xl bg-zinc-50 border border-zinc-200">
            <p className="text-sm text-zinc-600 leading-relaxed">
              <strong className="text-zinc-900">External-blocked items</strong> (need
              your keys/accounts): Paddle live checkout, Zoom/Meet/Teams dev accounts,
              HubSpot/Salesforce sandbox, Clerk Enterprise SSO, Neon paid plan for
              backups. See{" "}
              <Link href="/changelog" className="text-[#F26522] hover:underline">
                /changelog
              </Link>{" "}
              for the full shipped history.
            </p>
          </div>
        </div>
      </main>
    </>
  );
}