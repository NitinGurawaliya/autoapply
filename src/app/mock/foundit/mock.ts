// The mock Foundit apply services (F5, docs/foundit/TDD.md 13.3, 13.7): what test profiles and automated tests apply on
// instead of Foundit. One source for the app's /mock/foundit routes and scripts/foundit-direct-smoke.ts. The replies are
// Foundit's own shapes as its job page reads them (its apply component, 14 Dec): Apply is GET canJobApply (it sends the
// application), a 400 names the next step, and POST jobApply takes the screening answers or the profile to use.
//
// The flow is ?flow=: instant (default), questions, ask (a question only the person may answer: the date of birth),
// profiles, applied, company, incomplete, signedout, flaky (the first Apply gets no answer: a gateway 504).

export type MockFounditReply = { status: number; json: unknown; record?: { jobId: string; answers: string[]; profileId?: number } };

export const MOCK_FOUNDIT_QUESTIONS = {
  questions: [
    { question: "Are you willing to relocate to Bengaluru?", type: "radio", questionNumber: 1 },
    { question: "What is your current CTC?", type: "textbox", questionNumber: 2 },
  ],
  ask: [
    { question: "Are you willing to relocate to Bengaluru?", type: "radio", questionNumber: 1 },
    { question: "What is your date of birth?", type: "textbox", questionNumber: 2 },
  ],
} as const;

const applied = new Set<string>();
const flaked = new Set<string>();

const ok = (jobId: string): MockFounditReply => ({ status: 200, json: { status: 200, statusText: "OK", apiResponse: { job: { jobId: Number(jobId) || jobId, title: "Mock role" }, nextActionRequired: { actionType: "" }, responseType: "NORMAL" } } });
const next = (result: Record<string, unknown>): MockFounditReply => ({ status: 400, json: { status: 400, statusText: "Bad Request", apiResponse: { errorCode: "BAD_REQUEST", errorMessage: "next step", payload: { result } } } });
const duplicate: MockFounditReply = { status: 400, json: { status: 400, statusText: "Bad Request", apiResponse: { appName: "mock", appVersion: "1", errorCode: "DUPLICATE_APPLY", errorMessage: "You have already applied to this job" } } };

/** GET canJobApply: Foundit's Apply. */
export function mockFounditApply(jobId: string, flow: string): MockFounditReply {
  if (applied.has(jobId) || flow === "applied") return duplicate;
  if (flow === "signedout") return { status: 401, json: { status: 401, statusText: "Unauthorized", apiResponse: { errorCode: "UNAUTHORIZED" } } };
  if (flow === "flaky" && !flaked.has(jobId)) {
    // The apply went through, but its answer never came back (a gateway 504).
    flaked.add(jobId);
    applied.add(jobId);
    return { status: 504, json: null, record: { jobId, answers: [] } };
  }
  if (flow === "questions" || flow === "ask") return next({ next: "SCREENING_QUESTIONNAIRE", screeningQuestionnaire: { questions: MOCK_FOUNDIT_QUESTIONS[flow] } });
  if (flow === "profiles") return next({ next: "MULTIPLE_PROFILES", profiles: [{ id: 11, active: false }, { id: 22, active: true }] });
  if (flow === "company") return next({ next: "APPLY_REDIRECT_STAGE_NONE", job: { jobId, redirectUrl: "https://careers.example.com/apply" } });
  if (flow === "incomplete") return next({ next: "INCOMPLETE_PROFILE", nextActionRequired: { actionType: "UPDATE_RESUME_AND_EMPLOYMENT" } });
  applied.add(jobId);
  return { ...ok(jobId), record: { jobId, answers: [] } };
}

/** POST jobApply: the step after a 400 (the screening answers, the profile to use). */
export function mockFounditStep(body: { job?: { jobId?: unknown }; answers?: Array<{ questionNumber?: unknown; answer?: unknown }>; profileId?: unknown }, flow: string): MockFounditReply {
  const jobId = String(body.job?.jobId ?? "mock");
  if (applied.has(jobId)) return duplicate;
  if (flow === "questions" || flow === "ask") {
    const asked = MOCK_FOUNDIT_QUESTIONS[flow];
    const answers = asked.map((entry) => body.answers?.find((answer) => Number(answer.questionNumber) === entry.questionNumber)?.answer);
    if (answers.some((answer) => typeof answer !== "string" || !answer.trim() || answer.length > 150)) return next({ next: "SCREENING_QUESTIONNAIRE", screeningQuestionnaire: { questions: asked } });
    applied.add(jobId);
    return { ...ok(jobId), record: { jobId, answers: answers as string[] } };
  }
  if (flow === "profiles") {
    if (Number(body.profileId) !== 22) return next({ next: "MULTIPLE_PROFILES", profiles: [{ id: 11, active: false }, { id: 22, active: true }] });
    applied.add(jobId);
    return { ...ok(jobId), record: { jobId, answers: [], profileId: 22 } };
  }
  applied.add(jobId);
  return { ...ok(jobId), record: { jobId, answers: [] } };
}
