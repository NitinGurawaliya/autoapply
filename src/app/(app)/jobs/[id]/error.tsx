"use client";

import { PageError } from "@/components/patterns/states";

export default function JobError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageError title="Could not load this job" reset={reset} error={error} />;
}
