"use client";

import { PageError } from "@/components/patterns/states";

export default function ApplicationsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageError title="Could not load your applications" reset={reset} error={error} />;
}
