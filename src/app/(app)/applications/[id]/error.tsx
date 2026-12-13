"use client";

import { PageError } from "@/components/patterns/states";

export default function ApplicationError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError title="Could not load this application" retry={retry} error={error} />;
}
