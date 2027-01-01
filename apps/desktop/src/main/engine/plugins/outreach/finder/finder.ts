import { randomUUID } from "node:crypto";
import { anthropic } from "@ai-sdk/anthropic";
import { google } from "@ai-sdk/google";
import { openai } from "@ai-sdk/openai";
import { openrouter } from "@openrouter/ai-sdk-provider";
import { generateText, Output, type ToolSet } from "ai";
import type { z } from "zod";
import type {
  AiProvider,
  LeadAddResult,
  LeadCandidate,
  LeadCandidateState,
  LeadSearch,
  LeadSearchDetail,
  LeadSearchInput,
  LeadSearchOptions,
  LeadSearchStatus,
} from "@growmos/shared";
import type { AgentStore } from "../../../agents";
import { providerOf, toStructuredError, toUserError, type AiService } from "../../../ai";
import { tx } from "../../../db";
import { UserError } from "../../../knowledge";
import { stripFences } from "../../../prompt";
import type { MailAccounts } from "../accounts";
import { cleanEmail, EMAIL_PATTERN, isBlocked, isOwnAddress, LIMITS, localMidnight, newSendTime, outreachActive, text, type OutreachContext } from "../common";
import type { Leads } from "../leads";
import { needsOwner, statusOf } from "../../../ai";
import { checkedUrl } from "../../../web/address";
import { Fetcher, isSkippedSite, MAX_PAGES, siteOf } from "../../../web/fetcher";
import { contactLinks, emailOnPage, phraseOnPage, readPage, type PageContent } from "../../../web/pageText";
import { companiesPrompt, companiesRules, companyList, contactPick, contactPrompt, contactRules, searchPrompt, searchRules, type Wanted } from "./prompts";
import type { WebAccess, WebTransport } from "../../../web/transport";

export const MAX_COUNT = 25;
export const DEFAULT_COUNT = 10;
export const DAILY_SEARCHES = 5;
/** One search call, one that lists the companies, and one per company. None is ever repeated. */
export const MAX_AI_CALLS = 2 + MAX_COUNT;
const PAGES_PER_COMPANY = 5;
const PAGE_CHARS = 6_000;
const ALL_PAGES_CHARS = 20_000;
const MAX_SOURCES = 40;
const FAILURES_BEFORE_STOP = 3;
const AI_TIMEOUT_MS = 120_000;
const SEARCH_TIMEOUT_MS = 180_000;
/** The most each call may write. Below 32,768, where Google's automatic continuation starts. */
const SEARCH_TOKENS = 16_000;
const LIST_TOKENS = 8_000;
const CONTACT_TOKENS = 4_000;
export const MAX_OUTPUT_TOKENS = SEARCH_TOKENS + LIST_TOKENS + MAX_COUNT * CONTACT_TOKENS;

const OFF = "Turn on the Outreach plugin first.";
export const NO_SEARCH =
  "This model can't search the web. Choose another: recent Claude, OpenAI, Google Gemini (2.0 or newer) and OpenRouter models can.";
const NO_SOURCES = "The search gave no sources to check. Try other words, or another model.";
const UNREADABLE = "This model couldn't read the results. Choose another model.";
const CLOSED = "GrowMos closed during this search. What was found so far is kept.";
const LIMIT_NOTE = "Not read: the search reached its limit.";
const UNCHECKED = "Couldn't check that this address can receive email.";
/** Anyone can have an address there, so it says nothing about the company. */
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com", "yahoo.com", "yahoo.co.uk", "ymail.com",
  "icloud.com", "me.com", "aol.com", "gmx.com", "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "web.de", "t-online.de", "proton.me", "protonmail.com",
  "btinternet.com", "mail.com", "zoho.com",
]);
export const COST_NOTE = "Your AI provider charges web searches extra.";

/** Mailboxes like info@ belong to a company, not to a person. */
const GENERAL = new Set([
  "info", "hello", "hi", "contact", "contactus", "office", "admin", "mail", "email", "team", "sales", "support", "help", "enquiries", "enquiry",
  "inquiries", "inquiry", "reception", "service", "welcome", "bookings", "booking", "appointments", "marketing", "general", "kontakt", "post",
]);

/** The web search of each provider, run by the provider itself, with the lowest limit it offers. */
function searchTool(provider: AiProvider): { tools: ToolSet; providerOptions?: Record<string, Record<string, number>> } {
  switch (provider) {
    case "anthropic":
      return { tools: { web_search: anthropic.tools.webSearch_20250305({ maxUses: 5 }) } as ToolSet };
    case "openai":
      return { tools: { web_search: openai.tools.webSearch({}) } as ToolSet, providerOptions: { openai: { maxToolCalls: 5 } } };
    case "google":
      return { tools: { google_search: google.tools.googleSearch({}) } as ToolSet };
    default:
      return { tools: { web_search: openrouter.tools.webSearch({ maxResults: 10 }) } as ToolSet };
  }
}

