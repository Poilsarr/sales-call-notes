import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DashboardPage from './page';

vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({
    user: { id: 'user_123' },
  }),
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: 'user_123',
  }),
  UserButton: () => <div data-testid="user-button-mock" />,
  SignInButton: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SignOutButton: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SignUpButton: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  ClerkProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/',
}));

vi.mock('@/components/nav', () => ({
  default: () => <nav data-testid="nav-mock" />,
}));

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders an error state instead of crashing when analytics fails', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'Analytics failed' }),
    } as Response);

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('Analytics failed')).toBeInTheDocument();
    });
  });

  it('renders "Analytics & Intelligence" header title when data loads', async () => {
    vi.mocked(fetch).mockImplementation(async (url: any) => {
      const u = String(url);
      if (u.includes('/api/user')) {
        return { ok: true, json: async () => ({ hasOnboarded: true }) } as Response;
      }
      if (u.includes('/api/analytics')) {
        return {
          ok: true,
          json: async () => ({
            totalCalls: 5,
            avgHealthScore: 80,
            avgCloseProbability: 70,
            callsByDay: {},
            scoresByDay: {},
            sentimentCounts: { positive: 4, neutral: 1, negative: 0 },
            signals: { budgetSignals: 2, timelineSignals: 3, dmSignals: 1 },
            conversationSignals: { totalInterruptions: 1, totalQuestionsAsked: 10 },
            speakerLeaderboard: [],
            recentCalls: [],
          }),
        } as Response;
      }
      if (u.includes('/api/billing')) {
        return { ok: true, json: async () => ({ plan: 'pro', usage: 5, limit: 100 }) } as Response;
      }
      return { ok: false, json: async () => ({}) } as Response;
    });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Analytics & Intelligence' })).toBeInTheDocument();
      expect(screen.getByText('Understand your calls, pipeline, and team performance.')).toBeInTheDocument();
    });
  });
});
