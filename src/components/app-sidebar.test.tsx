import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { AppSidebar } from './app-sidebar';

const mockSignOut = vi.fn();

vi.mock('@clerk/nextjs', () => ({
  useClerk: () => ({
    signOut: mockSignOut,
  }),
  useUser: () => ({
    user: {
      firstName: 'Jane',
      lastName: 'Doe',
      imageUrl: 'https://example.com/avatar.png',
      emailAddresses: [{ emailAddress: 'jane@example.com' }],
    },
  }),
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

describe('AppSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Admin gating (opt-in probe under Vitest)', () => {
    const originalVitest = process.env.VITEST;

    beforeAll(() => {
      // The sidebar skips the admin probe under vitest by default (see
      // the effect) — clear the flag so this suite exercises it.
      delete (process.env as { VITEST?: string }).VITEST;
    });

    afterAll(() => {
      if (originalVitest === undefined) {
        delete (process.env as { VITEST?: string }).VITEST;
      } else {
        (process.env as { VITEST?: string }).VITEST = originalVitest;
      }
    });

    it('shows the Admin link only when /api/admin/session reports an admin', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ admin: false }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ admin: true }) });
      vi.stubGlobal('fetch', fetchMock);

      const { unmount } = render(<AppSidebar />);
      expect(screen.queryByRole('link', { name: /admin/i })).not.toBeInTheDocument();
      unmount();

      // Session now identifies the user as an admin — the entry point appears.
      render(<AppSidebar />);
      expect(await screen.findByRole('link', { name: /admin/i })).toBeInTheDocument();

      vi.unstubAllGlobals();
    });
  });

  it('renders standard navigation items', () => {
    render(<AppSidebar />);

    expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /calls/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /record/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /calendar/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /live assistant/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /intelligence/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /team/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /analytics/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /integrations/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /settings/i })).toBeInTheDocument();
    // Admin is gated on the ADMIN_EMAILS allowlist — hidden by default (non-admins).
    expect(screen.queryByRole('link', { name: /admin/i })).not.toBeInTheDocument();
  });

  it('renders user details when provided', () => {
    render(
      <AppSidebar
        user={{
          firstName: 'Alice',
          lastName: 'Smith',
          imageUrl: 'https://example.com/alice.png',
          email: 'alice@example.com',
          id: 'u1',
        }}
      />
    );

    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    const avatar = screen.getByAltText('Alice Smith');
    expect(avatar).toBeInTheDocument();
    expect(avatar).toHaveAttribute('src', 'https://example.com/alice.png');
  });

  it('hides drawer and backdrop when closed on mobile', () => {
    const { container } = render(<AppSidebar isOpen={false} />);

    // Backdrop should not exist in DOM
    expect(container.querySelector('[role="presentation"]')).toBeNull();

    // Aside has off-screen translation
    const aside = screen.getByRole('complementary', { name: /application navigation/i });
    expect(aside.className).toContain('-translate-x-full');
  });

  it('shows backdrop and translates in when open', () => {
    const { container } = render(<AppSidebar isOpen={true} />);

    // Backdrop should be rendered
    const backdrop = container.querySelector('[role="presentation"]');
    expect(backdrop).toBeInTheDocument();
    expect(backdrop?.className).toContain('fixed inset-0 bg-black/70');

    // Aside has translate-x-0
    const aside = screen.getByRole('complementary', { name: /application navigation/i });
    expect(aside.className).toContain('translate-x-0');
  });

  it('calls onClose when backdrop is clicked', () => {
    const onClose = vi.fn();
    const { container } = render(<AppSidebar isOpen={true} onClose={onClose} />);

    const backdrop = container.querySelector('[role="presentation"]');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when close button is clicked', () => {
    const onClose = vi.fn();
    render(<AppSidebar isOpen={true} onClose={onClose} />);

    const closeBtn = screen.getByRole('button', { name: /close sidebar/i });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when a nav link is clicked', () => {
    const onClose = vi.fn();
    render(<AppSidebar isOpen={true} onClose={onClose} />);

    const callsLink = screen.getByRole('link', { name: /calls/i });
    fireEvent.click(callsLink);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when Escape key is pressed', () => {
    const onClose = vi.fn();
    render(<AppSidebar isOpen={true} onClose={onClose} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls clerk signOut on Sign Out click', () => {
    const onClose = vi.fn();
    render(<AppSidebar isOpen={true} onClose={onClose} />);

    const signOutBtn = screen.getByRole('button', { name: /sign out/i });
    fireEvent.click(signOutBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ redirectUrl: '/' });
  });
});