type SearchRow = {
  id: string;
  who: string;
  place: string;
  wishes: string;
  wanted: number;
  status: LeadSearchStatus;
  step: string;
  error: string | null;
  ai_calls: number;
  tokens_in: number;
  tokens_out: number;
  pages: number;
  seen: number;
  created_at: string;
  finished_at: string | null;
  found: number;
  ready: number;
};

type CandidateRow = {
  id: string;
  search_id: string;
  company: string;
  website: string;
  site: string;
  source_url: string;
  contact: string;
  role: string;
  email: string;
  general: number;
  proof_url: string;
  reason: string;
  led_to: string;
  mail_checked: number;
  state: LeadCandidateState;
  note: string;
  lead_id: string | null;
  /** The state before it was dismissed; empty when it was found as dismissed. */
  was: LeadCandidateState | "";
};

/** `key` is the host and path of its website: one site can hold several companies' pages. */
type Company = { name: string; website: string; host: string; key: string; source: string; ledTo: string };

/** Host (without "www.") and path. */
const pageKey = (url: URL) => siteOf(url.hostname) + url.pathname.replace(/\/+$/, "");

/** The hosts and page addresses a text names, as whole ones. */
function named(said: string): { hosts: Set<string>; pages: Set<string> } {
  const hosts = new Set<string>();
  const pages = new Set<string>();
  for (const token of said.split(/[\s"'<>()[\]{}|,;]+/)) {
    let from = 0;
    let to = token.length;
    while (from < to && !/[\p{L}\p{N}]/u.test(token[from]!)) from++;
    while (to > from && /[.:!?*_`-]/.test(token[to - 1]!)) to--;
    let word = token.slice(from, to);
    if (!word.includes(".")) continue;
    if (!word.includes("://")) word = `https://${word.slice(word.lastIndexOf("@") + 1)}`;
    try {
      const url = new URL(word);
      hosts.add(siteOf(url.hostname));
      pages.add(pageKey(url));
    } catch {
      /* not an address */
    }
  }
  return { hosts, pages };
}

/** A full stop with more after it, unless it belongs to a title or an initial ("Dr. Anna", "J. Berg"). */
const SENTENCE_END = /(?<!(?<!\p{L})(?:dr|prof|mr|mrs|ms|mx|st|sir|dipl|ing|mag|med|dent|jr|sr|\p{L}))\.\s/iu;

/** A person's name or role as written: short, and neither a sentence nor a number. */
function label(v: unknown): string {
  const s = text(v, 200).replace(/\s+/g, " ");
  return s.length > 80 || /[\p{N}!?;:\uFFFD]/u.test(s) || SENTENCE_END.test(s) ? "" : s;
}

/** Nothing from a page's words that could send the reader of an email somewhere. */
function plainReason(v: unknown): string {
  return text(v, 600)
    .replace(/\s+/g, " ")
    .replace(/\S*(?:@|:\/\/|www\.)\S*/gi, "")
    .replace(/(?<![\p{L}\p{N}-])(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24}(?:\/\S*)?/gu, "")
    .replace(/\+?\(?\d(?:[\s().\/-]{0,3}\d){6,}/g, "")
    .replace(/ {2,}/g, " ")
    .slice(0, 300)
    .trim();
}

/** No key, a bad key, no credit, or a model that can't do it: the search can't go on. */
class CannotSearch extends UserError {}
class Stopped extends Error {}

export type FinderOptions = WebAccess;

/**
 * Finds companies on the web and a published contact of each. It only fills a list for the owner: no lead is added
 * and nothing is sent. AI calls that read the web have no tools but the provider's own search, and code checks every
 * name and address against the page given as proof.
 */
export class Finder {
  private current: { id: string; controller: AbortController; done: Promise<void> } | null = null;
  private closing = false;

  constructor(
    private ctx: OutreachContext,
    private deps: { ai: AiService; agents: AgentStore },
    private leads: Leads,
    private accounts: MailAccounts,
    private options_: FinderOptions,
  ) {}

  // ── The owner's requests ──────────────────────────────────────────────

  options(): LeadSearchOptions {
    let reason: string | null = null;
    try {
      this.assertCanStart();
    } catch (err) {
      reason = err instanceof UserError ? err.message : "Searching isn't possible right now.";
    }
    return {
      available: reason === null,
      reason,
      running: this.runningId(),
      usedToday: this.usedToday(),
      dailyLimit: this.dailyLimit(),
      maxCount: MAX_COUNT,
      defaultCount: DEFAULT_COUNT,
      maxAiCalls: MAX_AI_CALLS,
      maxPages: MAX_PAGES,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      costNote: COST_NOTE,
    };
  }

  /** The input, tidied, or one sentence about what is wrong with it. */
  wanted(input: LeadSearchInput): Wanted {
    const line = (v: unknown, max: number) => text(v, max).replace(/\s+/g, " ");
    const who = line(input?.who, 300);
    const place = line(input?.where, 200);
    if (!who) throw new UserError("Say who you are looking for.");
    if (!place) throw new UserError("Say where to look.");
    const count = input?.count ?? DEFAULT_COUNT;
    if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) throw new UserError(`Choose between 1 and ${MAX_COUNT} companies.`);
    return { who, place, wishes: line(input?.wishes, 500), count };
  }

  /** Why no search can start now (throws). */
  assertCanStart(): void {
    this.assertOn();
    this.assertFree();
  }

  assertOn(): void {
    if (!outreachActive(this.ctx.db)) throw new UserError(OFF);
  }

  /** What may be different later: the AI key, a running search, today's limit. */
  assertFree(): void {
    this.deps.ai.assertReady();
    this.deps.ai.resolveModelId(this.agentModel());
    if (this.runningId()) throw new UserError("A search is already running.");
    const limit = this.dailyLimit();
    if (this.usedToday() >= limit) throw new UserError(`You've used today's ${limit} searches. Try again tomorrow.`);
  }

  /** Starts in the background and answers at once. */
  start(input: LeadSearchInput): LeadSearch {
    const w = this.wanted(input);
    this.assertCanStart();
    const id = randomUUID();
    this.ctx.db
      .prepare("INSERT INTO lead_searches (id, who, place, wishes, wanted, status, step, created_at) VALUES (?, ?, ?, ?, ?, 'running', 'Starting', ?)")
      .run(id, w.who, w.place, w.wishes, w.count, this.iso());
    // Later, so a caller's transaction (an approved card) is committed first; a rolled back one leaves no row to run.
    setImmediate(() => this.begin(id));
    this.ctx.changed();
    return this.view(this.requireRow(id));
  }

  stop(id: string): LeadSearch {
    this.requireRow(id);
    this.end(id, "stopped", null);
    if (this.current?.id === id) this.abortCurrent();
    return this.view(this.requireRow(id));
  }

  list(): LeadSearch[] {
    return this.rows("ORDER BY s.created_at DESC, s.rowid DESC LIMIT 100").map((r) => this.view(r));
  }

  /** Opening a finished search means it has been looked at. */
  get(id: string): LeadSearchDetail | null {
    let row = this.row(id);
    if (!row) return null;
    if (row.status !== "running" && !row.seen) {
      this.ctx.db.prepare("UPDATE lead_searches SET seen = 1 WHERE id = ?").run(id);
      row = this.row(id)!;
      this.ctx.changed();
    }
    return { ...this.view(row), candidates: this.candidates(id) };
  }

  candidates(searchId: string): LeadCandidate[] {
    const rows = this.ctx.db.prepare("SELECT * FROM lead_candidates WHERE search_id = ? ORDER BY rowid").all(searchId) as CandidateRow[];
    return rows.map((r) => this.candidateView(r));
  }

  candidate(id: string): LeadCandidate | null {
    const row = this.candidateRow(id);
    return row ? this.candidateView(row) : null;
  }

  unseen(): number {
    return (this.ctx.db.prepare("SELECT count(*) AS n FROM lead_searches WHERE status != 'running' AND seen = 0").get() as { n: number }).n;
  }

  dismiss(searchId: string, candidateIds: string[]): LeadSearchDetail {
    this.requireRow(searchId);
    const update = this.ctx.db.prepare(
      "UPDATE lead_candidates SET was = state, state = 'dismissed' WHERE id = ? AND search_id = ? AND state NOT IN ('added', 'dismissed')",
    );
    for (const id of list(candidateIds)) update.run(String(id), searchId);
    this.ctx.changed();
    return this.get(searchId)!;
  }

  /**
   * Takes a dismissal back. The same address and website are no longer dismissed in other searches either, or the next
   * search would still leave them out.
   */
  restore(searchId: string, candidateIds: string[]): LeadSearchDetail {
    this.requireRow(searchId);
    const { db } = this.ctx;
    // Found as dismissed: its mail domain was never checked, so that happens when it is added.
    const back = db.prepare(
      `UPDATE lead_candidates SET state = CASE was WHEN '' THEN 'ready' ELSE was END, mail_checked = CASE was WHEN '' THEN 0 ELSE mail_checked END,
         note = CASE was WHEN '' THEN trim(? || ' ' || note) ELSE note END, was = ''
       WHERE id = ? AND state = 'dismissed'`,
    );
    const same = db.prepare(
      `SELECT id FROM lead_candidates WHERE state = 'dismissed'
         AND (id = @id OR (email != '' AND email = @email) OR site IN (@site, @ledTo) OR (led_to != '' AND led_to IN (@site, @ledTo)))`,
    );
    tx(db, () => {
      for (const id of new Set(list(candidateIds).map(String))) {
        const row = this.candidateRow(id);
        if (row?.search_id !== searchId || row.state !== "dismissed") continue;
        for (const r of same.all({ id, email: row.email, site: row.site, ledTo: row.led_to || row.site }) as { id: string }[]) back.run(UNCHECKED, r.id);
      }
    });
    this.ctx.changed();
    return this.get(searchId)!;
  }

  /** Asks again about a mail domain that couldn't be checked. */
  async recheckMail(candidateId: string): Promise<void> {
    const row = this.candidateRow(candidateId);
    if (!row || row.mail_checked || row.state !== "ready") return;
    const ok = await this.mailDomain(row.email);
    if (ok === null) return;
    this.ctx.db
      .prepare("UPDATE lead_candidates SET mail_checked = 1, state = ?, note = ? WHERE id = ? AND state = 'ready'")
      .run(ok ? "ready" : "domain_bad", row.note.replace(UNCHECKED, "").trim(), row.id);
    this.ctx.changed();
  }

  private mailDomain(email: string): Promise<boolean | null> {
    return this.options_.web.mailDomain(email.split("@")[1]!).catch(() => null);
  }

  /** The owner's choice becomes leads, through the same checks as every other way of adding one. Sends nothing. */
  async add(searchId: string, candidateIds: string[], options: { sendAt?: string; accountId?: string } = {}): Promise<LeadAddResult> {
    this.requireRow(searchId);
    for (const id of new Set(list(candidateIds).map(String))) {
      if (this.candidateRow(id)?.search_id === searchId) await this.recheckMail(id);
    }
    this.assertOn();
    const sendAt = options.sendAt ? newSendTime(options.sendAt, this.ctx.now()).toISOString() : undefined;
    if (options.accountId && !this.accounts.row(options.accountId)) throw new UserError("That mail account isn't connected.");
    const result: LeadAddResult = { added: 0, skipped: [] };
    const added: string[] = [];
    tx(this.ctx.db, () => {
      for (const id of new Set(list(candidateIds).map(String))) {
        const c = this.candidate(id);
        try {
          if (!c || this.candidateRow(id)!.search_id !== searchId) throw new UserError("That result no longer exists.");
          added.push(this.addOne(c, { sendAt, accountId: options.accountId, createdBy: "finder" }));
        } catch (err) {
          if (!(err instanceof UserError)) throw err;
          result.skipped.push({ id, company: c?.company ?? "", reason: err.message });
        }
      }
    });
    result.added = added.length;
    for (const id of added) this.leads.needsEmail(id);
    if (added.length) this.ctx.changed();
    return result;
  }

  /** The words about them that a lead from this result starts with. */
  describe(c: LeadCandidate): string {
    return [
      c.reason ? `Why they fit (AI's words): ${c.reason}` : "",
      c.role ? `Role: ${c.role}` : "",
      `Company: ${c.company} (${c.website})`,
      c.sourceUrl ? `Found through: ${c.sourceUrl}` : "",
      c.proofUrl ? `Address published on: ${c.proofUrl}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** One result becomes one lead (inside the caller's transaction); returns the lead's id. */
  addOne(c: LeadCandidate, how: { sendAt?: string; accountId?: string; createdBy: string; attachments?: string[] }): string {
    if (c.state !== "ready") throw new UserError(STATE_REASON[c.state]);
    if (isOwnAddress(this.ctx.db, c.email)) throw new UserError("This is your own address.");
    if (!c.mailChecked) throw new UserError(`${UNCHECKED} Try again later.`);
    const leadId = this.leads.insert({
      email: c.email,
      name: c.contact,
      company: c.company,
      description: this.describe(c).slice(0, LIMITS.description),
      sendAt: how.sendAt,
      accountId: how.accountId,
      attachments: how.attachments,
      sourceUrl: c.proofUrl ?? undefined,
      emailVerified: true,
      createdBy: how.createdBy,
    });
    this.markAdded(c.id, leadId);
    return leadId;
  }

  markAdded(candidateId: string, leadId: string) {
    this.ctx.db.prepare("UPDATE lead_candidates SET state = 'added', lead_id = ? WHERE id = ?").run(leadId, candidateId);
  }

  // ── Start, stop ───────────────────────────────────────────────────────

  /** At start-up: a search that was running when the app closed is over; what it found stays. */
  recover() {
    this.closing = false;
    const rows = this.ctx.db.prepare("SELECT id FROM lead_searches WHERE status = 'running'").all() as { id: string }[];
    for (const r of rows) if (this.current?.id !== r.id) this.end(r.id, "stopped", CLOSED);
  }

  /** Outreach was turned off. */
  halt() {
    const id = this.runningId();
    if (id) this.end(id, "stopped", null);
    this.abortCurrent();
  }

  shutdown() {
    this.closing = true;
    const id = this.runningId();
    if (id) this.end(id, "stopped", CLOSED);
    this.abortCurrent();
  }

  /** Resolves when nothing is running (tests). */
  async idle(): Promise<void> {
    await new Promise((r) => setImmediate(r));
    await this.current?.done;
  }

  private abortCurrent() {
    this.current?.controller.abort();
    this.current = null;
  }

  /** Only a running search ends, once. */
  private end(id: string, status: LeadSearchStatus, error: string | null) {
    const n = this.ctx.db
      .prepare("UPDATE lead_searches SET status = ?, error = ?, step = '', seen = 0, finished_at = ? WHERE id = ? AND status = 'running'")
      .run(status, error, this.iso(), id).changes;
    if (n) this.ctx.changed();
  }

  private begin(id: string) {
    const row = this.row(id);
    if (this.closing || !row || row.status !== "running" || this.current) return;
    const controller = new AbortController();
    const job = { id, controller, done: Promise.resolve() };
    this.current = job;
    job.done = this.run(row, controller.signal)
      .then(() => this.end(id, "done", this.requireRow(id).error))
      .catch((err) => {
        if (controller.signal.aborted) return;
        // Outreach was turned off under it: never left "running".
        if (err instanceof Stopped) return this.end(id, "stopped", null);
        if (!(err instanceof UserError)) console.error("[finder] search failed", err instanceof Error ? err.name : "");
        this.end(id, "failed", err instanceof UserError ? err.message : "The search didn't work. Try again.");
      })
      .finally(() => {
        if (this.current === job) this.current = null;
        this.ctx.changed();
      });
  }

  // ── The search ────────────────────────────────────────────────────────

  private async run(row: SearchRow, signal: AbortSignal) {
    const w: Wanted = { who: row.who, place: row.place, wishes: row.wishes, count: row.wanted };
    const check = () => {
      if (signal.aborted || !outreachActive(this.ctx.db)) throw new Stopped();
    };
    check();
    this.step(row.id, "Searching the web");
    const found = await this.search(row.id, w, signal);
    check();
    this.step(row.id, "Listing companies");
    const companies = await this.companies(row.id, w, found, signal);
    check();
    if (!companies.length) {
      this.ctx.db.prepare("UPDATE lead_searches SET error = ? WHERE id = ?").run("No company with its own website and a source was found.", row.id);
      return;
    }
    const fetcher = new Fetcher({
      transport: this.options_.web,
      signal,
      pauseMs: this.options_.pauseMs,
      interfaces: this.options_.interfaces,
    });
    // Shared out, so the last companies are read too.
    const perCompany = Math.max(1, Math.min(PAGES_PER_COMPANY, Math.floor(MAX_PAGES / companies.length)));
    let failures = 0;
    /** Websites that already stand for a company, and the ones the owner doesn't want. */
    const taken = new Set([...companies.map((c) => c.key), ...this.dismissedSites()]);
    for (const [i, company] of companies.entries()) {
      this.step(row.id, `Reading ${company.name} (${i + 1} of ${companies.length})`);
      const pages = await this.read(fetcher, company, perCompany, taken);
      check();
      this.ctx.db.prepare("UPDATE lead_searches SET pages = ? WHERE id = ?").run(fetcher.pages, row.id);
      // Led to a website that is listed or dismissed already.
      if (!pages) continue;
      if (!pages.length) {
        this.save(row.id, company, { state: "no_email", note: fetcher.limited ? LIMIT_NOTE : "Their website couldn't be read." });
        continue;
      }
      try {
        const result = await this.contact(row.id, w, company, pages, signal);
        check();
        this.save(row.id, company, result);
        failures = 0;
      } catch (err) {
        check();
        if (err instanceof CannotSearch || err instanceof Stopped) throw err;
        this.save(row.id, company, { state: "no_email", note: "Their pages couldn't be read by the AI." });
        if (++failures >= FAILURES_BEFORE_STOP) throw err;
      }
    }
  }

  private async search(searchId: string, w: Wanted, signal: AbortSignal) {
    const out = await this.ask(searchId, signal, SEARCH_TIMEOUT_MS, true, (model, abortSignal, provider) => {
      const { tools, providerOptions } = searchTool(provider);
      const prompt = searchPrompt(w);
      return generateText({ model, instructions: searchRules, prompt, tools, providerOptions, maxOutputTokens: SEARCH_TOKENS, maxRetries: 0, abortSignal });
    });
    // A provider package that leaves the search tool out only warns about it.
    if ((out.warnings ?? []).some((x) => x.type === "unsupported" && /search|provider/i.test(x.feature))) throw new CannotSearch(NO_SEARCH);
    const sources: { url: string; title: string }[] = [];
    for (const s of out.sources ?? []) {
      if (s.sourceType !== "url" || s.url.length > 500 || !checkedUrl(s.url) || sources.some((x) => x.url === s.url)) continue;
      sources.push({ url: s.url, title: stripFences((s.title ?? "").slice(0, 200).replace(/\s+/g, " ")) });
      if (sources.length >= MAX_SOURCES) break;
    }
    if (!sources.length) throw new UserError(NO_SOURCES);
    return { answer: out.text.slice(0, 20_000), sources };
  }

  private async companies(searchId: string, w: Wanted, found: { answer: string; sources: { url: string; title: string }[] }, signal: AbortSignal) {
    const numbered = found.sources.map((s, i) => `${i + 1}. ${s.title} ${s.url}`).join("\n");
    const prompt = companiesPrompt(w, stripFences(found.answer), stripFences(numbered));
    const output = await this.structured(searchId, signal, companyList, companiesRules, prompt, LIST_TOKENS);
    // What the search itself said: a website has to appear there, not only in the list made from it.
    const said = named(`${found.answer}\n${found.sources.map((s) => `${s.title} ${s.url}`).join("\n")}`);
    const dismissed = this.dismissedSites();
    const companies: Company[] = [];
    for (const c of output.companies) {
      const name = text(c.name, LIMITS.company).replace(/\s+/g, " ");
      const written = text(c.website, 500);
      const url = checkedUrl(/^https?:\/\//i.test(written) ? written : `https://${written}`);
      const source = Number.isInteger(c.source) ? found.sources[c.source - 1] : undefined;
      if (!name || !url || !source) continue;
      const host = siteOf(url.hostname);
      // The page itself when the search named it, otherwise the home page.
      const website = said.pages.has(pageKey(url)) ? url.origin + url.pathname : url.origin + "/";
      const key = pageKey(new URL(website));
      if (isSkippedSite(url.hostname) || !said.hosts.has(host) || dismissed.has(key) || companies.some((x) => x.key === key)) continue;
      companies.push({ name, website, host, key, source: source.url, ledTo: "" });
      if (companies.length >= w.count) break;
    }
    return companies;
  }

  private dismissedSites(): Set<string> {
    const rows = this.ctx.db.prepare("SELECT site, led_to FROM lead_candidates WHERE state = 'dismissed'").all() as { site: string; led_to: string }[];
    return new Set(rows.flatMap((r) => [r.site, r.led_to]).filter(Boolean));
  }

  /**
   * The company's page and the pages that look like contact, team, imprint or about pages. Null when it leads to a
   * website that is taken.
   */
  private async read(fetcher: Fetcher, company: Company, limit: number, taken: Set<string>): Promise<PageContent[] | null> {
    let first = await fetcher.page(company.website);
    // Some sites only answer without encryption.
    if (!first && company.website.startsWith("https:")) first = await fetcher.page(company.website.replace(/^https:/, "http:"));
    if (!first) return [];
    const url = new URL(first.url);
    const site = siteOf(url.hostname);
    if (site !== company.host) {
      const key = pageKey(url);
      if (taken.has(key) || taken.has(site)) return null;
      taken.add(key);
      company.ledTo = key;
    }
    const pages = [readPage(first.url, first.type, first.body)];
    for (const link of contactLinks(pages[0]!, site)) {
      if (pages.length >= limit) break;
      const page = await fetcher.page(link, site);
      if (page && !pages.some((p) => p.url === page.url)) pages.push(readPage(page.url, page.type, page.body));
    }
    // Contact pages first: the AI sees only so much.
    return [...pages.slice(1), pages[0]!];
  }

  /** Who to write to, as far as the pages prove it. */
  private async contact(searchId: string, w: Wanted, company: Company, pages: PageContent[], signal: AbortSignal): Promise<Partial<CandidateRow>> {
    let room = ALL_PAGES_CHARS;
    const blocks: string[] = [];
    for (const [i, page] of pages.entries()) {
      // Cut first, then cleaned.
      const part = stripFences(page.text.slice(0, Math.max(0, Math.min(PAGE_CHARS, room))));
      room -= part.length;
      blocks.push(`<web-page number="${i + 1}">\n${part}\n</web-page>`);
    }
    const prompt = contactPrompt(w, stripFences(company.name), blocks.join("\n\n"));
    const pick = await this.structured(searchId, signal, contactPick, contactRules, prompt, CONTACT_TOKENS);
    const reason = plainReason(pick.reason);
    const email = cleanEmail(pick.email);
    const claimed = typeof pick.page === "number" ? pages[pick.page - 1] : undefined;
    const proof = EMAIL_PATTERN.test(email) ? [claimed, ...pages].find((p) => p && emailOnPage(p, email)) : undefined;
    if (!proof) return { state: "no_email", reason };

    const name = label(pick.person);
    const contact = name && phraseOnPage(proof, name) ? name : "";
    const role = label(pick.role);
    const domain = email.split("@")[1]!;
    const hosts = [company.host, company.ledTo.split("/")[0]!].filter(Boolean);
    const theirs = hosts.some((h) => domain === h || domain.endsWith(`.${h}`) || h.endsWith(`.${domain}`));
    const notes = theirs || FREE_MAIL.has(domain) ? [] : [`Other domain: ${domain}.`];
    const out: Partial<CandidateRow> = {
      email,
      contact,
      role: contact && role && phraseOnPage(proof, role) ? role : "",
      general: GENERAL.has(email.split("@")[0]!.replace(/[._-]/g, "")) ? 1 : 0,
      proof_url: proof.url,
      reason,
      note: notes.join(" "),
    };
    const listed = this.ctx.db.prepare("SELECT company FROM lead_candidates WHERE search_id = ? AND email = ? ORDER BY rowid").get(searchId, email) as
      | { company: string }
      | undefined;
    if (listed) return { ...out, state: "duplicate", note: [`Same address as ${listed.company}.`, ...notes].join(" ") };
    if (isOwnAddress(this.ctx.db, email)) return { ...out, state: "blocked", note: "This is your own address." };
    if (isBlocked(this.ctx.db, email)) return { ...out, state: "blocked" };
    if (this.leads.lastStatus(email)) return { ...out, state: "already_lead" };
    if (this.ctx.db.prepare("SELECT 1 FROM lead_candidates WHERE email = ? AND state = 'dismissed'").get(email)) return { ...out, state: "dismissed" };
    const ok = await this.mailDomain(email);
    if (ok === null) return { ...out, state: "ready", mail_checked: 0, note: [UNCHECKED, ...notes].join(" ") };
    return { ...out, state: ok ? "ready" : "domain_bad" };
  }

  private save(searchId: string, company: Company, c: Partial<CandidateRow>) {
    const leads = company.ledTo ? `Their website leads to ${company.ledTo}.` : "";
    this.ctx.db
      .prepare(
        `INSERT INTO lead_candidates (id, search_id, company, website, site, source_url, contact, role, email, general, proof_url, reason, state, note,
           led_to, mail_checked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(), searchId, company.name, company.website, company.key, company.source, c.contact ?? "", c.role ?? "", c.email ?? "",
        c.general ?? 0, c.proof_url ?? "", c.reason ?? "", c.state!, [leads, c.note].filter(Boolean).join(" "), company.ledTo, c.mail_checked ?? 1,
      );
    this.ctx.changed();
  }

  // ── AI calls ──────────────────────────────────────────────────────────

  /** One call: counted before it is made, never repeated. */
  private async ask<T extends { usage: { inputTokens?: number; outputTokens?: number } }>(
    searchId: string,
    signal: AbortSignal,
    timeoutMs: number,
    searching: boolean,
    call: (model: ReturnType<AiService["getModel"]>, signal: AbortSignal, provider: AiProvider) => PromiseLike<T>,
  ): Promise<T> {
    const { ai } = this.deps;
    let modelId: string;
    let model: ReturnType<AiService["getModel"]>;
    try {
      ai.assertReady();
      modelId = ai.resolveModelId(this.agentModel());
      model = ai.getModel(modelId);
    } catch (err) {
      throw err instanceof UserError ? new CannotSearch(err.message) : err;
    }
    const counted = this.ctx.db.prepare("UPDATE lead_searches SET ai_calls = ai_calls + 1 WHERE id = ? AND ai_calls < ?").run(searchId, MAX_AI_CALLS);
    if (counted.changes !== 1) throw new CannotSearch("This search reached its limit of AI calls.");
    const provider = providerOf(modelId);
    try {
      const result = await call(model, AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), provider);
      this.ctx.db
        .prepare("UPDATE lead_searches SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE id = ?")
        .run(result.usage.inputTokens ?? 0, result.usage.outputTokens ?? 0, searchId);
      return result;
    } catch (err) {
      if (signal.aborted) throw new Stopped();
      if (needsOwner(err) || statusOf(err) === 403) throw new CannotSearch(toUserError(err, provider).message);
      if (searching && cantSearch(err)) throw new CannotSearch(NO_SEARCH);
      throw toStructuredError(err, provider, UNREADABLE);
    }
  }

  /** A call with a fixed shape of answer and no tools at all. */
  private async structured<T extends z.ZodType>(
    searchId: string,
    signal: AbortSignal,
    schema: T,
    instructions: string,
    prompt: string,
    maxOutputTokens: number,
  ) {
    const result = await this.ask(searchId, signal, AI_TIMEOUT_MS, false, async (model, abortSignal) => {
      const r = await generateText({ model, instructions, prompt, output: Output.object({ schema }), maxOutputTokens, maxRetries: 0, abortSignal });
      return { usage: r.usage, output: r.output as z.infer<T> };
    });
    return result.output;
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  private agentModel(): string | null {
    const link = this.ctx.db.prepare("SELECT agent_id FROM plugin_agents WHERE plugin_id = 'outreach'").get() as { agent_id: string } | undefined;
    return link ? this.deps.agents.require(link.agent_id).card.model : null;
  }

  private dailyLimit(): number {
    const row = this.ctx.db.prepare("SELECT value FROM meta WHERE key = 'finder_daily_limit'").get() as { value: string } | undefined;
    const n = Number(row?.value);
    return row && Number.isInteger(n) && n >= 0 ? n : DAILY_SEARCHES;
  }

  private usedToday(): number {
    const since = localMidnight(this.ctx.now()).toISOString();
    // A search dated ahead (the clock was moved) doesn't count.
    const counted = this.ctx.db.prepare("SELECT count(*) AS n FROM lead_searches WHERE created_at >= ? AND created_at <= ?").get(since, this.iso());
    return (counted as { n: number }).n;
  }

  private runningId(): string | null {
    const row = this.ctx.db.prepare("SELECT id FROM lead_searches WHERE status = 'running'").get() as { id: string } | undefined;
    return row?.id ?? null;
  }

  private step(id: string, step: string) {
    this.ctx.db.prepare("UPDATE lead_searches SET step = ? WHERE id = ? AND status = 'running'").run(step.slice(0, 200), id);
    this.ctx.changed();
  }

  private rows(rest: string, ...args: string[]): SearchRow[] {
    return this.ctx.db
      .prepare(
        `SELECT s.*, (SELECT count(*) FROM lead_candidates c WHERE c.search_id = s.id) AS found,
           (SELECT count(*) FROM lead_candidates c WHERE c.search_id = s.id AND c.state = 'ready') AS ready
         FROM lead_searches s ${rest}`,
      )
      .all(...args) as SearchRow[];
  }

  private row(id: string): SearchRow | undefined {
    return this.rows("WHERE s.id = ?", String(id))[0];
  }

  private requireRow(id: string): SearchRow {
    const row = this.row(id);
    if (!row) throw new UserError("That search no longer exists.");
    return row;
  }

  private candidateRow(id: string): CandidateRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM lead_candidates WHERE id = ?").get(id) as CandidateRow | undefined;
  }

  private view(r: SearchRow): LeadSearch {
    return {
      id: r.id,
      who: r.who,
      where: r.place,
      wishes: r.wishes,
      count: r.wanted,
      status: r.status,
      step: r.step,
      error: r.error,
      found: r.found,
      ready: r.ready,
      aiCalls: r.ai_calls,
      tokensIn: r.tokens_in,
      tokensOut: r.tokens_out,
      pages: r.pages,
      seen: r.seen === 1,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    };
  }

  private candidateView(r: CandidateRow): LeadCandidate {
    // Things may have changed since it was found.
    let state = r.state;
    if (state === "ready" && isBlocked(this.ctx.db, r.email)) state = "blocked";
    else if (state === "ready" && this.leads.lastStatus(r.email)) state = "already_lead";
    const link = (u: string) => (u ? (checkedUrl(u) ? u : null) : null);
    return {
      id: r.id,
      searchId: r.search_id,
      company: r.company,
      website: link(r.website),
      sourceUrl: link(r.source_url),
      contact: r.contact,
      role: r.role,
      email: r.email,
      generalAddress: r.general === 1,
      proofUrl: link(r.proof_url),
      reason: r.reason,
      mailChecked: r.mail_checked === 1,
      state,
      note: r.note,
      leadId: r.lead_id,
    };
  }

  private iso() {
    return this.ctx.now().toISOString();
  }
}

export const STATE_REASON: Record<LeadCandidateState, string> = {
  ready: "",
  no_email: "No public email.",
  domain_bad: "That address can't receive email.",
  already_lead: "Already a lead.",
  blocked: "Won't contact: blocked or your own address.",
  duplicate: "Same address as another result.",
  added: "Already added.",
  dismissed: "You dismissed this one.",
};

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The provider refused the request because of the search tool. */
function cantSearch(err: unknown): boolean {
  let message = "";
  for (let e: any = err, depth = 0; e && depth < 5; e = e.lastError ?? e.cause, depth++) message += ` ${e.message ?? ""} ${e.responseBody ?? ""}`;
  return [400, 404, 422].includes(statusOf(err) ?? 0) && /web.?search|google.?search|grounding|tool/i.test(message);
}
