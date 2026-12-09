import { NextResponse } from "next/server";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { isAdminEmail } from "@/lib/admin-allowlist";

/**
 * Tells the app sidebar whether the signed-in user is on the admin
 * allowlist so it can show/hide the Admin entry point. Returns a boolean
 * verdict only — never the allowlist itself.
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ admin: false });

  const client = await clerkClient();
  const clerkUser = await client.users.getUser(userId).catch(() => null);
  const email =
    clerkUser?.emailAddresses?.find((entry) => entry.id === clerkUser.primaryEmailAddressId)?.emailAddress ??
    clerkUser?.emailAddresses?.[0]?.emailAddress;

  return NextResponse.json({ admin: isAdminEmail(email) });
}
