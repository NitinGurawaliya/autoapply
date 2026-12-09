"use client";

import { PageError } from "@/components/patterns/states";

export default function PageErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageError title="Could not load governance" reset={reset} error={error} />;
}
