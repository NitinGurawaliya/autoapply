import { appBase } from "./state";

/**
 * Phase Y: every string the agent writes on WhatsApp, one place (docs/whatsapp/TDD.md 4.12). The lines are taken from
 * design/whatsapp.html (Y1, branch claude/quirky-visvesvaraya-9c78d3), whose words the owner is still to approve; Y3 to Y5
 * add theirs here. No emoji; WhatsApp's own `*bold*` for what matters. No resume text, email or phone in any line.
 */

/** The template Meta approves for the morning message (Y1 page, template 1): body "Good morning. {{1}} jobs fit you today, {{2}} ready now." and one quick reply, "Show me".
 * The template names keep the `swipeapply_` prefix after the rename to Wingman (6 Dec 2026): they are the names registered
 * with Meta, never shown to a user; a new name means a new template and a new approval. Same for DROP, NEEDS_YOU and the code template. */
export const MORNING_TEMPLATE = "swipeapply_morning";

export const copy = {
  /** After "Join <code>" is accepted (Y1 page, chat, "Linked."). */
  linked: (morningAt: string) => `Linked. I'll send you jobs that fit the moment they're posted; tap *Apply* and I do the rest. A summary comes at ${morningAt}, and you can write *jobs* any time.\nWrite *stop* to stop.`,
  /** One reply to a number nobody linked, once a day, nothing more (TDD 4.5 item 4; Y1 page, "A stranger's number"). */
  stranger: () => `This is Wingman's agent. Link your account from the app: ${appBase()}/account`,
  /** A "Join <code>" that was refused. Not on the Y1 page: new in Y2, for the owner's eye with the rest. */
  /** Y11, W11 (docs/whatsapp-onboarding/TDD.md 5): `app` or `login`, the one-time sign-in link. */
  // Y13 (docs/whatsapp-onboarding/TDD.md 5, W4 and W6a to W6d; 4.5 S3): a resume sent as a document.
  resumeReceived: "Got it. I'm reading it now.",
  resumeNotPdf: "Please send it as a PDF. Job forms take a PDF; Word files and photos don't go through.",
  resumeTooBig: "That file is over 5 MB. Please send a smaller PDF.",
  resumeUnreadable: "I couldn't read that PDF. If it's a scan or a photo, export your resume as a PDF from Word or Google Docs (or use LinkedIn's *Save to PDF*) and send it again.",
  resumeNotReceived: "That file didn't come through. Please send it again.",
  replaceResume: "Replace your resume with this one?",
  replaceButton: { id: "resume_replace", title: "Replace" },
  keepButton: { id: "resume_keep", title: "No" },
  resumeKept: "Okay, I kept your current resume.",
  resumeUpdated: "Updated your resume.",
  signInLink: (url: string) => `Here's your sign-in link: ${url} (it works once, for 15 minutes). Next time you can also open ${appBase()}/sign-in and type this number; the code comes here.`,
  codeRefused: () => `That code didn't work. A code lasts 15 minutes and works once. Make a new one in the app: ${appBase()}/account`,

  /** The morning message sent free-form while the 24-hour window is open (the template's body with the same two numbers). Y1 page, "Today". */
  digest: (total: number, ready: number) => `Good morning. ${total} jobs fit you today, ${ready} ready now.`,
  /** The tap on the digest's button; the template's quick reply and the free-form button carry the same id. */
  showMe: { id: "show_me", title: "Show me" },
  /** Apply took (Y1 page, chat, 08:42). */
  applying: (company: string) => `Applying to *${company}*. I'll tell you when it's sent or if I need anything.`,
  /** The end of the deck (Y1 page, "End of the set"). */
  endOfSet: () => "That's all for now. New ones come here the moment they're posted.",
  /** "Apply to all" refused (Y1 page, "Apply to all"). */
  applyAll: () => "Each one is a real application. Apply on this one?",
  /** A rule stopped Apply: the app's own words, headline then next step (Y1 page, "Apply, a rule stops it"; lib/explain.ts). */
  blocked: (headline: string, next: string | null) => (next ? `${headline}. ${next}` : `${headline}.`),
  /** Unknown text with no deck open (Y1 page, "Unknown text"). */
  unknown: () => `I can show you jobs (write *jobs*), tell you how it's going (*status*), or pause. More in the app: ${appBase()}/feed`,
  /** New in Y3, not on the Y1 page: there is no set today yet (or the day's jobs are not ready). */
  noSet: () => "I don't have today's jobs ready yet. Write *jobs* again in a little while.",
  /** New in Y3, not on the Y1 page: the queue was full or the apply could not be started; the card stays. */
  tryAgain: () => "I couldn't start that one just now. Try Apply again in a minute.",

  /** The free-form morning digest's extra line (Y4, TDD 4.7 item 4): results that waited for the morning. Only when there is one. */
  yesterday: (sent: number, needsYou: number) => `Yesterday: ${sent} sent, ${needsYou} ${needsYou === 1 ? "needs" : "need"} you.`,

  // Y4: questions (TDD 4.4 ask, 4.7). New, not on the Y1 page except where the TDD gives the words.
  /** The head of a question: whose form asks. */
  asks: (company: string, role: string) => `*${company}* asks, for ${role}:`,
  /** Under a free-text question. */
  writeIt: () => "Write your answer here.",
  /** Under a question with more options than a list holds. */
  writeOneOf: (options: string[]) => `Write one of: ${options.join("; ")}.`,
  writeAsListed: () => "Write it as the form lists it.",
  /** Under an optional question with no room for a Skip button. */
  optional: () => "Optional: write *skip* to leave it empty.",
  /** The code prompt (kind = code). */
  codeAsk: (company: string) => `*${company}* emailed you a security code. Write it here and I'll carry on.`,
  /** A reply that is not a code (TDD 4.4). */
  codeBad: (company: string) => `That doesn't look like the code; it's in the email from ${company}.`,
  /** A reply that is not one of the options: the question again with this lead. */
  pickOne: () => "Pick one of these.",
  tooLong: () => "That's longer than the form takes (2000 characters). A shorter answer, please.",
  /** The second reply that does not fit. */
  missToApp: (link: string) => `Let's do this one in the app: ${link}`,
  /** A question the chat cannot ask (a file, a date picker). */
  needsApp: (link: string) => `One question needs the app: ${link}`,
  /** A file the form wants uploaded (a photo, a certificate): neither the chat nor the app's sheet can give one yet. */
  fileNeeded: (company: string, what: string) => `*${company}*'s form wants a file uploaded (${what}). I can't attach that yet, so that one stays paused.`,
  writeDate: () => "Write the date, for example 15 Nov 2026.",
  writeTime: () => "Write the time, for example 10:30 am.",
  writeNumbers: () => "Write the numbers of all that apply, for example 1, 3.",
  /** Skip on a required question (TDD 4.4). */
  skipRequired: (link: string) => `The form needs this one. You can also answer in the app: ${link}`,
  skipped: () => "Left empty.",
  /** The application was answered, finished or cancelled in the app meanwhile (TDD 4.4). */
  doneInApp: () => "Done in the app, thanks.",
  /** The agent's status, from counts (agent.ts): today, yesterday, in progress, and what waits on the user. */
  statusLine: (today: { started: number; sent: number }, yesterday: { started: number; sent: number }, inFlight: number, waiting: string[], needYou: number) => {
    const lines = [`Today: ${today.started} started, ${today.sent} sent. Yesterday: ${yesterday.sent} sent.`];
    if (inFlight > 0) lines.push(`${inFlight} in progress right now.`);
    if (needYou > 0) {
      const names = [...new Set(waiting)].slice(0, 4).map((name) => `*${name}*`).join(", ");
      lines.push(`${needYou} ${needYou === 1 ? "needs" : "need"} an answer from you${names ? ` (${names})` : ""}. Write *ask* and I'll ask the questions here.`);
    }
    return lines.join("\n");
  },
  /** The agent's "answer" with no application waiting on the user. */
  nothingWaiting: () => "Nothing is waiting on you right now.",
  /** After naming the file-only ones: nothing else waits on the user. */
  nothingElse: () => "Nothing else is waiting on you.",
  /** "later": the question stays waiting in the app. */
  later: (link: string) => `It waits in the app: ${link}`,
  /** An answer taken. Sensitive keys (pay, notice, authorization, sponsorship, relocation) only ever get `saved`. */
  gotIt: (option?: string) => (option ? `Got it: ${option}.` : "Got it."),
  saved: () => "Saved.",
  /** The last answer: the run goes on. */
  carryOn: (company: string) => `Thanks. Back to *${company}*'s form; I'll tell you when it's sent.`,
  codeTaken: (company: string) => `Got the code. Finishing *${company}*'s application.`,
  /** The answer could not be saved (the database, the queue): the question stays. */
  notSaved: (link: string) => `I couldn't save that just now. Try again in a minute, or answer in the app: ${link}`,
  /** A parked deck comes back after the last answer. */
  backToJobs: () => "Back to today's jobs.",
  /** The template's quick reply. */
  answerHere: { title: "Answer here" },

  // Y4: results (TDD 4.7 item 3).
  sent: (role: string, company: string, link: string) => `Sent: ${role} at ${company}.\n${link}`,
  notSent: (role: string, company: string, reason: string, link: string) => `Didn't go through: ${role} at ${company}. ${reason}\n${link}`,
  handoff: (link: string) => `Ready for you to press Submit on your laptop: ${link}`,

  // Y5: consent (TDD 4.4 confirm_stop, 4.8; Y1 page, the evening STOP and "Pause").
  /** STOP, asked once before it takes (Y1 page, 19:05). */
  confirmStop: () => "Stop all messages from Wingman? Applications in progress still finish; you'll see how they went in the app.",
  stopYes: { id: "stop_yes", title: "Yes, stop" },
  stopNo: { id: "stop_no", title: "No, keep them" },
  stopped: () => "Stopped. Write *start* any time.",
  /** Anything but yes after STOP (Y1 page, "Stop, not confirmed"). */
  kept: () => "Kept.",
  /** "start" after STOP or a pause. New in Y5, not on the Y1 page. */
  started: (morningAt: string) => `Back on. New jobs come here the moment they're posted, and a summary at ${morningAt}; write *jobs* any time.`,
  /** "pause N days" (Y1 page, "Pause"); `until` is the day in words, "30 Nov". */
  paused: (days: number, until: string) => `Paused for ${days} ${days === 1 ? "day" : "days"}. I'll message you again on ${until}.`,
  /** A bare "pause". New in Y5. */
  pauseHow: () => "For how long? Write *pause 3 days*, for example.",

  /** The drop template's {{3}} when the job has neither a tier nor a why line (a variable is never empty). */
  dropFitFallback: () => "It fits your profile.",

  // Y6: the conversational agent (TDD 4.14). The model writes the reply; these are the code's own lines: the outcome of an
  // action (appended to the reply, never written by the model), and what is said when the model's proposal is refused.
  /** The model proposed a job or an application the facts do not have. */
  notFound: () => `I couldn't match that to today's jobs or your applications. Everything is in the app: ${appBase()}/feed`,
  /** Apply for a job that is neither on screen nor named on its own: its card, for the user's own tap. */
  tapApply: () => "Here it is. Tap *Apply* to send it.",
  /** "Next" with only this card left open. */
  lastOne: () => "This is the last one open in today's set.",
  /** A filter that leaves no job of today's set. */
  noneMatch: () => "None of today's jobs match that. Write *jobs* for all of them.",
  morningSet: (time: string) => `Done: the morning message comes at ${time} from tomorrow.`,
  dropsSet: (drops: number) => (drops === 0 ? "Done: no new jobs during the day, only the morning message." : `Done: at most ${drops} new ${drops === 1 ? "job" : "jobs"} a day, as they're posted.`),
  /** A setting out of its bounds (a time that is not HH:mm, more drops than the rule allows). */
  settingBad: () => `I can't set that. The settings are in the app: ${appBase()}/account`,
  /** Resume while nothing is paused. */
  notPaused: (morningAt: string) => `Nothing is paused. The next morning message is at ${morningAt}.`,
};

