'use client';

import { motion } from 'framer-motion';

interface StatCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  trend?: 'up' | 'down' | 'neutral';
  delay?: number;
  loading?: boolean;
}

export function StatCard({ title, value, subtitle, trend, delay = 0, loading }: StatCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay, ease: [0.32, 0.72, 0, 1] }}
      className="doppel-outer-dark"
      role="region"
      aria-label={`${title}: ${value}${subtitle ? ` — ${subtitle}` : ''}`}
    >
      <div className="doppel-inner-dark p-6">
        <p className="text-sm text-zinc-400 mb-1">{title}</p>
        {loading ? (
          <div className="h-9 w-20 rounded bg-zinc-800 animate-pulse mt-1" />
        ) : (
          <p className="text-3xl font-semibold text-white">{value}</p>
        )}
        {subtitle && (
          <p className="text-sm text-zinc-400 mt-1">{subtitle}</p>
        )}
      </div>
    </motion.div>
  );
}

export function BentoGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
      {children}
    </div>
  );
}
