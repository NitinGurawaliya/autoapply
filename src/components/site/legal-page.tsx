import { SiteFooter, SiteHeader, Wrap } from "@/components/site/chrome";
import { Markdown } from "@/components/site/markdown";
import { legalPage } from "@/lib/content";

/** /privacy and /terms: one Markdown file from content/legal, in the site's frame. */
export function LegalPage({ name }: { name: "privacy" | "terms" }) {
  const page = legalPage(name);
  return (
    <>
      <SiteHeader />
      <main className="bg-background text-foreground">
        <Wrap>
          <article className="mx-auto max-w-180 pt-8 pb-16 lg:pt-14 lg:pb-22">
            <h1 className="m-0 type-banner">{page.title}</h1>
            {page.updated ? <p className="m-0 mt-3 mb-8 type-meta text-muted-foreground">Last updated {page.updated}</p> : null}
            <Markdown source={page.body} size="page" />
          </article>
        </Wrap>
        <SiteFooter />
      </main>
    </>
  );
}
