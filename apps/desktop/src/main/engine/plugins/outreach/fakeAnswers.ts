import { addFakeAnswers, usage, type FakeCall } from "../../fakeModel";

/** Outreach's part of the test AI (GROWMOS_FAKE_AI=1, tests). Importing its markers adds the answers. */

/** Reading a lead's reply, and writing an email. */
export const TASK_CLASSIFY = "[task: classify-reply]";
export const TASK_EMAIL = "[task: write-email]";
/** The chat beside a new email. */
export const TASK_COMPOSE = "[task: compose-email]";
/** What a template needs for one lead, and drafting a template. */
export const TASK_FILL = "[task: fill-template]";
export const TASK_DRAFT_TEMPLATE = "[task: draft-template]";
/** Lead finder: the web search, turning it into a list, and picking a contact from a company's pages. */
export const TASK_SEARCH = "[task: search-companies]";
export const TASK_COMPANIES = "[task: list-companies]";
export const TASK_CONTACT = "[task: pick-contact]";
addFakeAnswers({
  generate: (system, lastUser) => {
    if (system.includes(TASK_SEARCH)) return { result: fakeSearch(system, lastUser) };
    if (system.includes(TASK_COMPANIES)) return { out: fakeCompanies(lastUser) };
    if (system.includes(TASK_CONTACT)) return { out: fakeContact(lastUser) };
    if (system.includes(TASK_CLASSIFY)) return { out: fakeClassification(lastUser) };
    if (system.includes(TASK_FILL)) return { out: fakeFilling(lastUser) };
    if (system.includes(TASK_DRAFT_TEMPLATE)) return { out: fakeTemplate(lastUser) };
    if (system.includes(TASK_COMPOSE)) return { out: fakeCompose(system, lastUser) };
    if (system.includes(TASK_EMAIL)) return { out: fakeEmail(system, lastUser) };
    return undefined;
  },
  step: outreachStep,
});

const FOUND_COMPANIES = [
  ["Bright Smile Dental", "bright-smile"],
  ["Oak Dental", "oak-dental"],
  ["Quiet Dental", "quiet-dental"],
] as const;

/** A search answer with its sources, like a provider's own web search gives. */
function fakeSearch(system: string, prompt: string) {
  const text = FOUND_COMPANIES.map(([name, id]) => `${name} | https://${id}.example.test`).join("\n");
  return {
    content: [
      { type: "text" as const, text },
      ...FOUND_COMPANIES.map(([name, id]) => ({ type: "source" as const, sourceType: "url" as const, id, url: `https://directory.example.test/${id}`, title: name })),
    ],
    finishReason: { unified: "stop" as const, raw: "stop" },
    usage: usage(Math.ceil((system.length + prompt.length) / 4), Math.ceil(text.length / 4)),
    warnings: [],
  };
}

function fakeCompanies(prompt: string) {
  const answer = /<search-answer>\n([\s\S]*?)\n<\/search-answer>/.exec(prompt)?.[1] ?? "";
  const rows = answer.split("\n").map((line) => line.split(" | "));
  return { companies: rows.filter((r) => r.length === 2).map(([name, website], i) => ({ name, website, source: i + 1 })) };
}

/** A person's address before a general one; the name only from a "Contact: name, role" line of the same page. */
function fakeContact(prompt: string) {
  const found = [...prompt.matchAll(/<web-page number="(\d+)">\n([\s\S]*?)\n<\/web-page>/g)].flatMap(([, page, text]) =>
    [...text!.replaceAll(" [at] ", "@").matchAll(/[\w.+-]{1,64}@[\w-]{1,60}(?:\.[\w-]{1,60}){1,5}/g)].map((m) => ({ page: Number(page), text: text!, email: m[0] })),
  );
  const pick = found.find((f) => !/^(info|hello|office)@/.test(f.email)) ?? found[0];
  if (!pick) return { email: null, person: null, role: null, page: null, reason: "Fake reason: they match the request." };
  const person = /Contact: ([^,\n]{1,60}), ([A-Za-z ]{1,40})/.exec(pick.text);
  return { email: pick.email, person: person?.[1] ?? null, role: person?.[2]?.trim() ?? null, page: pick.page, reason: "Fake reason: they match the request." };
}

/** Decided from the reply's words. */
function fakeClassification(prompt: string) {
  const mail = /<their-mail>\n([\s\S]*?)\n<\/their-mail>/.exec(prompt)?.[1] ?? "";
  const has = (re: RegExp) => re.test(mail);
  const intent = has(/undeliverable|address not found/i)
    ? "bounce"
    : has(/out of (the )?office|automatic reply/i)
      ? "auto_reply"
      : has(/not interested|unsubscribe|stop emailing/i)
        ? "not_interested"
        : has(/\b(meet|meeting|call)\b/i)
          ? "meeting"
          : mail.includes("?")
            ? "question"
            : "other";
  return {
    intent,
    asked_to_stop: has(/unsubscribe|stop emailing/i),
    preferred_time: /\d{4}-\d\d-\d\d \d\d:\d\d/.exec(mail)?.[0].replace(" ", "T") ?? null,
    summary: `Fake summary: ${intent}.`,
  };
}

