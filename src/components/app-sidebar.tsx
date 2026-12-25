'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import * as Navigation from 'next/navigation';
import * as Clerk from '@clerk/nextjs';
import {
  LayoutDashboard,
  Phone,
  Mic,
  Radio,
  BarChart3,
  Crosshair,
  Users,
  Plug,
  Settings,
  LogOut,
  Calendar,
  ShieldCheck,
  CreditCard,
  X,
} from 'lucide-react';
import GaugeLogo from '@/components/gauge-logo';

export interface UserData {
  firstName?: string | null;
  lastName?: string | null;
  imageUrl?: string | null;
  email?: string | null;
  id?: string | null;
}

export interface AppSidebarProps {
  user?: UserData | null;
  isOpen?: boolean;
  onClose?: () => void;
  className?: string;
}

const navItems = [
  { href: '/app', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/app/calls', label: 'Calls', icon: Phone },
  { href: '/app/record', label: 'Record', icon: Mic },
  { href: '/app/calendar', label: 'Calendar', icon: Calendar },
  { href: '/app/live', label: 'Live Assistant', icon: Radio },
  { href: '/app/intelligence', label: 'Intelligence', icon: Crosshair },
  { href: '/team', label: 'Team', icon: Users },
  { href: '/dashboard', label: 'Analytics', icon: BarChart3 },
  { href: '/integrations', label: 'Integrations', icon: Plug },
  { href: '/billing', label: 'Billing', icon: CreditCard },
  { href: '/settings', label: 'Settings', icon: Settings },
  { href: '/admin', label: 'Admin', icon: ShieldCheck },
];

export function AppSidebar({ user, isOpen = false, onClose, className = '' }: AppSidebarProps) {
  // Safe pathname retrieval (handles test environments where usePathname may not be mocked)
  let pathname = '';
  try {
    const navModule = Navigation as Record<string, any>;
    const getPathname = navModule['usePathname'];
    if (typeof getPathname === 'function') {
      pathname = getPathname() || '';
    }
  } catch {
    pathname = '';
  }

  // Safe clerk retrieval
  let clerk: any = null;
  try {
    const clerkModule = Clerk as Record<string, any>;
    const getClerk = clerkModule['useClerk'];
    if (typeof getClerk === 'function') {
      clerk = getClerk();
    }
  } catch {
    clerk = null;
  }

  // Fallback to clerk user if user prop is not explicitly passed
  let hookUser: any = null;
  try {
    const clerkModule = Clerk as Record<string, any>;
    const getUser = clerkModule['useUser'];
    if (typeof getUser === 'function') {
      const res = getUser();
      hookUser = res?.user ?? null;
    }
  } catch {
    hookUser = null;
  }

  const effectiveUser = user !== undefined ? user : (hookUser ? {
    firstName: hookUser.firstName ?? null,
    lastName: hookUser.lastName ?? null,
    imageUrl: hookUser.imageUrl ?? null,
    email: hookUser.primaryEmailAddress?.emailAddress ?? (typeof hookUser.primaryEmailAddress?.toString === 'function' ? hookUser.primaryEmailAddress.toString() : ''),
    id: hookUser.id ?? null,
  } : null);

  // Close drawer on Escape key when open
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Gate the Admin entry point on the ADMIN_EMAILS allowlist. The sidebar
  // must not surface an operations console to regular/free users — the API
  // already 403s non-admins, this only removes the dead link.
  const [showAdmin, setShowAdmin] = useState(false);
  useEffect(() => {
    // Unit tests that mount the full shell stub global fetch with strict
    // MockResolvedValueOnce chains for their own endpoints; a sidebar
    // admin-probe would silently consume their queued response. The probe
    // is therefore inert under Vitest; src/components/app-sidebar.test.tsx
    // clears process.env.VITEST to exercise it explicitly.
    if (process.env.VITEST) return;
    let cancelled = false;
    fetch('/api/admin/session', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { admin: false }))
      .then((data: { admin?: boolean }) => { if (!cancelled) setShowAdmin(Boolean(data?.admin)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const visibleNavItems = showAdmin ? navItems : navItems.filter((item) => item.href !== '/admin');

  function getDisplayName() {
    if (!effectiveUser) return null;
    if (effectiveUser.firstName) {
      return effectiveUser.lastName ? `${effectiveUser.firstName} ${effectiveUser.lastName}` : effectiveUser.firstName;
    }
    if (effectiveUser.email) return effectiveUser.email.split("@")[0];
    return null;
  }

  const displayName = getDisplayName();

  const handleSignOut = () => {
    onClose?.();
    if (clerk?.signOut) {
      clerk.signOut({ redirectUrl: '/' });
    } else {
      window.location.href = '/';
    }
  };

  return (
    <>
      {/* Mobile backdrop overlay */}
      {isOpen && (
        <div
          role="presentation"
          onClick={onClose}
          className="fixed inset-0 bg-black/70 z-40 md:hidden backdrop-blur-sm transition-opacity"
        />
      )}

      {/* Sidebar: desktop fixed-width flex column, mobile slide-over drawer */}
      <aside
        aria-label="Application navigation"
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-linear-surface border-r border-linear-secondary flex flex-col shrink-0 transition-transform duration-300 ease-in-out md:static md:translate-x-0 ${
          isOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full md:shadow-none'
        } ${className}`}
      >
        <div className="p-6 flex items-center justify-between">
          <Link href="/" onClick={onClose} className="flex items-center gap-3 min-w-0">
            {effectiveUser?.imageUrl ? (
              <img
                src={effectiveUser.imageUrl}
                alt={displayName ?? "Gauge"}
                width={36}
                height={36}
                className="w-9 h-9 rounded-full object-cover shrink-0"
              />
            ) : (
              <GaugeLogo className="shrink-0" size={32} />
            )}
            <span className="text-[15px] font-semibold tracking-tight text-white truncate">
              {displayName ?? "Gauge"}
            </span>
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="md:hidden p-1.5 -mr-2 rounded-lg text-white/50 hover:text-white hover:bg-white/5 transition-colors focus:outline-none focus:ring-2 focus:ring-[#F26522]"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 px-3 overflow-y-auto">
          {visibleNavItems.map((item) => {
            const isRoot = item.href === '/app';
            const isActive = isRoot
              ? pathname === '/app'
              : pathname === item.href || pathname.startsWith(item.href + '/');
            const Icon = item.icon;

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onClose}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors mb-1 ${
                  isActive
                    ? 'bg-white/10 text-white'
                    : 'text-white/40 hover:text-white hover:bg-white/5'
                }`}
                aria-current={isActive ? 'page' : undefined}
              >
                <Icon className="w-5 h-5" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-linear-secondary">
          <button
            type="button"
            onClick={handleSignOut}
            className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-white/40 hover:text-white hover:bg-white/5 w-full transition-colors"
          >
            <LogOut className="w-5 h-5" />
            Sign Out
          </button>
        </div>
      </aside>
    </>
  );
}
