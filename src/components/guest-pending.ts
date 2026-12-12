// D5 guest feed (docs/journey/TDD.md 4.6): the job a guest's right swipe wanted, kept in this tab while it signs in (the
// code, or Google's round trip), so "Two things, once" can send it after. Only the id, title and company: no personal
// data. It never applies by itself: the signed-in feed shows the job and "Send it" is the user's own tap.

const KEY = "wingman:guest-pending-apply";

export type GuestPending = { jobId: string; title: string; company: string };

export function rememberGuestPending(job: GuestPending) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ jobId: job.jobId, title: job.title, company: job.company }));
  } catch {
    // Storage blocked: the sign-in still works, the job waits in the feed instead.
  }
}

export function readGuestPending(): GuestPending | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<GuestPending>;
    return typeof value.jobId === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(value.jobId) && typeof value.title === "string" && typeof value.company === "string"
      ? { jobId: value.jobId, title: value.title.slice(0, 200), company: value.company.slice(0, 200) }
      : null;
  } catch {
    return null;
  }
}

export function clearGuestPending() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
