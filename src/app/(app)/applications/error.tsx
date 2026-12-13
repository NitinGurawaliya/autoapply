"use client";

import { PageError } from "@/components/patterns/states";

export default function ApplicationsError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError title="Could not load your applications" retry={retry} error={error} />;
}
