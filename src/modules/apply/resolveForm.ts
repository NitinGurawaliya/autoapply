import { detectConcept, upsert } from "@/modules/answers";
import { loadRules } from "@/modules/governance";
import type { FormField } from "./adapter";
import { abroadAnswer } from "./abroad";
import { deriveAnswers, type ProfileForDerive, yesNoOf } from "./derive";
import { BEST_PROJECT_KEY, draftEssays, essayKind, ESSAY_PERMISSION_KEY, type EssayKind, type EssayProfile } from "./essay";
import { LETTER_KEY } from "./letter";
import { mapFields } from "./fieldMapper";
import { guessAnswers } from "./guess";
import { inferAnswers } from "./infer";
import { mapToOptions } from "./optionMap";
import { answerFromMemory, type MemoryAnswer } from "./recall";
import { resolveValues } from "./valueResolver";

/**
 * Everything the agent can answer for a form, in order (ARCHITECTURE 6.19): exact / canonical answers, then memory
 * (retrieve, then verify), then what the profile and resume prove, then essay drafts (with permission), then answers
 * re-worded onto the form's options. Shared by the live run (fields read in the browser), the check before the run and
 * the feed pre-scan (fields read from the board's API, T56). Every model step fails safe: on error it is skipped and
 * the question stays pending.
 */

type AnswerRow = { key: string; question?: string | null; answer: string; source: string; updatedAt: Date; context?: unknown };
export type FormProfile = ProfileForDerive & EssayProfile & {
  email: string;
  phone: string | null;
  linkedin: string | null;
  github: string | null;
  portfolio: string | null;
  resumeKey: string;
  resumeText: string;
};
export type FormJob = { company: string; title: string; location: string; country: string; description: string };
type Log = (message: string, data?: Record<string, unknown>) => Promise<void>;

const why = (error: unknown) => (error instanceof Error ? error.message.slice(0, 80) : "error");

/** The sources an earlier run of the same application worked out (not the user's own, not a default, not a draft). */
const REUSED_SOURCES = new Set(["guessed", "derived", "matched"]);

/**
 * What an earlier run of this same application already worked out (Application.fields, written when it stopped to ask
 * the user), by question label. A rerun answers those as before instead of asking the model again (15 Dec: a Naukri chat
 * restarted after the user's one answer and guessed 20 questions again, 162 s). Only for this application: a guess is
 * never reused for another job, nor ever counted as the user's own answer.
 */
export function earlierAnswersOf(fields: unknown): Map<string, MemoryAnswer> {
  const out = new Map<string, MemoryAnswer>();
  if (!Array.isArray(fields)) return out;
  for (const item of fields) {
    if (!item || typeof item !== "object") continue;
    const { key, label, value, source, basis } = item as Record<string, unknown>;
    if (typeof label !== "string" || !label || typeof value !== "string" || !value || typeof source !== "string" || !REUSED_SOURCES.has(source)) continue;
    out.set(label, { key: typeof key === "string" ? key : "", answer: value, basis: typeof basis === "string" && basis ? basis : "worked out on this application's earlier run", score: 1, source: source as MemoryAnswer["source"] });
  }
  return out;
}

