import { auth, currentUser } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';
import { syncUserFromClerk } from '@/lib/sync-user';
import { AppShell } from '@/components/app-shell';
import { AppBanners } from '@/components/app-banners';
import OnboardingChecklist from '@/components/onboarding-checklist';
import { Toaster } from 'sonner';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { userId } = await auth();
  if (!userId) redirect('/sign-in');

  const clerkUser = await currentUser();
  const synced = await syncUserFromClerk(userId, {
    entryPath: '/app',
    source: 'app_layout',
    clerkUserSnapshot: clerkUser
      ? {
          emailAddresses: clerkUser.emailAddresses,
          primaryEmailAddressId: clerkUser.primaryEmailAddressId,
          firstName: clerkUser.firstName,
          lastName: clerkUser.lastName,
          username: clerkUser.username,
          imageUrl: clerkUser.imageUrl,
          externalAccounts: clerkUser.externalAccounts,
        }
      : undefined,
  }).catch(() => null);
  if (synced?.user.hasOnboarded === false) redirect('/onboarding');

  const primaryEmail =
    clerkUser?.emailAddresses?.find(
      (entry) => entry.id === clerkUser.primaryEmailAddressId,
    )?.emailAddress ??
    clerkUser?.emailAddresses?.[0]?.emailAddress ??
    '';

  const userData = clerkUser
    ? {
        firstName: clerkUser.firstName,
        lastName: clerkUser.lastName,
        imageUrl: clerkUser.imageUrl,
        email: primaryEmail,
        id: clerkUser.id,
      }
    : null;

  return (
    <AppShell user={userData}>
      <AppBanners />
      <div className="p-8">
        <OnboardingChecklist />
        {children}
      </div>
      <Toaster
        position="top-right"
        theme="dark"
        toastOptions={{
          style: {
            background: '#141416',
            color: '#ffffff',
            border: '1px solid #1c1c20',
          },
        }}
      />
    </AppShell>
  );
}
