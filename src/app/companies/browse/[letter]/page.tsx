import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { Screen } from "@/components/patterns/layout";
import { PublicNav } from "@/components/site/public-nav";
import { getCurrentUser } from "@/lib/auth";
import { absoluteUrl } from "@/lib/job-slug";
import { directoryLetter, directoryLetters, LETTERS } from "@/modules/jobs/employer-pages";
import { DirectoryRows, JsonLd, letterLabel, LetterStrip, Pager } from "../../parts";

type Props = { params: Promise<{ letter: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const valid = (letter: string) => letter === "0" || LETTERS.includes(letter);
const pageOf = (query: Record<string, string | string[] | undefined>) => Number(Array.isArray(query.page) ? query.page[0] : query.page) || 1;

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ letter }, query] = await Promise.all([params, searchParams]);
  if (!valid(letter)) return { title: "Wingman", robots: { index: false, follow: false } };
  const label = letterLabel(letter);
  const page = pageOf(query);
  const base = `/companies/browse/${letter}`;
  return {
    title: `Companies starting with ${label}${page > 1 ? `, page ${page}` : ""} | Wingman`,
    description: `Companies starting with ${label} hiring in India now, with their open jobs. Upload your resume once and your agent applies for you.`,
    alternates: { canonical: absoluteUrl(page > 1 ? `${base}?page=${page}` : base) },
    robots: { index: true, follow: true },
  };
}

/** /companies/browse/<letter> (design/companies-v2.html 7, C4): every hiring company under the letter, 300 to a page. */
export default async function LetterPage({ params, searchParams }: Props) {
  const [{ letter }, query] = await Promise.all([params, searchParams]);
  if (!valid(letter)) notFound();
  const [{ rows, total, pages, page }, letters, user] = await Promise.all([directoryLetter(letter, pageOf(query)), directoryLetters(), getCurrentUser()]);
  const label = letterLabel(letter);
  const base = `/companies/browse/${letter}`;
  return (
    <Screen className="px-5 pb-10 lg:max-w-270 lg:pb-16">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Companies", item: absoluteUrl("/companies") },
            { "@type": "ListItem", position: 2, name: `Companies starting with ${label}`, item: absoluteUrl(base) },
          ],
        }}
      />
      <PublicNav section="companies" signedIn={Boolean(user)} here={`Companies starting with ${label}`} parent={{ href: "/companies", label: "Companies" }} />
      <header className="flex items-center gap-3.5">
        <span aria-hidden="true" className="flex size-16 flex-none items-center justify-center rounded-card bg-primary type-heading text-primary-foreground">
          {label}
        </span>
        <div className="flex min-w-0 flex-col">
          <h1 className="m-0 type-heading">Companies starting with {label}</h1>
          <p className="m-0 mt-0.5 type-meta text-muted-foreground">{total.toLocaleString("en-IN")} hiring now</p>
        </div>
      </header>
      <LetterStrip counts={letters} current={letter} />
      {total > 0 ? (
        <>
          <DirectoryRows rows={rows} className="mt-4" columns />
          <Pager href={(n) => (n <= 1 ? base : `${base}?page=${n}`)} page={page} pages={pages} />
        </>
      ) : (
        <div className="mt-12 flex flex-col items-center gap-2 text-center">
          <p className="m-0 type-section">No companies under {label} right now</p>
          <p className="m-0 type-body text-muted-foreground">Companies appear here while they are hiring.</p>
          <Link href="/companies" className={buttonVariants({ variant: "plain", size: "xl", className: "mt-3 px-5" })}>
            All companies
          </Link>
        </div>
      )}
    </Screen>
  );
}
