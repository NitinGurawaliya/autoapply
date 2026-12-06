# The public site

<a id="l1"></a>
## L1 — The landing page, the blog, Privacy and Terms

- **Do:** `app/page.tsx` (the landing page for a signed-out visitor, in place of the redirect), `app/blog/page.tsx`, `app/blog/[slug]/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`; `components/site/` (chrome, site-header, hero-deck, landing, markdown, legal-page); `modules/landing` (the counts, the deck's jobs, the recently sent strip); `lib/site.ts` (the WhatsApp number and link), `lib/content.ts` (reads `content/blog/*.md` and `content/legal/*.md`); `proxy.ts`, `robots.ts`, `sitemap.ts`, `next.config.ts` (the content files in the build); `globals.css` (`type-banner`, `type-headline`).
- **Design:** `design/landing.html` (the fourth drawing, "two ways to start", 7 Dec; the owner said build it the same day); DESIGN.md "The public site"; ARCHITECTURE 6.27.
- **Done when:** signed out, `/` shows the landing page at 1440 px and 390 px, light and dark, with no sideways scroll and no console error; the deck's Skip and Apply work without an account; `/blog`, a post, `/privacy` and `/terms` open signed out; signed out `/feed` still goes to `/sign-in`; `npm run typecheck` passes, eslint is clean on the changed files and ui-lint gains no failure.
- Done 7 Dec: looked at in the browser at 1440 px and 390 px, light and dark; the deck's Skip and Apply pressed; `/feed` signed out answers 307 to `/sign-in`; sitemap 0 lists the five site pages and the post. Numbers on the page that day: 906 sent, 10,854 questions, 3 min, 33,434 open jobs. Not done: the scan code (`public/whatsapp-qr.svg` is not drawn yet, so the page leaves it out), a resume picked on the page before sign-in (the box opens `/sign-in`), the owner's read of Privacy and Terms.
