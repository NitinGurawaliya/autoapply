// Phase B (docs/payments/TDD.md 5.2, step 6): the job a refused right swipe wanted, kept on this device until the user
// comes back from checkout, so the first thing Pro does is send it. Only the id, title and company: no personal data.

const KEY = "wingman:pro-pending-apply";

export type PendingApply = { jobId: string; title: string; company: string };

export function rememberPendingApply(job: PendingApply) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ jobId: job.jobId, title: job.title, company: job.company }));
  } catch {
    // Storage blocked: the payoff is the open feed instead.
  }
}

export function readPendingApply(): PendingApply | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingApply>;
    return typeof value.jobId === "string" && typeof value.title === "string" && typeof value.company === "string"
      ? { jobId: value.jobId, title: value.title, company: value.company }
      : null;
  } catch {
    return null;
  }
}

export function clearPendingApply() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

/** The free allowance refills when the UTC day turns (governance counts from midnight UTC). */
export function nextRefill(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** "5:30 am, in 6 h 12 m", in the browser's own time zone. */
export function refillWords(now = new Date()): string {
  const at = nextRefill(now);
  const time = at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase();
  const minutes = Math.max(1, Math.round((at.getTime() - now.getTime()) / 60000));
  const left = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} m` : `${minutes} m`;
  return `${time}, in ${left}`;
}