/** One word asks back; anything more writes the email. */
function fakeCompose(system: string, prompt: string) {
  const asked = [...prompt.matchAll(/^Owner: (.+)$/gm)].at(-1)?.[1]?.trim() ?? "";
  if (asked.split(/\s+/).length < 2) return { reply: "What should the email be about?", subject: null, body: null };
  const sender = /^Sender name: (.+)$/m.exec(system)?.[1] ?? "";
  const name = /^Name: (.+)$/m.exec(prompt)?.[1] ?? "";
  const subject = /<current-email>\nSubject: (.+)$/m.exec(prompt)?.[1] ?? "A quick question";
  const template = /<template>\nSubject: (.*)\n\n([\s\S]*?)\n<\/template>/.exec(prompt);
  if (template) {
    const missing = [...template[0].matchAll(/\[([^[\]\n]+)\]/g)].map((m) => m[1]);
    // Picking it asks for the gaps; whatever the owner writes next goes into them.
    if (asked.startsWith("Write it with ") && missing.length) return { reply: `Please tell me: ${missing.join(", ")}.`, subject: null, body: null };
    const fill = (s: string) =>
      s
        .replaceAll("{name}", name === "unknown" ? "there" : name)
        .replaceAll("{company}", "your company")
        .replaceAll("{personal line}", "I saw your work.")
        .replaceAll("{my name}", sender)
        .replace(/\[[^[\]\n]+\]/g, asked);
    return { reply: "Done, have a look.", subject: fill(template[1]), body: fill(template[2]) };
  }
  const body = [
    name && name !== "unknown" ? `Hi ${name.replace(/[[\]{}<>]/g, "")},` : "Hello,",
    `This is a fake email about: ${asked.replace(/[[\]{}<>]/g, "").slice(0, 120)}`,
    "Would a short call help?",
    sender,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { reply: "Done, have a look.", subject, body };
}

/** The personal line repeats what is known; a line with something missing just leaves it out. */
function fakeFilling(prompt: string) {
  const email = /<email>\n([\s\S]*?)\n<\/email>/.exec(prompt)?.[1] ?? "";
  const about = /^What the owner noted: (.*)$/m.exec(prompt)?.[1]?.replace(/[[\]{}<>]/g, "").trim().slice(0, 80) ?? "";
  const lines = /<lines>\n([\s\S]*?)\n<\/lines>/.exec(prompt)?.[1]?.split("\n") ?? [];
  return {
    personal_line: email.includes("{personal line}") && about ? `I read this about you: ${about}.` : "",
    lines: lines.map((l) => l.replace(/^\d+\. /, "").replace(/\s*\(missing [a-z ]+\)/g, "")),
  };
}

function fakeTemplate(prompt: string) {
  const wish = /<wish>\n([\s\S]*?)\n<\/wish>/.exec(prompt)?.[1]?.replace(/[[\]{}<>]/g, "").slice(0, 120) ?? "";
  return {
    name: "Fake template",
    subject: "A question for {company}",
    body: `Hi {name},\n\n{personal line}\n\nThis is a fake template about: ${wish}\n\nIt costs [your price]. Would a short call help?\n\n{my name}`,
  };
}

function fakeEmail(system: string, prompt: string) {
  const kind = /^Kind: (\w+)(?: (\d))?$/m.exec(system);
  const sender = /^Sender name: (.+)$/m.exec(system)?.[1] ?? "";
  const block = (tag: string) => new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(prompt)?.[1] ?? "";
  const clean = (s: string) => s.replace(/[[\]{}<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  const name = clean(/^Name: (.+)$/m.exec(block("lead-data"))?.[1] ?? "");
  const hello = name && name !== "unknown" ? `Hi ${name},` : "Hello,";
  const body =
    kind?.[1] === "rewrite"
      ? `Rewritten as asked: ${clean(/^The owner's instruction: (.+)$/m.exec(prompt)?.[1] ?? "")}`
      : kind?.[1] === "reply"
        ? `Thanks for your message. You wrote: "${clean(block("their-mail"))}". I will check and get back to you.`
        : kind?.[1] === "followup"
          ? `Just checking in, follow-up ${kind[2]}. Would a short example help?`
          : `${hello}\n\nThis is a fake first email. Would a short call help?`;
  return { subject: "A quick question", body: sender ? `${body}\n\n${sender}` : body };
}

/**
 * "add lead <email>" proposes a lead; "draft email to <email>" looks it up, then proposes an email;
 * "outreach numbers" reads the overview.
 */
function outreachStep(tools: string[], lastUser: string, results: { name: string; value: any }[]): FakeCall | null {
  if (!tools.includes("propose_add_leads")) return null;
  const email = (re: RegExp) => re.exec(lastUser)?.[1]?.replace(/[.,!?]+$/, "");
  const add = email(/\badd lead (\S+@\S+)/i);
  const draft = email(/\bdraft email to (\S+@\S+)/i);
  const search = /\bsearch new leads: (.+) in (.+?)[.!]?$/i.exec(lastUser);
  if (!results.length) {
    if (search) return { name: "search_new_leads", input: { who: search[1], where: search[2], count: null, wishes: null } };
    if (/\blead search results\b/i.test(lastUser)) return { name: "lead_search_results", input: { search_id: null, ready_only: null } };
    if (add) {
      const lead = { email: add, name: "Test Person", company: "Test Co", description: "Met at an event" };
      return { name: "propose_add_leads", input: { leads: [lead], candidate_ids: null, send_at: null, attachments: null, from_account: null } };
    }
    if (draft) return { name: "find_leads", input: { query: draft, status: null, limit: null } };
    if (/\boutreach numbers\b/i.test(lastUser)) return { name: "email_overview", input: {} };
  }
  if (draft && results.length === 1 && results[0].name === "find_leads") {
    const id = results[0].value?.data?.leads?.[0]?.id;
    if (id) return { name: "propose_email", input: { lead_id: id, subject: "Hello from the test", body: "Hi, this is a test email." } };
  }
  return null;
}
