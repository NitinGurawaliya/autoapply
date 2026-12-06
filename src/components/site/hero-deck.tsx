"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/chip";
import { CompanyMark } from "@/components/ui/marks";

// The phone in the landing page's hero (design/landing.html, L1): a few real open jobs a visitor can go through. Skip
// shows the next one; Apply says what would happen and asks for the resume, because nothing is sent without one.

export type DeckCard = { id: string; title: string; company: string; logoUrl: string | null; location: string; experience: string; posted: string };

export function HeroDeck({ jobs }: { jobs: DeckCard[] }) {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<DeckCard | null>(null);
  const job = jobs[at];
  const done = !job;

  return (
    <div className="relative mx-auto flex h-145 w-full max-w-77 flex-col gap-3.5 rounded-4xl bg-background px-4 py-5 shadow-lift ring-8 ring-foreground">
      <div className="flex items-center justify-between">
        <Logo height={18} />
        <Tag>{done ? "All seen" : `Job ${at + 1} of ${jobs.length}`}</Tag>
      </div>

      <div className="relative flex-1">
        {done ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <span className="type-section">That was {jobs.length} of today&apos;s jobs</span>
            <span className="type-meta text-muted-foreground">Add your resume to see the ones that fit you.</span>
            <Button variant="underline" size="text" onClick={() => (setAt(0), setPicked(null))}>
              See them again
            </Button>
          </div>
        ) : (
          <>
            <div aria-hidden="true" className="absolute inset-x-2.5 top-3.5 h-64 rounded-card border border-line bg-surface opacity-60" />
            <article key={job.id} className="relative rotate-2 rounded-card bg-surface p-4.5 shadow-lift">
              <div className="flex items-center gap-3">
                <CompanyMark name={job.company} logoUrl={job.logoUrl} size={40} />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate type-body font-medium" title={job.company}>
                    {job.company}
                  </span>
                  <span className="type-meta text-muted-foreground">{job.posted}</span>
                </div>
              </div>
              <h3 className="m-0 mt-3.5 line-clamp-3 type-heading" title={job.title}>
                {job.title}
              </h3>
              <p className="m-0 mt-2 type-meta text-muted-foreground">Add your resume to see how well it fits you, and why.</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <Tag>{job.location}</Tag>
                <Tag>{job.experience}</Tag>
              </div>
            </article>
          </>
        )}

        {picked ? (
          <div role="status" className="absolute inset-x-0 bottom-0 flex flex-col gap-2 rounded-card bg-surface p-3.5 shadow-lift lg:-right-10 lg:left-6">
            <div className="flex items-center gap-3">
              <CompanyMark name={picked.company} logoUrl={picked.logoUrl} size={36} />
              <div className="flex min-w-0 flex-col">
                <span className="truncate type-body font-medium">Ready to send to {picked.company}</span>
                <span className="type-meta text-muted-foreground">Add your resume and it goes.</span>
              </div>
            </div>
            <Link href="/sign-in" className="type-body font-semibold underline decoration-1 underline-offset-4">
              Add your resume
            </Link>
          </div>
        ) : null}
      </div>

      <div className={cn("grid grid-cols-2 gap-2.5", done && "invisible")}>
        <Button variant="plain" size="lg" onClick={() => (setPicked(null), setAt(at + 1))}>
          Skip
        </Button>
        <Button variant="primary" size="lg" onClick={() => job && setPicked(job)}>
          Apply
        </Button>
      </div>
    </div>
  );
}
