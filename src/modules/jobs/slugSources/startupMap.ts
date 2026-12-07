/**
 * Bangalore Startup Map (owner, 8 Dec: a friend's product, read with its owner's permission; lists.ts
 * "bangalorestartupmap"). Every company page in the site's sitemap may link its open roles straight to the company's job
 * board (`https://labra.keka.com/careers/145090`); those links are the board identifiers discovery checks. Nothing else
 * on the page (people, addresses, descriptions) is taken. Measured 8 Dec: 1,095 company pages, 119 with a board link.
 */

const SITE = "https://www.bangalorestartupmap.com";
const AGENT = "Mozilla/5.0 (compatible; WingmanBot/1.0; +https://fuckjobboards.mom)";
/** Pages read at once, and the pause after each: about 1,100 pages in 4-5 minutes. */
const LANES = 3;
const PAUSE_MS = 300;

async function text(url: string) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(20_000) });
      if (response.status === 404) return null;
      if (response.ok) return await response.text();
    } catch {
      // A dropped connection: tried again below.
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

/** Every outside link on every company page, one per line (seedsFromText keeps the job-board ones). */
export async function startupMapBoardLinks(log: (line: string) => void = () => {}) {
  const sitemap = await text(`${SITE}/sitemap.xml`);
  if (!sitemap) throw new Error("bangalorestartupmap: the sitemap did not load");
  const pages = [...sitemap.matchAll(/<loc>([^<]*\/company\/[^<]+)<\/loc>/g)].map((match) => match[1]);
  log(`bangalorestartupmap: ${pages.length} company pages`);
  const links = new Set<string>();
  let next = 0;
  let read = 0;
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      while (next < pages.length) {
        const page = pages[next++];
        const html = await text(page);
        if (html) {
          read += 1;
          for (const match of html.matchAll(/href="(https?:\/\/[^"]+)"/g)) {
            const link = match[1].replace(/&amp;/g, "&");
            if (!link.startsWith(SITE)) links.add(link);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    }),
  );
  log(`bangalorestartupmap: ${read} of ${pages.length} pages read, ${links.size} outside links`);
  return [...links].join("\n");
}
