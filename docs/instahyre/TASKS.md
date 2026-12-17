# Instahyre tasks: research first, then build only after the owner's Q1

The task file for [TDD.md](TDD.md). The root [docs/TASKS.md](../TASKS.md) lists these one line each. Mark `[~]` /
`[x]` here first, then on the root line. I2–I4 are proposed in [TDD 7](TDD.md#7-tasks) and wait on the owner's go
and [V0](TDD.md#6-open-questions-and-checks-each-needs-the-owners-go).

<a id="i1"></a>
### [x] I1 — Instahyre direct apply: research and verdict (no apply, no sign-in)
Do: read Instahyre's signed-out pages and JS bundles. Write `docs/instahyre/TDD.md`.
Design: [3](TDD.md#3-the-five-answers).
**Done when:** the TDD answers sign-in, the Apply request, the questions, own apply vs company site, and bytes with a
verdict, each with its bundle and endpoint.
Done 15 Dec:
- Apply: `POST /api/v1/candidate_opportunities/candidate_matching/apply/ {job_id, is_interested:true}`, with cookies
  and `X-CSRFToken`. No signature, no captcha, no bot cookie (Cloudflare only).
- Sign-in: email and password, Google, LinkedIn or SSO. No OTP; K8's streamed sign-in fits (§6.20). Google in our
  Chrome is untested (V0).
- Bytes: about 8–15 KB direct, about 0.8–1.5 MB in a browser. Added `docs/instahyre/{TDD,TASKS}.md`.
