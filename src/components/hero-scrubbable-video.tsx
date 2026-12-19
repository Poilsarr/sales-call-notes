"use client";

import { useEffect, useRef, useState } from "react";
import { Play, VolumeX, Volume2 } from "lucide-react";
import { trackEvent } from "@/lib/analytics";

export const HERO_SCRUBBABLE_VIDEO_SRC =
  process.env.NEXT_PUBLIC_DEMO_VIDEO_URL || "/videos/gauge-zoom-25s.mp4";
export const HERO_SCRUBBABLE_POSTER_SRC =
  process.env.NEXT_PUBLIC_DEMO_POSTER_URL ||
  "/videos/gauge-zoom-poster.jpg";
const CAPTIONS_SRC = "/videos/gauge-zoom-captions.vtt";

export const HERO_SCRUBBABLE_FILM_SLUG = "hero-scrubbable";
// Container truth: 25s silent studio film "Zoom" (see
// docs/marketing/VIDEO-ZOOM-SCRIPT.md): transcript-wall zoom → quote
// punch-in → Slack alert → summary/owners/scorecard → $9 flat → Gauge
// logo lockup. Matches the 5-cue VTT spanning 00:00–00:25 and the
// gauge-zoom-25s.mp4 container. NOT a seamless loop (ends on logo);
// the <video loop> attribute still cycles it in the hero.
export const HERO_SCRUBBABLE_DURATION_S = 25;

const ACCENT = "#F26522";

interface ScrubLine {
  /** Seek target in seconds (inside the matching VTT cue). */
  seekS: number;
  /** mm:ss chip shown on the line. */
  stamp: string;
  /** Accessible name fragment, e.g. "hook at 2 seconds". */
  aria: string;
  speaker: string;
  text: string;
}

/**
 * 4 tappable lines — same beats as the 4 VTT cues (hook / how / notes / signal).
 * Rendered by <ScrubSummarySection/> below the fold; this component only
 * listens for `gauge:scrub` events carrying a `seekS` detail.
 */
export const HERO_SCRUBBABLE_LINES: ScrubLine[] = [
  {
    seekS: 2,
    stamp: "00:00",
    aria: "hook at 0 seconds",
    speaker: "Gauge",
    text: "One line changes the deal.",
  },
  {
    seekS: 7,
    stamp: "00:07",
    aria: "quote at 7 seconds",
    speaker: "Customer",
    text: "We're also looking at Gong — said once, fourteen minutes in.",
  },
  {
    seekS: 12,
    stamp: "00:12",
    aria: "Slack alert at 12 seconds",
    speaker: "Slack",
    text: "In Slack before your follow-up lands: exact quote, speaker, timestamp.",
  },
  {
    seekS: 17,
    stamp: "00:17",
    aria: "notes at 17 seconds",
    speaker: "Gauge",
    text: "Summary, owners + dates, and the MEDDIC/BANT scorecard.",
  },
  {
    seekS: 24,
    stamp: "00:24",
    aria: "logo at 24 seconds",
    speaker: "Gauge",
    text: "Gauge — Know the moment. Start free: 300 minutes, no card.",
  },
];

/**
 * Hero scrubbable video — VIDEO ONLY (HOMEPAGE-V2).
 *
 * First paint = poster <img> only, zero video bytes (`preload="none"`,
 * <video> mounts only on click/scrub). Click unmutes/plays (film_play)
 * or a `gauge:scrub` CustomEvent `{seekS}` (dispatched by
 * <ScrubSummarySection/>) seeks into its VTT cue. Panel fills its column:
 * `h-full min-h-[440px] lg:min-h-[600px]`, poster/video `object-contain`
 * over a blurred-fill backdrop (full 16:9 creative always visible, never cropped).
 * Transform/opacity only.
 */
