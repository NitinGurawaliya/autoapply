// The mock LinkedIn Easy Apply calls (L2, docs/linkedin/TDD.md 4.3): what automated tests apply on instead of LinkedIn.
// One source for scripts/linkedin-direct-smoke.ts (and the app's /mock/linkedin routes when they are added). The replies
// are LinkedIn's own shapes as read on 18 Dec: the job record, the form record (FormElements), the Easy Apply screen
// (a stream holding the submit template and each key's starting value) and the submit's reply.
//
// The flow is ?flow=: instant (default; a number and a Yes/No question), ask (a question only the person may answer: the
// date of birth), applied, company (offsite), closed, other (a checkbox question, not read yet), errors (the submit is
// turned away), lost (the submit goes through but its answer never comes back), signedout (401).

export type MockLinkedinReply = { status: number; text: string; record?: { jobId: string; values: Record<string, string | boolean> } };

const applied = new Set<string>();
const ok = (body: unknown): MockLinkedinReply => ({ status: 200, text: JSON.stringify(body) });
const SUBMIT = "com.linkedin.sdui.requests.jobseeker.easyapply.submit";

type MockQuestion = { id: string; tail: string; label: string; component: string; required: boolean; options?: string[]; numeric?: boolean; key: string; start: string };

function questionsOf(jobId: string, flow: string): MockQuestion[] {
  const contact: MockQuestion[] = [
    { id: "901", tail: "multipleChoice", label: "Email address", component: "textEntityListFormComponent", required: true, options: ["mock@example.com"], key: "ea.q::901::EMAIL::email", start: "mock@example.com" },
    { id: "902", tail: "phoneNumber~country", label: "Phone country code", component: "textEntityListFormComponent", required: true, options: ["India (+91)"], key: "ea.q::902::PHONE_MOBILE::phoneCountryCode", start: "in" },
    { id: "902", tail: "phoneNumber~nationalNumber", label: "Mobile phone number", component: "singleLineTextFormComponent", required: true, key: "ea.q::902::PHONE_MOBILE::phoneNumber", start: "" },
    { id: "903", tail: "document", label: "Resume", component: "fileUploadFormComponent", required: true, key: "ea.q::903::LARGER_RESUME::selectedResume", start: "/MOCKRESUME.pdf" },
  ];
  const years: MockQuestion = { id: `${jobId}1`, tail: "numeric", label: "How many years of work experience do you have with Java?", component: "singleLineTextFormComponent", required: true, numeric: true, key: `ea.q::${jobId}1::UNKNOWN::value_0_0`, start: "7" };
  const relocate: MockQuestion = { id: `${jobId}2`, tail: "multipleChoice", label: "Are you willing to relocate to Bengaluru?", component: "radioButtonFormComponent", required: true, options: ["Yes", "No"], key: `ea.q::${jobId}2::UNKNOWN::value_0_1`, start: "" };
  if (flow === "ask") return [...contact, { id: `${jobId}3`, tail: "text", label: "What is your date of birth?", component: "singleLineTextFormComponent", required: true, key: `ea.q::${jobId}3::UNKNOWN::value_0_0`, start: "" }];
  if (flow === "other") return [...contact, { id: `${jobId}4`, tail: "multipleChoice", label: "Which of these do you know?", component: "checkboxFormComponent", required: true, options: ["Java", "Go"], key: `ea.q::${jobId}4::UNKNOWN::value_0_0`, start: "" }];
  return [...contact, years, relocate];
}

/** GET jobPostings/<id>: the job's own record. */
export function mockLinkedinJob(jobId: string, flow: string): MockLinkedinReply {
  if (flow === "signedout") return { status: 401, text: "" };
  const base = { title: "Java Developer", jobState: "LISTED", jobApplicationLimitReached: false, companyDetails: { "com.linkedin.voyager.deco.jobs.web.shared.WebJobPostingCompany": { companyResolutionResult: { name: "Mock LinkedIn Co" } } } };
  if (applied.has(jobId) || flow === "applied") return ok({ ...base, applyingInfo: { applied: true, appliedAt: Date.now() }, applyMethod: { "com.linkedin.voyager.jobs.ComplexOnsiteApply": {} } });
  if (flow === "company") return ok({ ...base, applyingInfo: { applied: false }, applyMethod: { "com.linkedin.voyager.jobs.OffsiteApply": { companyApplyUrl: "https://careers.example.com/apply" } } });
  if (flow === "closed") return ok({ ...base, jobState: "CLOSED", applyingInfo: { applied: false, closed: true }, applyMethod: { "com.linkedin.voyager.jobs.ComplexOnsiteApply": {} } });
  return ok({ ...base, applyingInfo: { applied: false }, applyMethod: { "com.linkedin.voyager.jobs.ComplexOnsiteApply": {} } });
}

