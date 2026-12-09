import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AppShell } from './app-shell';

vi.mock('@clerk/nextjs', () => ({
  useClerk: () => ({ signOut: vi.fn() }),
  useUser: () => ({ user: null }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, onClick, ...rest }: any) => (
    <a href={href} onClick={onClick} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app',
}));

describe('AppShell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders children inside main tag', () => {
    render(
      <AppShell>
        <div data-testid="test-content">Dashboard Content</div>
      </AppShell>
    );

    expect(screen.getByTestId('test-content')).toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main');
    expect(main).toContainElement(screen.getByTestId('test-content'));
  });

  it('renders mobile top header with Gauge logo and hamburger menu button', () => {
    render(
      <AppShell>
        <div>Content</div>
      </AppShell>
    );

    const hamburger = screen.getByRole('button', { name: /open navigation menu/i });
    expect(hamburger).toBeInTheDocument();
  });

  it('opens sidebar drawer when hamburger button is clicked', () => {
    const { container } = render(
      <AppShell>
        <div>Content</div>
      </AppShell>
    );

    // Sidebar initially closed on mobile (backdrop absent)
    expect(container.querySelector('[role="presentation"]')).toBeNull();

    // Click hamburger button
    const hamburger = screen.getByRole('button', { name: /open navigation menu/i });
    fireEvent.click(hamburger);

    // Drawer opens: backdrop appears
    const backdrop = container.querySelector('[role="presentation"]');
    expect(backdrop).toBeInTheDocument();

    // Aside is translated in
    const aside = screen.getByRole('complementary', { name: /application navigation/i });
    expect(aside.className).toContain('translate-x-0');
  });
});