/**
 * Y5 (TDD 4.6 item 1; Y1 page, template 2), submitted to Meta: body "A new job at *{{1}}*: *{{2}}*. {{3}} Apply or skip it
 * below." (company, role, the fit in words and one line why) and two quick replies, "Apply" and "Skip", whose payloads are
 * the card's own button ids (`apply:<jobId>`, `skip:<jobId>`), so a tap hours later goes through the same Apply and Skip.
 */
export const DROP_TEMPLATE = "swipeapply_drop";

/**
 * The template for a question while the 24-hour window is closed (TDD 4.7 item 1), submitted to Meta and pending review on 3 Dec: body
 * "{{1}} asks one thing before I can send your application for {{2}}." (company, role) and one quick reply "Answer here",
 * whose payload is `ask:<applicationId>`; the tap opens the window and the question follows.
 */
export const NEEDS_YOU_TEMPLATE = "swipeapply_needs_you";

/**
 * Y14 (docs/whatsapp-onboarding/TDD.md 5): the onboarding conversation's words, W1 to W12 and Q1 to Q8. Button titles fit
 * 20 characters and list rows 24 (scripts/whatsapp-onboard-test.ts checks every one). Button ids start `ob:`.
 */
export const onboardCopy = {
  welcome: () =>
    `Hi, I'm Wingman. I find jobs that fit you and apply to them for you, on each company's own form. You tap Apply; I do the rest.\n\nSetting up takes about 3 minutes: your resume and a few taps.\n\nBy tapping *Get started* you agree to our Terms and Privacy Policy (${appBase()}/privacy) and to messages from me here about jobs and your applications. Write *stop* any time.`,
  getStarted: { id: "ob:start", title: "Get started" },
  howItWorksButton: { id: "ob:how", title: "How it works" },
  howItWorks:
    "1. You send your resume. I read it and look for jobs that fit, on company career pages.\n2. Each job comes here as a card. *Apply* sends a real application. *Skip* tells me what you don't want.\n3. If a form asks something only you know, I ask you here.\n\nYou can also use Wingman on the web, with this number.",
  resume: "Send me your resume as a PDF: tap the clip, then *Document*.\n\nNo PDF at hand? On a computer, open your LinkedIn profile, click *More*, then *Save to PDF*, and send that file.",
  received: "Got it. I'm reading it now.",
  stillReading: "Still reading your resume. One moment.",
  notPdf: "Please send it as a PDF. Job forms take a PDF; Word files and photos don't go through.",
  tooBig: "That file is over 5 MB. Please send a smaller PDF.",
  unreadable: "I couldn't read that PDF. If it's a scan or a photo, export your resume as a PDF from Word or Google Docs (or use LinkedIn's *Save to PDF*) and send it again.",
  notReceived: "That file didn't come through. Please send it again.",
  resumeMiss: "I need your resume as a PDF document: tap the clip, then *Document*.",

  notice: "While I read it: how soon could you join a new job?",
  noticeAfter: "How soon could you join a new job?",
  noticeLabel: "Choose",
  noticeRows: [
    { id: "ob:notice:0", title: "Immediately" },
    { id: "ob:notice:15", title: "15 days" },
    { id: "ob:notice:30", title: "30 days" },
    { id: "ob:notice:60", title: "60 days" },
    { id: "ob:notice:90", title: "90 days" },
    { id: "ob:notice:more", title: "More than 90 days" },
  ],
  noticeDays: "How many days?",
  noticeMiss: "Pick one from the list, or type the days, like *30*.",

  currentCtc: "What's your current yearly CTC, and what do you expect? Type both, like *12, 15* (in lakhs) or *850000, 1100000*. They only go on job forms that ask.",
  fresher: { id: "ob:fresher", title: "I'm a fresher" },
  currentMiss: "I need the numbers, like *12, 15*. If you're not earning now, tap *I'm a fresher*.",
  saved: "Saved.",
  expectedCtc: "And what CTC do you expect?",
  expectedTyped: "And what CTC do you expect? Type it like *12 LPA*.",
  expectedType: "Type it like *12 LPA*.",
  raise: (percent: number, lpa: string) => ({ id: `ob:exp:${percent}`, title: `+${percent}% · ${lpa}` }),
  typeIt: { id: "ob:exp:type", title: "Type it" },
  expectedMiss: "I need a number, like *14 LPA*.",

  emailConfirm: (masked: string) => `Employers will reach you at *${masked}*, the email on your resume. Is that right?`,
  emailYes: { id: "ob:email:yes", title: "Yes" },
  emailOther: { id: "ob:email:other", title: "Use another" },
  emailType: "What email should employers use? Type it.",
  emailMiss: "That doesn't look like an email. Type it like *name@gmail.com*.",

  // Y18 (TDD 4.14.3): what the resume gave, in one message, in place of the email and tracks questions.
  found: (f: { name: string | null; role: string | null; years: number | null; skills: string[]; email: string; roles: string[]; location: string | null; citizenship: string | null; count: number | null }) => {
    const years = f.years === null || f.years <= 0 ? null : f.years < 1 ? "under a year" : `${Math.round(f.years)} ${Math.round(f.years) === 1 ? "year" : "years"}`;
    const who = [f.role, years].filter(Boolean).join(", ");
    return [
      `Here's what I read${f.name ? `, ${f.name}` : ""}:`,
      ...(who ? [`*${who}*`] : []),
      ...(f.skills.length ? [`Skills: ${f.skills.join(", ")}`] : []),
      `Email for employers: *${f.email}*`,
      ...(f.location ? [`Jobs in: *${f.location}*`] : []),
      ...(f.citizenship ? [`Citizen of: *${f.citizenship}*`] : []),
      ...(f.roles.length ? [`I'll look for ${listWords(f.roles.map((name) => `*${name}*`))} roles.`] : []),
      ...(f.count && f.count > 0 ? [`*${f.count}* open jobs in India for these roles, posted this month.`] : []),
      "",
      f.roles.length ? "All right?" : "All right? Then pick the roles to look for.",
    ].join("\n");
  },
  foundOk: { id: "ob:found:ok", title: "Looks right" },
  foundChange: { id: "ob:found:change", title: "Change something" },
  fixPick: "What should I change?",
  fixLabel: "Choose",
  fixRows: [
    { id: "ob:fix:roles", title: "Roles" },
    { id: "ob:fix:email", title: "Email" },
    { id: "ob:fix:location", title: "Where to work" },
    { id: "ob:fix:citizenship", title: "Citizenship" },
  ],
  tracks: (names: string[]) => `From your resume, I'll look for ${listWords(names.map((name) => `*${name}*`))} roles. Is that right?`,
  tracksOk: { id: "ob:tracks:ok", title: "Looks right" },
  tracksChange: { id: "ob:tracks:change", title: "Change" },
  tracksPick: "What kind of roles should I look for? Pick one; you can add more after.",
  tracksLabel: "Pick one",
  trackOther: { id: "ob:track:other", title: "Other (type it)" },
  trackType: "Type the kind of role, like *Data engineering*.",
  trackAdded: (name: string) => `Added *${name}*. Anything else?`,
  tracksDone: { id: "ob:tracks:done", title: "That's all" },
  tracksMore: { id: "ob:tracks:more", title: "Add another" },
  tracksReset: { id: "ob:tracks:reset", title: "Start over" },
  tracksMiss: "Tap *Looks right*, or *Change* to pick them yourself.",
  trackMiss: "I don't know that kind of role. Pick one from the list, or type it like *Backend*.",

  location: "Where do you want to work?",
  locations: [
    { id: "ob:loc:india", title: "India" },
    { id: "ob:loc:india_us", title: "India + US" },
    { id: "ob:loc:anywhere", title: "Anywhere" },
  ],
  locationMiss: "Tap *India*, *India + US* or *Anywhere*.",

  citizenship: "Which country are you a citizen of?",
  citizenshipHome: (home: string) => ({ id: "ob:cit:home", title: home.slice(0, 20) }),
  citizenshipOther: { id: "ob:cit:other", title: "Another country" },
  citizenshipType: "Which one? If more than one, separate them with commas.",
  citizenshipMiss: "Type the country, like *India*. If more than one, separate them with commas.",

  acknowledgements:
    'Forms often require accepting a privacy notice, a "my answers are true" declaration or an arbitration agreement before they take an application. May I accept these for you on every form? I never tick marketing opt-ins or anything about you, like work authorization.',
  ackYes: { id: "ob:ack:yes", title: "Yes, accept them" },
  ackNo: { id: "ob:ack:no", title: "No, ask each time" },
  ackMiss: "Tap *Yes, accept them* or *No, ask each time*.",

  /** W8a: the last step is done and the first card follows. */
  allSet: (name: string | null) => `You're all set${name ? `, *${name}*` : ""}. Here's your first job:`,
  /** W8b: the first cards, when the feed was still building at the end. */
  firstReady: "Your first jobs are ready. Here's one:",
  /** W8d: nothing fits yet. */
  nothingYet: (name: string | null) => `You're all set${name ? `, *${name}*` : ""}. No open job fits you well right now. New ones come here as soon as they're posted.`,
  /** Once, after the first card. */
  afterFirstCard: "New jobs come here as they're posted. Write *jobs* any time, or *app* to open Wingman on the web.",
  /** W8c: the last step is done and the feed is still building; the first card follows on feed_ready. */
  finding: (name: string | null) => `You're all set${name ? `, *${name}*` : ""}. I'm finding jobs that fit you now; they'll be here in a minute or two.`,
  reminder: "Still there? You're a few taps from your first jobs.",
  help: "I'm setting up your profile so I can apply for you. Answer the question above, or write *stop* to end.",
  signupsFull: "A lot of people are signing up right now. Please write *hi* again tomorrow and I'll set you up.",
  testReset: "Test account deleted. Write *hi* to start again.",
};

/** "A", "A and B", "A, B and C". */
function listWords(items: string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
