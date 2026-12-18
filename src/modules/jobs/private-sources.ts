import { SITES } from "@/modules/sources/sites";

/**
 * Sources whose jobs are never shown publicly or counted for a public page (Phase W, docs/employers/TDD.md 4.7):
 * signed-in ones (Naukri, read through a user's own account) and the mock board. No database: pure code may import it.
 */
export const PRIVATE_SOURCES: readonly string[] = [...SITES, "mock"];

/**
 * Of those, the ones listed to every signed-in user and counted on public pages (docs/search/TDD.md 4.2, owner 11 Dec):
 * Naukri. Hirist is not live (owner, 7 Dec), LinkedIn not until its first real apply (docs/linkedin/TASKS.md L4), and
 * the mock board is for tests: none is counted or listed anywhere.
 */
export const SIGNED_IN_LISTED: readonly string[] = SITES.filter((site) => site !== "hirist" && site !== "linkedin");
