/**
 * Indian startups that hire junior engineers (owner, 14 Dec; lists.ts "indiastartups"). A fixed list kept beside this
 * file (indiaStartups.json), gathered 14 Dec: the YC company directory's active companies in India, and a hand-made list
 * of Indian AI, SaaS, fintech, devtools and consumer-tech startups from public press lists. Taken: each company's name,
 * its website's domain, and the job-board links its own website publishes (`boards`); never job texts. Every board is
 * checked on its own API before anything is added.
 */
import data from "./indiaStartups.json";

export type IndiaStartup = { name: string; site?: string; boards?: string[] };

export const INDIA_STARTUPS: IndiaStartup[] = data as IndiaStartup[];

const SUFFIXES = /\b(private|pvt|limited|ltd|llp|inc|india|technologies|technology|tech|software|solutions|services|labs|global|group|the|corporation|corp)\b/g;

/**
 * A company's likely board identifiers, one per line for seedsFromText: its whole name, its name without "Pvt Ltd"-like
 * words, the name hyphenated (Lever and Ashby write "sarvam-ai"), its website's first label, and the board links its
 * website publishes (exact).
 */
export function indiaStartupGuesses(company: IndiaStartup) {
  const plain = company.name.toLowerCase().replace(/&/g, "and").replace(/\(.*?\)/g, " ");
  const stem = company.site?.toLowerCase().split(".")[0] ?? "";
  const guesses = [
    plain.replace(/[^a-z0-9]/g, ""),
    plain.replace(SUFFIXES, "").replace(/[^a-z0-9]/g, ""),
    plain.trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    stem.replace(/[^a-z0-9]/g, ""),
  ];
  return [...new Set(guesses)].filter((guess) => guess.length >= 3);
}
