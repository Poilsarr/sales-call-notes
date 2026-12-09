'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Menu } from 'lucide-react';
import GaugeLogo from '@/components/gauge-logo';
import { AppSidebar, type UserData } from '@/components/app-sidebar';

export interface AppShellProps {
  user?: UserData | null;
  children: React.ReactNode;
  className?: string;
}

export function AppShell({ user, children, className = '' }: AppShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className={`flex h-screen bg-linear-black overflow-hidden ${className}`}>
      {/* Sidebar: desktop fixed column, mobile slide-over drawer */}
      <AppSidebar
        user={user}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Mobile top header bar */}
        <header className="flex md:hidden items-center justify-between px-4 py-3 bg-linear-surface border-b border-linear-secondary shrink-0">
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <GaugeLogo size={28} className="shrink-0" />
            <span className="text-[15px] font-semibold tracking-tight text-white truncate">Gauge</span>
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/5 transition-colors focus:outline-none focus:ring-2 focus:ring-[#F26522]"
            aria-label="Open navigation menu"
          >
            <Menu className="w-5 h-5" />
          </button>
        </header>

        {/* Scrollable page body */}
        <main id="main" className="flex-1 overflow-y-auto">
          {children}
        </main>
      </div>
    </div>
  );
}

export default AppShell;
