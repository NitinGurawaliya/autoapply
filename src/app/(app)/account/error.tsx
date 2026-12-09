"use client";

import { PageError } from "@/components/patterns/states";

export default function PageErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageError title="Could not load your account" reset={reset} error={error} />;
}
