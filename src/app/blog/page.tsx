import type { Metadata } from "next";
import Link from "next/link";
import { Cover, SiteFooter, SiteHeader, StickyStart, Wrap } from "@/components/site/chrome";
import { PostCard } from "@/components/site/landing";
import { allPosts, dateLabel } from "@/lib/content";
import { absoluteUrl } from "@/lib/job-slug";

// /blog (design/landing.html "Blog", L1): the newest post large, the rest as cards. Posts are the Markdown files in
// content/blog (lib/content.ts); the page is built once, with the site.

export const metadata: Metadata = {
  title: "Blog | Wingman",
  description: "What we learn from filling in job applications all day: forms, resumes, pay questions and job boards.",
  alternates: { canonical: absoluteUrl("/blog") },
  robots: { index: true, follow: true },
};

export default function BlogPage() {
  const [lead, ...rest] = allPosts();
  return (
    <>
      <SiteHeader />
      <main className="bg-background text-foreground">
        <Wrap className="min-h-[60dvh]">
          <div className="pt-10 pb-8 lg:pt-16 lg:pb-10">
            <h1 className="m-0 type-banner">Blog</h1>
            <p className="m-0 mt-3 type-section font-normal text-muted-foreground">What we learn from filling in job applications all day.</p>
          </div>
          {lead ? (
            <Link href={`/blog/${lead.slug}`} className="grid overflow-hidden rounded-card border border-line bg-surface lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
              <Cover words={lead.cover} ink className="h-44 lg:h-auto lg:min-h-80" />
              <span className="flex flex-col justify-center p-5 lg:p-10">
                <span className="type-meta text-muted-foreground">
                  {lead.topic}, {dateLabel(lead.date)}, {lead.minutes} min read
                </span>
                <span className="mt-2.5 mb-3 type-headline">{lead.title}</span>
                <span className="type-body text-muted-foreground">{lead.description}</span>
              </span>
            </Link>
          ) : (
            <p className="m-0 rounded-card border border-dashed border-line-strong p-8 type-body text-muted-foreground">Nothing here yet. The first post is on its way.</p>
          )}
          {rest.length > 0 ? (
            <div className="mt-5 grid gap-4 lg:grid-cols-3 lg:gap-5">
              {rest.map((post) => (
                <PostCard key={post.slug} post={post} />
              ))}
            </div>
          ) : null}
        </Wrap>
        <SiteFooter />
      </main>
      <StickyStart />
    </>
  );
}
