"use client";

import { Screen } from "@/components/patterns/layout";
import { PageError } from "@/components/patterns/states";

export default function OnboardingError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <Screen>
      <PageError title="Could not open the upload page" retry={retry} error={error} />
    </Screen>
  );
}
