"use client";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/patterns/content";
import { DeckEmptyArt } from "@/components/patterns/drawings";
import { useClientError } from "@/lib/client-error";

export default function FeedError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useClientError(error, "page");
  return (
    <EmptyState
      art={<DeckEmptyArt />}
      title="Could not load the feed"
      text="Something went wrong on our side. Your swipes so far are saved."
      actions={
        <Button variant="primary" size="xl" className="w-full" onClick={() => retry()}>
          Try again
        </Button>
      }
    />
  );
}
