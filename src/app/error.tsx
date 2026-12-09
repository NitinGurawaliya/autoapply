"use client";

import { Screen } from "@/components/patterns/layout";
import { PageError } from "@/components/patterns/states";

// A crash outside any page's own error screen: the signed-in shell around every page (tab bar, notifier, the live
// status of applications) and pages with none. Without this, Next showed its bare "This page couldn't load".
// "Try again" reloads the whole page, since the shell itself failed.
export default function AppError({ error }: { error: Error & { digest?: string } }) {
  return (
    <Screen className="justify-center">
      <PageError title="Could not load this page" boundary="app" error={error} reset={() => window.location.reload()} />
    </Screen>
  );
}
