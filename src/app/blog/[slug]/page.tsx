import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Wings } from "@/components/brand/logo";
import { JsonLd } from "@/components/patterns/json-ld";
import { Cover, ResumeStart, SiteFooter, SiteHeader, StickyStart, Wrap } from "@/components/site/chrome";
import { Markdown } from "@/components/site/markdown";
import { allPosts, dateLabel, postBySlug } from "@/lib/content";
import { absoluteUrl } from "@/lib/job-slug";

// /blog/<slug> (design/landing.html "A post", L1): one Markdown file from content/blog. Built once for every post; a
// slug with no file is a 404, never a page made at request time.

export const dynamicParams = false;

export function generateStaticParams() {
  return allPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const post = postBySlug((await params).slug);
  if (!post) return {};
  const url = absoluteUrl(`/blog/${post.slug}`);
  return {
    title: `${post.title} | Wingman`,
    description: post.description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { title: post.title, description: post.description, url, type: "article", publishedTime: post.date.toISOString(), siteName: "Wingman" },
  };
}

export default async function PostPage({ params }: PageProps<"/blog/[slug]">) {
  const post = postBySlug((await params).slug);
  if (!post) notFound();
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BlogPosting",
          headline: post.title,
          description: post.description,
          datePublished: post.date.toISOString(),
          author: { "@type": "Organization", name: "Wingman" },
          publisher: { "@type": "Organization", name: "Wingman" },
          mainEntityOfPage: absoluteUrl(`/blog/${post.slug}`),
        }}
      />
      <SiteHeader />
      <main className="bg-background text-foreground">
        <Wrap>
          <article className="mx-auto max-w-180 pt-8 pb-16 lg:pt-14 lg:pb-22">
            <nav aria-label="Breadcrumb" className="type-meta text-muted-foreground">
              <Link href="/blog" className="underline decoration-1 underline-offset-4">
                Blog
              </Link>
              <span> › {post.topic}</span>
            </nav>
            <h1 className="m-0 mt-4 mb-5 type-banner">{post.title}</h1>
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="flex size-10 flex-none items-center justify-center rounded-control bg-inverse text-inverse-foreground">
                <Wings size={22} />
              </span>
              <span className="flex flex-col">
                <span className="type-body font-medium">The Wingman team</span>
                <span className="type-meta text-muted-foreground">
                  {dateLabel(post.date)}, {post.minutes} min read
                </span>
              </span>
            </div>
            <Cover words={post.cover} ink className="my-8 h-44 rounded-card lg:h-64" />
            {post.description ? (
              <div className="mb-8 rounded-card border border-line bg-surface px-6 py-5">
                <span className="mb-1 block type-body font-semibold">In short</span>
                <p className="m-0 type-body">{post.description}</p>
              </div>
            ) : null}
            <Markdown source={post.body} />
            <div className="mt-12 flex flex-col gap-5 rounded-card bg-inverse p-6 text-inverse-foreground lg:flex-row lg:items-center lg:justify-between lg:p-8">
              <span className="flex flex-col">
                <span className="type-heading">Let Wingman fill in the form</span>
                <span className="type-meta text-inverse-foreground/65">Swipe right on a job and the application is filled in and sent.</span>
              </span>
              <ResumeStart className="flex-none" />
            </div>
          </article>
        </Wrap>
        <SiteFooter />
      </main>
      <StickyStart />
    </>
  );
}
