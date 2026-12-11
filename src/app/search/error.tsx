"use client";

import { Screen } from "@/components/patterns/layout";
import { PageError } from "@/components/patterns/states";

// design/search.html 5: one way out, Try again.
export default function SearchError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Screen>
      <PageError title="That didn't load" reset={reset} error={error} />
    </Screen>
  );
}
