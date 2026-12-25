"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { useAuthGate } from "@/components/auth-gate-provider";
import { isPublicPagePath } from "@/lib/auth-redirect";
import { cn } from "@/lib/cn";
import {
  LayoutDashboard,
  Plug,
  CreditCard,
  FileCode,
  Mic,
  Settings,
  Users,
  History,
  Activity,
} from "lucide-react";

interface Command {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string; size?: number }>;
  href: string;
  shortcut?: string;
}

const commands: Command[] = [
  { id: "dashboard", label: "Go to Dashboard", icon: LayoutDashboard, href: "/dashboard" },
  { id: "integrations", label: "Configure Integrations (Salesforce / HubSpot)", icon: Plug, href: "/integrations" },
  { id: "pricing", label: "View Pricing", icon: CreditCard, href: "/pricing" },
  { id: "docs", label: "Documentation", icon: FileCode, href: "/api-docs" },
  { id: "app", label: "Open App", icon: Mic, href: "/app" },
  { id: "settings", label: "Settings", icon: Settings, href: "/settings" },
  { id: "billing", label: "Billing", icon: CreditCard, href: "/billing" },
  { id: "team", label: "Team", icon: Users, href: "/team" },
  { id: "changelog", label: "Changelog", icon: History, href: "/changelog" },
  { id: "status", label: "System Status", icon: Activity, href: "/status" },
];

export function CommandMenu() {
  const router = useRouter();
  const { user, isLoaded } = useUser();
  const authGate = useAuthGate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = query.trim()
    ? commands.filter((c) =>
        c.label.toLowerCase().includes(query.toLowerCase()),
      )
    : commands;

  const handleSelect = useCallback(
    (href: string) => {
      setOpen(false);
      setQuery("");
      if (!isLoaded || (!user && !isPublicPagePath(href))) {
        if (authGate) {
          authGate.openAuthGate(href);
          return;
        }
      }
      router.push(href);
    },
    [router, isLoaded, user, authGate],
  );

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (authGate?.isOpen) return;
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((prev) => !prev);
        setQuery("");
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [authGate?.isOpen]);

  useEffect(() => {
    if (open && inputRef.current) {
      inputRef.current.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setQuery("");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick command menu"
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh]"
      onClick={() => { setOpen(false); setQuery(""); }}
    >
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative w-full max-w-lg overflow-hidden",
          "bg-gray-950 border border-gray-800 rounded-xl shadow-lg",
          "animate-in fade-in zoom-in-95 duration-150",
        )}
      >
        <div className="flex items-center gap-3 border-b border-gray-800 px-4">
          <span className="text-white/40 text-sm" aria-hidden="true">⌘</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command or search..."
            aria-label="Type a command or search"
            className="flex-1 bg-transparent py-4 text-sm text-white placeholder:text-white/30 outline-none"
          />
        </div>
        <div className="max-h-72 overflow-y-auto p-2 space-y-0.5">
          {filtered.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-white/30">
              No results found.
            </p>
          )}
          {filtered.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              onClick={() => handleSelect(cmd.href)}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                "text-white/70 hover:text-white hover:bg-white/5",
              )}
            >
              <cmd.icon size={16} className="text-white/60 shrink-0" />
              <span className="flex-1">{cmd.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
