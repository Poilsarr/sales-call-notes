import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StatCard, BentoGrid } from './bento-stats';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...rest }: any) => <div {...rest}>{children}</div>,
  },
}));

describe('StatCard', () => {
  it('renders title, value, and subtitle with high-contrast text and region role', () => {
    render(
      <StatCard
        title="Total Calls"
        value={42}
        subtitle="Last 30 days"
      />
    );

    const region = screen.getByRole('region', { name: 'Total Calls: 42 — Last 30 days' });
    expect(region).toBeInTheDocument();
    expect(region).toHaveAttribute('aria-label', 'Total Calls: 42 — Last 30 days');

    const subtitle = screen.getByText('Last 30 days');
    expect(subtitle).toHaveClass('text-zinc-400');
  });

  it('renders correctly without subtitle', () => {
    render(
      <StatCard
        title="Total Calls"
        value={10}
      />
    );

    const region = screen.getByRole('region', { name: 'Total Calls: 10' });
    expect(region).toBeInTheDocument();
  });
});
