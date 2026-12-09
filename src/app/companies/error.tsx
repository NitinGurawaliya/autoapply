"use client";

import { Screen } from "@/components/patterns/layout";
import { PageError } from "@/components/patterns/states";

export default function CompaniesError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Screen>
      <PageError title="Could not load this page" reset={reset} error={error} />
    </Screen>
  );
}
