# The public site

<a id="l1"></a>
## L1 — The landing page, the blog, Privacy and Terms

- **Do:** `app/page.tsx` (the landing page for a signed-out visitor, in place of the redirect), `app/blog/page.tsx`, `app/blog/[slug]/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`; `components/site/` (chrome, site-header, hero-deck, landing, markdown, legal-page); `modules/landing` (the counts, the deck's jobs); `lib/site.ts` (the WhatsApp number and link), `lib/content.ts` (reads `content/blog/*.md` and `content/legal/*.md`); `proxy.ts`, `robots.ts`, `sitemap.ts`, `next.config.ts` (the content files in the build); `globals.css` (`type-banner`, `type-headline`).
- **Design:** `design/landing.html` (the fourth drawing, "two ways to start", 7 Dec; the owner said build it the same day); DESIGN.md "The public site"; ARCHITECTURE 6.27.
- **Done when:** signed out, `/` shows the landing page at 1440 px and 390 px, light and dark, with no sideways scroll and no console error; the deck's Skip and Apply work without an account; `/blog`, a post, `/privacy` and `/terms` open signed out; signed out `/feed` still goes to `/sign-in`; `npm run typecheck` passes, eslint is clean on the changed files and ui-lint gains no failure.
- Done 7 Dec: looked at in the browser at 1440 px and 390 px, light and dark; the deck's Skip and Apply pressed; `/feed` signed out answers 307 to `/sign-in`; sitemap 0 lists the five site pages and the post. Numbers on the page that day: 906 sent, 10,854 questions, 3 min, 33,434 open jobs. Not done: the scan code (`public/whatsapp-qr.svg` is not drawn yet, so the page leaves it out), a resume picked on the page before sign-in (the box opens `/sign-in`), the owner's read of Privacy and Terms.
- Cut back 11 Dec (owner: a lot of info in places, keep what converts): the "Recently sent" strip and "One application, two ways" removed (its 7-hours line kept as the band after How it works), board chips made one line, the WhatsApp steps left to the chat drawing, features 6 to 3, trust points 5 to 3, companies 12 to 8, questions 8 to 6.

<a id="l2"></a>
## L2 — The landing page with the product moving: board logos, the demo, phones that play

- **Do:** `components/site/media.tsx` (`LoopVideo`, `PhoneLoop`, `DemoVideo`), `components/site/landing.tsx` (`Boards` as logo tiles, `Demo`, phones in How it works and WhatsApp, pictures in the feature cards), `app/page.tsx`; the clips and pictures in `public/landing/` (made in the brag session from placeholder data; sources in `brag-output/landing/`); the board icons in `public/boards/` and `ui/marks.tsx`.
- **Design:** `design/landing-media.html` (sixth drawing, approved by the owner 11 Dec); DESIGN.md "The public site".
- **Done when:** signed out, `/` shows the nine boards with their own icons, the demo plays muted when it scrolls into view and stops when it leaves, the three phone loops play only while on screen, at 1440 px and 390 px with no sideways scroll; eslint is clean on the changed files and ui-lint gains no failure.
- Done 11 Dec: looked at in the browser at 1440 px and 390 px (light); the demo played at 6.7 s in view and paused out of view, the loops played only when visible. Media: demo 1.6 MB, loops 0.5 to 0.75 MB each, pictures 32 to 61 KB (WebP). Icons for Workday, Naukri, Workable, Zoho Recruit and Hirist taken from each board's own site. Same day (owner): the demo re-cut light with its music (a voice tried and dropped, owner: sounded AI-made; 2.16 MB, -16 LUFS); it plays muted, "Sound on" restarts it with sound.

<a id="l3"></a>
## L3 — The receipt: a sent application's own details, in place of the screenshot

- **Do:** `src/components/patterns/detail.tsx` (a `Receipt`: from the user to the company, the role, the board's form, fields filled, fields the user typed, sent time, and a reference: the board's own confirmation number when its page shows one, else our application id, short), `src/app/(app)/applications/[id]/page.tsx` (the receipt at the top of a sent application, above the answers; the filled-form and confirmation screenshots move behind one "See the form as sent" link, kept as proof, not removed). Shown only when `status = submitted`; in progress, needs input and stopped keep what they show today.
- **Design:** the boarding-pass card on the Sent screen and in Applications of the journey prototype (artifact "Wingman: the whole journey", 12 Dec; the owner chose it: "a receipt for a job, it has its unique details"). A static mockup in `design/` approved by the owner first (ui-craft); DESIGN.md "Shape and depth" if it adds the perforated edge.
- **Done when:** a submitted application shows the receipt with its real counts and time, an in-progress one shows none, the screenshots still open from the link; checked at 390 px and 1440 px, light and dark; `npm run typecheck && npm run lint` pass and ui-lint gains no failure.
- Done 12 Dec as D8 (`tasks/12-journey.md#d8`), which replaced it.