/** GET voyagerJobsDashOnsiteApplyApplication: the form's questions. */
export function mockLinkedinQuestions(jobId: string, flow: string): MockLinkedinReply {
  const included = questionsOf(jobId, flow)
    .filter((q) => q.component !== "fileUploadFormComponent")
    .map((q) => ({
      $type: "com.linkedin.voyager.dash.common.forms.FormElement",
      urn: `urn:li:fsd_formElement:urn:li:jobs_applyformcommon_easyApplyFormElement:(${jobId},${q.id},${q.tail})`,
      title: { text: q.label },
      required: q.required,
      formComponent: {
        [q.component]: {
          ...(q.options ? { textSelectableOptions: q.options.map((text) => ({ optionText: { text } })) } : {}),
          ...(q.numeric ? { validationMetadata: { integer: { range: { start: 0, end: 99 } } } } : {}),
        },
      },
    }));
  return ok({ data: {}, included });
}

/** POST rsc-action/actions/navigation: the Easy Apply screen, as LinkedIn streams it. */
export function mockLinkedinForm(jobId: string, flow: string): MockLinkedinReply {
  const questions = questionsOf(jobId, flow);
  const follow = "auto-binding-00000000-0000-4000-8000-000000000000";
  const keys = [...questions.map((q) => q.key), follow];
  const template = {
    requestId: SUBMIT,
    requestedArguments: {
      $type: "proto.sdui.actions.requests.RequestedArguments",
      requestedStateKeys: keys.map((id) => ({ key: { value: { $case: "id", id } } })),
      payload: {
        jobId,
        questionFieldsList: questions.map((q) => ({ key: q.key, namespace: "MemoryNamespace" })),
        questionListFieldsList: [],
        questionDateFieldsList: [],
        followCompany: { key: follow, namespace: "MemoryNamespace" },
        trackingCode: "mock",
        companyName: "Mock LinkedIn Co",
        canonicalMemberId: "1",
      },
      requestMetadata: { $type: "proto.sdui.common.RequestMetadata" },
    },
    onClientRequestFailureAction: { actions: [] },
  };
  const states = [
    ...questions.map((q) => ({ key: { key: { value: { $case: "id", id: q.key } } }, value: { $case: "stringValue", stringValue: q.start } })),
    { key: { key: { value: { $case: "id", id: follow } } }, value: { $case: "booleanValue", booleanValue: true } },
  ];
  return { status: 200, text: `1:"mock"\n2:${JSON.stringify({ tree: [{ button: { onClick: { serverRequest: template } } }] })}\n3:${JSON.stringify({ states })}\n` };
}

/** POST rsc-action/actions/server-request: the submit. Checks every key came back, the follow box unticked, answers set. */
export function mockLinkedinSubmit(body: { serverRequest?: { requestedArguments?: { payload?: { jobId?: unknown } } }; states?: Array<{ key?: unknown; value?: unknown }> }, flow: string): MockLinkedinReply {
  const jobId = String(body.serverRequest?.requestedArguments?.payload?.jobId ?? "mock");
  const values: Record<string, string | boolean> = {};
  for (const state of body.states ?? []) if (typeof state.key === "string" && (typeof state.value === "string" || typeof state.value === "boolean")) values[state.key] = state.value;
  const questions = questionsOf(jobId, flow);
  const missing = questions.filter((q) => q.required && !(typeof values[q.key] === "string" && (values[q.key] as string).trim()));
  const followOn = Object.entries(values).some(([key, value]) => key.startsWith("auto-binding-") && value !== false);
  if (flow === "errors" || missing.length > 0 || followOn) {
    return { status: 200, text: `0:${JSON.stringify({ response: { $type: "proto.sdui.responses.ServerRequestResponse", errors: [{ message: missing.length ? `Please enter a valid answer (${missing.length})` : "Something went wrong" }] } })}\n` };
  }
  applied.add(jobId);
  const done = { key: { key: { value: { $case: "id", id: `jdpApplyState_${jobId}` } } }, value: { $case: "stringValue", stringValue: "Applied" } };
  return {
    status: 200,
    text: `1:[]\n0:${JSON.stringify({ response: { $type: "proto.sdui.responses.ServerRequestResponse", errors: [], completionAction: { actions: [{ $type: "proto.sdui.actions.core.SetState", value: { state: done } }] } } })}\n`,
    record: { jobId, values },
  };
}
