# brag plan — Wingman (cut 3c: raw, 128 BPM, 33 s)

Owner, 6 Dec: the product is now called Wingman and the site is fuckjobboards.mom (bought). The repo and code still say Wingman; only the video, its WhatsApp persona and the share copy carry the new name.

Made with `/brag` (slim workflow: built by hand with FFmpeg and the project's Playwright Chromium). Cut 1 (polished, 20 s) is kept at `work/brag-v1.mp4`; cut 2 (raw, on the bundled vol-11 track) at `work/brag-v2.mp4`. The owner's notes: cut 1 had to make it obvious that the agent fills the **recruiter's real form on their site** and presses Submit itself, show **how many job boards** it covers and show **WhatsApp**, and feel raw, not corporate; cut 2's music was "not good": this cut sits on a fast, driving track and cuts on its beat.

## The project in one breath

**What:** Wingman (until 6 Dec, Wingman). Upload your resume once, swipe right, and an agent opens the recruiter's own application form in a real Chrome window, fills it in and presses Submit.
**Who:** software engineers in India applying to startups and global companies.
**Sets it apart:** the form is the company's real one (Greenhouse, Ashby, Workable, SmartRecruiters, Keka), not a copy; every answer carries its source; a question nothing answers gets a best guess with its reason, so nothing waits on the user; identity, date of birth and EEO are never guessed; the whole thing also runs from WhatsApp: say hi, send a PDF, about 3 minutes, no website, no sign-in.
**Facts used (owner, 6 Dec; the database counted the same day by `scripts/_brag-stats.ts`; docs/whatsapp-onboarding/TDD.md §1 and §5):** the agent applies on all 9 boards (Greenhouse, Keka, Ashby, Naukri, SmartRecruiters, Workable, Workday, Zoho Recruit, Hirist) and presses Submit itself; 72,592 jobs from 32,386 companies in the system (totals, not people); new jobs every few hours; the WhatsApp messages are the TDD's own copy (W1, W3, W4, W8a and the card) with the sender renamed Wingman.
**Tone:** raw, in Wingman's own voice (owner, 6 Dec: "make the personality of the video like the name"): first person, has your back, a little cocky, never corporate. "Forms? I got you." "I'm on it." "I don't make stuff up." "I press Submit. Not you." "You swipe. I apply." Hard cuts every 4 to 11 beats of a 128 BPM track, no dips, giant type that snaps in, one accent word a scene, a mono caption line in capitals. The app's dark look (`#11100e`, `#efebe5`, accent `#e2733f`). The recruiter's form stays a white page in a dark Chrome frame so it reads as *their* site.
**Share caption:** "Forms? I got you. I read all 9 boards (72,592 jobs, 32,386 companies), match them to your resume and put them in your feed. You swipe right. I open the recruiter's real form in a real Chrome, fill it and press Submit. Not you. Or just text me on WhatsApp: say hi, send a PDF, 3 minutes. You swipe. I apply." plus the domain on its own line.

## Placeholder data

Fictional company Lumen Pay (from the design file), fictional candidate Priya Sharma (priya.sharma@example.com, +91 98765 43210), other fictional companies Kite Analytics and Orbit Health. The form's address is `job-boards.greenhouse.io/lumenpay/jobs/4021`, a fictional posting on the board the agent really applies on. Nothing from the database.

## Format and music

- Landscape 1920×1080, 30 fps, 25.0 s (750 frames).
- Music: an original track synthesized for this cut by `work/music.py` (numpy + scipy, no samples, no license to credit): 128 BPM, beat = 0.46875 s, beat 0 at 0.00 s. Bar 0 is a riser over muffled kicks; the drop lands on beat 4 (1.88 s): four-on-the-floor kick, snare on 2 and 4, 16th hats, a sidechained 8th-note bass over Am F C G, a filtered chord stab on the off-beats whose cutoff climbs every four bars, a second higher stab from the WhatsApp scene on, open hats in the boards and WhatsApp scenes; a snare roll on beats 62–63; the final hit on beat 64 (30.0 s): a long kick, crash and a ringing Am that fades to 33 s. Mixed at −17.2 LUFS, −0.8 dBFS peak.
- SFX (Kenney, bundled with the skill): `impact/impactSoft_medium_001` on every hard cut, `casino/card-slide-1` on the swipe, `ui/click2` on each cursor click, typed field and board tile, `interface/bong_001` on badges and as the totals land, `interface/drop_001` on WhatsApp bubbles, `impact/impactSoft_heavy_000` on Submit and on each "Sent".

## Storyboard (times are beats of the 128 BPM grid; b × 0.46875 = seconds)

Owner, 6 Dec: the video must show the process in order: source the jobs, match them, they land in your feed, you swipe, I apply. The four numbered steps carry it; a mono step label sits above the headline of each. Owner, later that day: the 140 BPM / 25 s cut moved too fast, so the track dropped to 128 BPM and every scene got more beats: 33 s, final hit on beat 64 (30.0 s).

| # | Beats (s) | Right side | Type | Audio |
|---|---|---|---|---|
| 0 Hook | 0–4 (0.00–1.88) | black | giant capitals, one per beat: FORMS? (b0) · I GOT (b1) · YOU. (b2, accent), a beat of hold | riser; muffled kicks b0–b3 |
| 1 · 01 Source | 4–12 (1.88–5.63) | full width: nine tiles pop two per beat b5–b9, every one marked "Applies"; the two totals roll up from 40 % over 0.9 s from b9.5 | step "01 · Source" · "First, I read all 9 boards." (b4) · "72,592 jobs. 32,386 companies." (b9.5) · mono "NEW JOBS EVERY FEW HOURS · I DON'T SLEEP" (b10.5) | the drop; click per tile; bong b10.3 as the totals land |
| 2 · 02 Match | 12–17 (5.63–7.97) | the dark feed card; the match score rolls 0 → 86 over 0.8 s; "You have / Missing" and "Why it fits" on the card | step "02 · Match" · "Then I match them to you." (b12) · mono "YOUR RESUME VS THE JOB. WHY IT FITS." (b14.5) | hit b12; bong b13 as the score lands |
| 3 · 03 You swipe | 17–22 (7.97–10.31) | the same card; the swipe at b19.5, the next card rises | step "03 · You swipe" · "Swipe right." (b17) · "I'm on it." (b19.5) | hit b17; card-slide + click b19.5 |
| 4 · 04 I apply | 22–28 (10.31–13.13) | a white Greenhouse-hosted form in a dark Chrome; the cursor clicks First name, Last name, Email, Phone on b22.4, b23.3, b24.4, b25.5 and each types itself | step "04 · I apply" · "The recruiter's own form." (b22) · mono "REAL CHROME. THEIR SITE. I TYPE IT IN." (b24) | hit b22; click per field |
| 5 Sourced | 28–32 (13.13–15.00) | the source badges pop on b28, b28, b29, b29; the resume attaches on b30.5 | "I don't make stuff up." (b28) · mono "RESUME · YOU · BEST GUESS · AI DRAFT" (b29.5) | hit b28; bong per badge |
| 6 Guess | 32–39 (15.00–18.28) | the page scrolls; "Why Lumen Pay?" types (AI draft, badge b35); "Willing to relocate?" gets Yes + Best guess (b36) + its reason (b36.5); Date of birth gets "Needs you" (b37.5) | "I'll guess." (b32) · "I won't wait." (b33.5) · mono "ID · DOB · EEO: I NEVER TOUCH" (b36) | typing, bong |
| 7 Submit | 39–45 (18.28–21.09) | scroll to the bottom; the cursor presses "Submit application" on b41 (19.22 s); "Thank you for applying to Lumen Pay." on b42.5 | "I press Submit." (b39) · "Not you." (b41, accent) · mono "SENT · SCREENSHOT · I KEEP RECEIPTS" (b42.5) | hit b39; heavy on b41 |
| 8 WhatsApp | 45–56 (21.09–26.25) | a WhatsApp chat on the phone: hi → W1 → Get started → W3 → the PDF → "Got it. I'm reading it now." → the job card → Apply, one bubble per beat b45–b52; the second stab joins | "Or just text me." (b45) · mono "SAY HI. SEND A PDF. 3 MINUTES." (b46.5) · "No website. No sign-in." (b50) | hit b45; drop per bubble |
| 9 Sent | 56–64 (26.25–30.00) | the Applications screen; three rows flip to Sent on b56, b57.5, b59; the count rolls to 3; the snare roll on b62–63 | "Sent." (b56) · "You never lifted a finger." (b57.5) · mono "YOU: ONE SWIPE. ME: THE REST." (b59.5) | heavy per flip |
| 10 Outro | 64–70.4 (30.00–33.00) | black | the Wingman logo from design/logo (the winged initial, b64) · "You swipe. I apply." (b65.5) · "fuckjobboards.mom" in accent mono (b68) | the final hit on b64; ring fades to 33 s |

Readability: every headline is 2–5 words and holds at least a beat and a half per word after it has landed. A white flash at 14 % for 3 frames marks each hard cut.

## Poster

Frame 582 (19.40 s: the cursor on Submit, "I press Submit. Not you." settled, the Best guess reason and "Needs you" in view). Baked as frame 0 of `brag.mp4`.
