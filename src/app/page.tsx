import { auth } from "@clerk/nextjs/server";
import { ClerkProvider } from "@clerk/nextjs";
import { Dashboard } from "@/components/dashboard/dashboard";
import { Landing } from "@/components/dashboard/landing";
import { configuration } from "@/lib/server/access";

export default async function Page() {
  const { clerk, local, database } = configuration();
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!clerk || !publishableKey)
    return local && (database === "sqlite" || database === "postgresql") ? (
      <Dashboard clerkEnabled={false} />
    ) : (
      <Landing signInAvailable={false} />
    );

  const { userId } = await auth();
  return (
    <ClerkProvider publishableKey={publishableKey}>
      {userId ? <Dashboard clerkEnabled /> : <Landing />}
    </ClerkProvider>
  );
}
