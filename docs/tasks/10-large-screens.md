# Large screens

<a id="z1"></a>
## Z1 — Discover and Applications in two columns from 1024 px up

- **Do:** `components/patterns/desktop-nav.tsx` (the top bar) and `shell-main.tsx` (the 1080 px width) in `app/(app)/layout.tsx`; the tab bar hidden from `lg`. Discover: `feed/swipe-deck.tsx` keeps the card on the left and mounts `feed/job-pane.tsx` on the right (the job page's sections from the feed item; the posting's text through `feed/job-about.ts`). Applications: `applications/layout.tsx` and `applications-shell.tsx` keep the list beside the application opened from it. Below 1024 px nothing changes.
- **Design:** `design/desktop.html` (drawn 7 Dec, approved by the owner the same day); DESIGN.md "Large screens".
- **Done when:** at 1440 px, signed in, `/feed` shows the card and its job in two columns and Skip, Apply and the arrow keys work; `/applications/<id>` shows the list and the application side by side with the open row outlined; at 390 px both look as before; `npm run typecheck` passes and eslint is clean on the changed files.
- Done 7 Dec: built and looked at in the browser at 1440 px and at phone width, light and dark; typecheck passes, eslint clean on the changed folders, ui-lint at its four older failures. Skip, Apply and the arrow keys were not pressed on the owner's account, nor a needs-you answer given. Paths as in Do, plus `lib/use-desktop.ts`, `components/needs-input-dialog.tsx` (inline mode), `feed/page.tsx` (LastSent).

<a id="z2"></a>
## Z2 — The profile pages and the company pages on large screens

- **Do:** `components/patterns/shell-main.tsx` (the pages listed on the left); `account/page.tsx`, `account/account-actions.tsx`; `answers/answers-manager.tsx`; `gaps/page.tsx`, `gaps/gaps-form.tsx`; `governance/page.tsx`; `app/companies/parts.tsx`, `(index)/page.tsx`, `browse/[letter]/page.tsx`, `[slug]/page.tsx`, `job-cards.tsx` and their loading screens. Below 1024 px nothing changes.
- **Design:** `design/desktop-pages.html`, `design/desktop-companies.html`, `design/desktop-company.html` (drawn 7 Dec, approved by the owner the same day); DESIGN.md "Large screens, the other pages".
- **Done when:** at 1440 px each of `/account`, `/answers`, `/gaps`, `/governance`, `/companies`, `/companies/browse/a` and a company's page is 1080 px wide as drawn, light and dark; at 390 px each looks as before with no sideways scroll; `npm run typecheck` passes and eslint is clean on the changed files.
- Done 7 Dec: each page looked at in the browser at 1440 px, light and dark, and at phone width (no sideways scroll); typecheck passes, eslint clean. Not pressed on the owner's account: the answers search, chips, Edit and Delete, and Apply on a company's job. Not seen: Fill your gaps with questions missing, the signed-out company pages.