export async function resolveForm(input: {
  userId: string;
  source: string;
  fields: FormField[];
  profile: FormProfile;
  answers: AnswerRow[];
  job: FormJob;
  /** The live run drafts essays; the check before the run and the pre-scan only report which ones it will draft. */
  draftEssays: boolean;
  log?: Log;
  /** This application's own answers from its earlier run (earlierAnswersOf): used before asking the model again. */
  earlier?: Map<string, MemoryAnswer>;
}) {
  const { profile, answers, job } = input;
  const log: Log = input.log ?? (async () => undefined);
  const rules = loadRules();
  const mapped = await mapFields(input.source, input.fields);
  const jobRef = { company: job.company, country: job.country };
  let resolved = resolveValues(mapped, profile, answers, undefined, undefined, jobRef);
  let memoryAnswers: Map<string, MemoryAnswer> | undefined;
  // The user's own answers come first (resolveValues reads the bank before these); the rest of an earlier run's work is
  // reused as it was, with its source and basis.
  if (input.earlier && input.earlier.size > 0 && resolved.pending.length > 0) {
    const open = new Set(resolved.pending.map((question) => question.label));
    const reuse = new Map([...input.earlier].filter(([label]) => open.has(label)));
    if (reuse.size > 0) {
      memoryAnswers = reuse;
      resolved = resolveValues(mapped, profile, answers, memoryAnswers, undefined, jobRef);
      await log(`Answered ${reuse.size} as on this application's earlier run`, { reused: [...reuse.keys()].map((label) => label.slice(0, 120)) });
    }
  }
  const pendingFields = () => {
    const labels = new Set(resolved.pending.map((question) => question.label));
    return mapped.filter((item) => labels.has(item.field.label)).map((item) => item.field);
  };

  // Retrieve, then verify (recall.ts).
  if (resolved.pending.length > 0) {
    try {
      const memory = await answerFromMemory({ userId: input.userId, job: { company: job.company, title: job.title, location: job.location, country: job.country }, fields: pendingFields() });
      if (memory.answers.size > 0) {
        memoryAnswers = new Map([...(memoryAnswers ?? []), ...memory.answers]);
        resolved = resolveValues(mapped, profile, answers, memoryAnswers, undefined, jobRef);
        await log(`Answered ${memory.answers.size} from your saved answers to other questions`, { matched: [...memory.answers.keys()].map((label) => label.slice(0, 120)) });
      }
      if (memory.rejected.length > 0) await log(`Did not reuse ${memory.rejected.length} similar answers`, { rejected: memory.rejected.slice(0, 10) });
    } catch (error) {
      await log(`Could not check saved answers (${why(error)}); asking instead`);
    }
  }

  // What the profile and resume prove (derive.ts).
  if (resolved.pending.length > 0) {
    try {
      const derived = await deriveAnswers({ profile, fields: pendingFields() });
      if (derived.size > 0) {
        memoryAnswers = new Map([...(memoryAnswers ?? []), ...derived]);
        resolved = resolveValues(mapped, profile, answers, memoryAnswers, undefined, jobRef);
        await log(`Worked out ${derived.size} answers from your profile and resume`, { derived: [...derived.entries()].map(([label, found]) => `${label.slice(0, 80)}: ${found.basis.slice(0, 120)}`) });
      }
    } catch (error) {
      await log(`Could not work out answers from your resume (${why(error)}); asking instead`);
    }
  }

  // What the candidate's data already settles, by reasoning over all of it (infer.ts): open questions, and the ones only
  // a default filled ("How did you hear about us?" → their own answer to another wording, not "Job board").
  const defaulted = new Set(resolved.values.filter((value) => value.source === "default").map((value) => value.label));
  if (resolved.pending.length > 0 || defaulted.size > 0) {
    try {
      const open = new Set([...resolved.pending.map((question) => question.label), ...defaulted]);
      const fields = mapped.filter((item) => open.has(item.field.label)).map((item) => item.field);
      const inferred = await inferAnswers({ userId: input.userId, fields, answers, profile, job: { company: job.company, title: job.title, location: job.location, country: job.country } });
      if (inferred.answers.size > 0) {
        memoryAnswers = new Map([...(memoryAnswers ?? []), ...inferred.answers]);
        resolved = resolveValues(mapped, profile, answers, memoryAnswers, undefined, jobRef);
        await log(`Answered ${inferred.answers.size} from what you already told us`, { inferred: [...inferred.answers.entries()].map(([label, found]) => `${label.slice(0, 80)}: ${found.basis.slice(0, 160)}`) });
      }
      if (inferred.rejected.length > 0) await log(`Did not use ${inferred.rejected.length} answers the agent was unsure of`, { rejected: inferred.rejected.slice(0, 10) });
    } catch (error) {
      await log(`Could not work out answers from your data (${why(error)}); asking instead`);
    }
  }

  // Essays are drafted unless the user said No to drafts (essay.ts; 30 Oct, owner: no permission question first), at
  // most max_ai_drafts_per_application per application.
  const permission = answers.find((row) => row.key === ESSAY_PERMISSION_KEY);
  const essaysAllowed = !permission || !/^no$/i.test(permission.answer.trim());
  let willDraft: string[] = [];
  if (resolved.pending.length > 0 && essaysAllowed) {
    const pendingLabels = new Set(resolved.pending.map((question) => question.label));
    // A required cover letter with no saved letter is drafted too, as text or for a file upload (letter.ts, 20 Nov).
    const essays = mapped
      .map((item) => ({ label: item.field.label, kind: item.key === LETTER_KEY ? ("cover_letter" as const) : essayKind(item.field.label, item.field.type) }))
      .filter((item): item is { label: string; kind: EssayKind } => item.kind !== null && pendingLabels.has(item.label));
    const room = Math.max(0, rules.max_ai_drafts_per_application - resolved.values.filter((value) => value.source === "ai_draft").length);
    const take = essays.slice(0, room);
    willDraft = take.map((item) => item.label);
    if (take.length > 0 && input.draftEssays) {
      try {
        const drafts = await draftEssays({ profile, resumeText: profile.resumeText, job: { company: job.company, title: job.title, description: job.description }, items: take });
        const drafted = new Map<string, MemoryAnswer>();
        for (const [index, text] of drafts) {
          const item = take[index];
          drafted.set(item.label, { key: item.kind === "best_project" ? BEST_PROJECT_KEY : "", answer: text, basis: "AI draft from your resume and the job", score: 1, source: "ai_draft" });
          // The best-project story is saved once (editable on the Answers page) and reused on every form.
          if (item.kind === "best_project") await upsert(input.userId, { key: BEST_PROJECT_KEY, question: item.label, answer: text, source: "ai_draft" });
        }
        if (drafted.size > 0) {
          memoryAnswers = new Map([...(memoryAnswers ?? []), ...drafted]);
          resolved = resolveValues(mapped, profile, answers, memoryAnswers, undefined, jobRef);
          await log(`Drafted ${drafted.size} essay answers (AI draft)`, { drafted: [...drafted.keys()].map((label) => label.slice(0, 120)) });
        }
        if (drafts.size < take.length) await log(`Asked ${take.length - drafts.size} essay questions instead: the draft was missing or named something not in your resume`);
      } catch (error) {
        await log(`Could not draft essay answers (${why(error)}); asking instead`);
      }
      willDraft = [];
    }
    if (essays.length > take.length) await log(`Asked ${essays.length - take.length} essay questions: the limit is ${rules.max_ai_drafts_per_application} AI drafts per application`);
  }

  // Answers we have but worded differently from the form's options (optionMap.ts).
  const pendingNow = new Set(resolved.pending.map((question) => question.label));
  const unfit = resolved.unfit.filter((item) => pendingNow.has(item.label));
  let optionMatches: Map<string, string> | undefined;
  if (unfit.length > 0) {
    try {
      const matches = await mapToOptions(unfit);
      if (matches.size > 0) {
        optionMatches = matches;
        resolved = resolveValues(mapped, profile, answers, memoryAnswers, matches, jobRef);
        await log(`Matched ${matches.size} saved answers to this form's options`);
      }
    } catch (error) {
      await log(`Could not match answers to the form's options (${why(error)}); asking instead`);
    }
  }

  // Guess and send (guess.ts, 4 Nov, owner): every required question still open gets the answer most likely true for
  // this candidate instead of stopping the application. Essays the live run drafts are left to it.
  const drafting = new Set(willDraft);
  const stillOpen = new Set(resolved.pending.filter((question) => question.required && !drafting.has(question.label)).map((question) => question.label));
  const toGuess = mapped.filter((item) => stillOpen.has(item.field.label)).map((item) => item.field);
  if (toGuess.length > 0) {
    try {
      const guesses = await guessAnswers({ fields: toGuess, profile, answers, job });
      if (guesses.size > 0) {
        resolved = resolveValues(mapped, profile, answers, memoryAnswers, optionMatches, jobRef, guesses);
        const used = resolved.values.filter((value) => value.source === "guessed");
        await log(`Filled ${used.length} with best guesses instead of asking`, { guessed: used.map((value) => `${value.label.slice(0, 80)}: ${value.value.slice(0, 60)} (${(value.basis ?? "").slice(0, 100)})`) });
      }
    } catch (error) {
      await log(`Could not guess the open answers (${why(error)}); asking instead`);
    }
  }

  // A saved yes / no answer that contradicts what the resume, the profile or the user's standing answers prove ("Yes"
  // to "3 years of AWS?" on a resume with 1 year in total; "authorized to work in the US? Yes" from someone who needs
  // sponsorship outside India) is not reused: the proven answer goes in, with both in the basis (owner, 10 Oct).
  const reused = resolved.values.filter((value) => (value.source === "user" || value.source === "matched") && yesNoOf(value.value));
  if (reused.length > 0) {
    try {
      const fieldOf = new Map(mapped.map((item) => [item.field.label, item.field]));
      const fields = reused.map((value) => fieldOf.get(value.label)).filter((field): field is FormField => !!field);
      const proven = await deriveAnswers({ profile, fields });
      const bank = new Map(answers.map((row) => [row.key, row]));
      let corrected = 0;
      for (const value of reused) {
        const field = fieldOf.get(value.label);
        if (!field) continue;
        let proof: { answer: string; basis: string } | null = proven.get(value.label) ?? null;
        const kind = proof ? null : detectConcept(value.label);
        if (kind) {
          const found = abroadAnswer({ kind, label: value.label, options: field.options, required: false, profile, jobCountry: job.country, bank: (key) => bank.get(key) });
          if (found && "answer" in found) proof = found;
        }
        const truth = proof ? yesNoOf(proof.answer) : null;
        if (!proof || !truth || truth === yesNoOf(value.value)) continue;
        const option = field.options?.length ? field.options.find((item) => yesNoOf(item) === truth) : proof.answer;
        if (!option) continue;
        value.basis = `your saved answer was "${value.value.slice(0, 40)}", but ${proof.basis}`;
        value.value = option;
        value.source = "derived";
        corrected += 1;
      }
      if (corrected > 0) await log(`Did not reuse ${corrected} saved answers that contradict your resume or profile`);
    } catch (error) {
      await log(`Could not check saved answers against your resume (${why(error)})`);
    }
  }

  // What genuinely needs the user: pending questions, minus essays the live run will draft.
  const draftLater = new Set(willDraft);
  const missing = resolved.pending.filter((question) => !draftLater.has(question.label));
  return { mapped, resolved, missing };
}
