/**
 * Shared admin allowlist check. Used by /api/admin/users (data access) and
 * /api/admin/session (sidebar gating). The allowlist lives in the
 * ADMIN_EMAILS env var: comma-separated emails. Never expose the list —
 * consumers receive only the boolean verdict for the current user.
 */
export function isAdminEmail(email?: string | null): boolean {
  const allowlist = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return Boolean(email && allowlist.includes(email.toLowerCase()));
}
