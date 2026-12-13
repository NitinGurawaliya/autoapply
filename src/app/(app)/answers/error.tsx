"use client";

import { PageError } from "@/components/patterns/states";

export default function PageErrorBoundary({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError title="Could not load your saved answers" retry={retry} error={error} />;
}
