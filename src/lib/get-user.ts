import { createClerkClient } from '@clerk/backend';
import prisma from './prisma';
import * as Sentry from '@sentry/nextjs';

if (!process.env.CLERK_SECRET_KEY) {
  console.warn(
    '[getUserByClerkId] CLERK_SECRET_KEY is empty — Clerk client created with placeholder, getUser calls will fail'
  );
}

const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY || '' });

export async function getUserByClerkId(clerkId: string) {
  let email: string | undefined;
  try {
    const clerkUser = await clerk.users.getUser(clerkId);
    const primaryEmail = clerkUser.emailAddresses?.find(
      (e: { id: string }) => e.id === clerkUser.primaryEmailAddressId
    );
    if (primaryEmail?.emailAddress) {
      email = primaryEmail.emailAddress;
    }
  } catch {
    console.warn(`[getUserByClerkId] Clerk API unavailable for ${clerkId}`);
  }

  try {
    return await prisma.user.upsert({
      where: { clerkId },
      update: email ? { email } : {},
      create: {
        clerkId,
        email: email || `${clerkId}@placeholder.dev`,
        name: `User ${clerkId.slice(0, 8)}`,
      },
    });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
      // A concurrent request may have created the user. Ownership follows the Clerk ID.
      const existing = await prisma.user.findUnique({ where: { clerkId } });
      if (existing) return existing;

      Sentry.captureException(error, {
        tags: { source: 'get-user', reason: 'P2002' },
        extra: { clerkId },
      });
    }
    throw error;
  }
}
