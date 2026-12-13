"use client";

import { PageError } from "@/components/patterns/states";

export default function JobError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError title="Could not load this job" retry={retry} error={error} />;
}
