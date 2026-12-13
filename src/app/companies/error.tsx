"use client";

import { Screen } from "@/components/patterns/layout";
import { PageError } from "@/components/patterns/states";

export default function CompaniesError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <Screen>
      <PageError title="Could not load this page" retry={retry} error={error} />
    </Screen>
  );
}
