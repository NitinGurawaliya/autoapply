"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Skeleton } from "@/components/ui/eyebrow";
import { Icon } from "@/components/ui/icons";
import { experienceChip, STAGE_LABEL, whereLabel } from "@/lib/job-facts";
import type { FeedJob } from "@/modules/jobs";
import { Block, JobFacts, ScoreBreakdown, Section, SkillsPanel, WhyMatch } from "../jobs/[id]/match-sections";
import { jobAbout, type JobAbout } from "./job-about";

/**
 * The job on top of the deck, in full, beside its card (design/desktop.html; 1024 px and wider only). The same
 * sections as the job page (/jobs/[id]), from the feed item the card already holds; the posting's text is fetched
 * when the card comes to the top. Skip and Apply stay with the card.
 */
export function JobPane({ job, href }: { job: FeedJob; href?: string }) {
  // undefined: loading; null: could not be loaded.
  const [about, setAbout] = useState<JobAbout | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    jobAbout(job.id)
      .then((value) => {
        if (live) setAbout(value);
      })
      .catch(() => {
        if (live) setAbout(null);
      });
    return () => {
      live = false;
    };
  }, [job.id]);

  const experience = experienceChip(job);
  const stage = job.stage ? (STAGE_LABEL[job.stage] ?? null) : null;

  return (
    <article aria-label={`${job.title} at ${job.company}, in full`} className="flex min-w-0 flex-col pt-6">
      <p className="m-0 max-w-140 type-section text-pretty">{/[.!?]$/.test(job.reason) ? job.reason : `${job.reason}.`}</p>
      <JobFacts
        className={stage ? "grid-cols-4" : "grid-cols-3"}
        items={[
          { label: "Location", value: whereLabel(job) },
          { label: "Experience", value: experience.label, gap: experience.over },
          { label: "Pay", value: job.salary ?? "Not published", quiet: !job.salary },
          ...(stage ? [{ label: "Company", value: stage }] : []),
        ]}
      />
      {job.hint ? <p className="m-0 mt-4 type-meta text-muted-foreground">{job.hint}</p> : null}

      <div className="mt-8 flex flex-col gap-8">
        <WhyMatch job={job} />
        <SkillsPanel skills={job.skills} />
      </div>

      <Section id="about-the-job" title="About the role" className="mt-8 flex flex-col gap-4">
        {about === undefined ? (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading the description">
            <Skeleton className="h-4 w-full rounded-tag" />
            <Skeleton className="h-4 w-11/12 rounded-tag" />
            <Skeleton className="h-4 w-4/5 rounded-tag" />
            <Skeleton className="h-4 w-2/3 rounded-tag" />
          </div>
        ) : about === null ? (
          <p className="m-0 type-body text-muted-foreground">
            The description didn&apos;t load.{" "}
            {href ? (
              <Link href={href} className="font-medium text-foreground underline decoration-1 underline-offset-4">
                Open the job&apos;s page
              </Link>
            ) : null}
          </p>
        ) : about.blocks.length === 0 ? (
          <p className="m-0 type-body leading-relaxed text-muted-foreground">The company did not post a description. The full posting is on {about.board ?? "their site"}.</p>
        ) : (
          <div className="flex max-w-160 flex-col gap-4 type-body leading-relaxed">
            {about.blocks.map((block, index) => (
              <Block key={index} block={block} />
            ))}
          </div>
        )}
        {about ? (
          <a
            href={about.applyUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 self-start type-meta font-medium text-muted-foreground underline decoration-1 underline-offset-4"
          >
            Original posting{about.board ? ` on ${about.board}` : ""}
            <Icon name="external" size={14} />
          </a>
        ) : null}
      </Section>

      <div className="mt-8">
        <ScoreBreakdown score={job.score} breakdown={job.breakdown} />
      </div>
    </article>
  );
}