export function HeroScrubbableVideo() {
  const [activated, setActivated] = useState(false);
  const [muted, setMuted] = useState(true);
  const [controls, setControls] = useState(false);
  const [pendingSeek, setPendingSeek] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const firedRef = useRef(false);

  const firePlay = () => {
    if (firedRef.current) return;
    firedRef.current = true;
    trackEvent("film_play", {
      film: HERO_SCRUBBABLE_FILM_SLUG,
      duration_s: HERO_SCRUBBABLE_DURATION_S,
    });
  };

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted, activated]);

  // Apply a scrub requested before the <video> mounted.
  useEffect(() => {
    if (activated && pendingSeek !== null && videoRef.current) {
      videoRef.current.currentTime = pendingSeek;
      videoRef.current.play().catch(() => {});
      setPendingSeek(null);
    }
  }, [activated, pendingSeek]);

  const handleActivate = () => {
    if (!activated) setActivated(true);
    if (muted) {
      setMuted(false);
      setControls(true);
    }
    firePlay();
    // Play after mount; effect below handles the first activation.
    requestAnimationFrame(() => {
      videoRef.current?.play().catch(() => {});
    });
  };

  const seek = (ts: number) => {
    firePlay();
    if (!activated) {
      setActivated(true);
      setPendingSeek(ts);
      setMuted(false);
      setControls(true);
      return;
    }
    if (videoRef.current) {
      videoRef.current.currentTime = ts;
      videoRef.current.play().catch(() => {});
    }
    if (muted) {
      setMuted(false);
      setControls(true);
    }
  };

  // Below-fold scrub list drives this player via CustomEvent.
  const seekRef = useRef(seek);
  useEffect(() => {
    seekRef.current = seek;
  });
  useEffect(() => {
    const onScrub = (e: Event) => {
      const seekS = (e as CustomEvent<{ seekS: number }>).detail?.seekS;
      if (typeof seekS === "number" && Number.isFinite(seekS)) {
        seekRef.current(seekS);
      }
    };
    window.addEventListener("gauge:scrub", onScrub);
    return () => window.removeEventListener("gauge:scrub", onScrub);
  }, []);

  return (
    <div
      id="hero-video"
      className="relative h-full min-h-[440px] lg:min-h-[600px] doppel-outer overflow-hidden hero-plane-enter"
    >
      <p id="hero-video-caption" className="sr-only">
        25-second silent studio film with captions: one line changes the deal,
        the Gong quote, the Slack alert, summary/scorecard, $9 flat pricing,
        Gauge logo.
      </p>
      {/* Chapter chips overlay — top-left, drive the same seek() as the scrub list */}
      <div className="absolute top-3 left-3 z-10 flex flex-wrap gap-1.5">
        {HERO_SCRUBBABLE_LINES.map((line) => (
          <button
            key={line.seekS}
            type="button"
            onClick={() => seek(line.seekS)}
            aria-label={`Scrub to ${line.aria}`}
            className="text-[10px] font-mono font-medium text-white bg-black/75 backdrop-blur-sm border border-white/20 rounded-full px-2.5 py-1 hover:bg-black/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          >
            {line.stamp}
          </button>
        ))}
      </div>
      <div className="doppel-inner absolute inset-0 p-0 overflow-hidden">
        {!activated ? (
          <button
            type="button"
            onClick={handleActivate}
            aria-label="Play competitor-alert film — 25 seconds, sound off"
            aria-describedby="hero-video-caption"
            className="group absolute inset-0 block w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F26522] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
          >
            {/* Blurred fill backdrop — same poster, never crops the story */}
            <span
              aria-hidden
              className="absolute inset-0 scale-110 bg-cover bg-center blur-md"
              style={{ backgroundImage: `url(${HERO_SCRUBBABLE_POSTER_SRC})` }}
            />
            <span aria-hidden className="absolute inset-0 bg-white/40" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={HERO_SCRUBBABLE_POSTER_SRC}
              alt="Management demo preview — sales-call rival alert"
              className="absolute inset-0 w-full h-full object-contain"
              fetchPriority="high"
              decoding="async"
            />
            <span className="absolute inset-0 flex items-center justify-center">
              <span
                className="w-16 h-16 rounded-full flex items-center justify-center text-white shadow-md ring-2 ring-white/60 transition-transform duration-300 ease-out group-hover:scale-105"
                style={{ backgroundColor: ACCENT }}
              >
                <Play size={22} className="ml-0.5" fill="currentColor" aria-hidden />
              </span>
            </span>

            {/* Studio Floating Badges (Otter Style) */}
            <span className="absolute top-4 left-4 hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/80 backdrop-blur-md border border-white/20 text-white text-[11px] font-mono shadow-sm animate-fade-in pointer-events-none">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
              <span>LIVE · 00:14:22</span>
            </span>

            <span className="absolute top-4 right-4 hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-orange-950/85 backdrop-blur-md border border-[#F26522]/40 text-[#F26522] text-[11px] font-mono font-semibold shadow-sm pointer-events-none">
              <span>⚡ Gong detected (0.96)</span>
            </span>

            <span className="absolute bottom-14 left-4 hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-950/85 backdrop-blur-md border border-emerald-500/40 text-emerald-400 text-[11px] font-mono shadow-sm pointer-events-none">
              <span>✓ Auto-sync to CRM</span>
            </span>

            <span className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-white bg-black/75 backdrop-blur-sm border border-white/20 rounded-full px-3 py-1.5">
                Zoom film — 0:25, sound off
              </span>
              <span className="shrink-0 w-11 h-11 rounded-full bg-black/70 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white">
                <VolumeX size={16} aria-hidden />
              </span>
            </span>
          </button>
        ) : (
          <>
            <video
              ref={videoRef}
              autoPlay
              muted={muted}
              loop
              playsInline
              preload="metadata"
              poster={HERO_SCRUBBABLE_POSTER_SRC}
              className="absolute inset-0 w-full h-full object-contain bg-[#131316]"
              controls={controls}
              aria-label="Zoom film — 25 seconds"
              aria-describedby="hero-video-caption"
            >
              <source src={HERO_SCRUBBABLE_VIDEO_SRC} type="video/mp4" />
              <track
                kind="captions"
                src={CAPTIONS_SRC}
                srcLang="en"
                label="English"
                default
              />
              Your browser does not support the video tag.
            </video>
            {muted && (
              <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-white bg-black/75 backdrop-blur-sm border border-white/20 rounded-full px-3 py-1.5">
                  Zoom film — 0:25, sound off
                </span>
                <button
                  type="button"
                  onClick={handleActivate}
                  aria-label="Unmute hero video"
                  className="shrink-0 w-11 h-11 rounded-full bg-black/70 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white hover:bg-black/85 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black"
                >
                  {muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
