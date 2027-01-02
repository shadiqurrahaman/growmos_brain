import { randomUUID } from "node:crypto";
import type { MailAccount, MailConnectInput, MailProviderId, MailSignInCode, MailSignInInput, MailSignInOptions } from "@growmos/shared";
import { hasCalendarScope, type Calendar, type CalendarFactory } from "./calendar/types";
import { tx } from "../../db";
import { UserError } from "../../knowledge";
import { LoginError } from "./mail/errors";
import type { TokenSet } from "./mail/oauth";
import type { DeviceSignIn } from "./mail/oauthMicrosoft";
import type { MailProvider } from "./mail/types";
import type { SecretStore } from "../../secrets";
import { cleanEmail, DEFAULT_DAILY_LIMITS, EMAIL_PATTERN, localMidnight, text, type OutreachContext } from "./common";

export type MailAuth = MailAccount["auth"];

export type AccountRow = {
  id: string;
  provider: MailProviderId;
  email: string;
  username: string | null;
  imap_host: string | null;
  imap_port: number | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_security: string | null;
  save_to_sent: number;
  daily_limit: number;
  is_default: number;
  status: "pending" | "ok" | "error";
  last_error: string | null;
  auth: MailAuth;
  sender_name: string;
  checked_at: string | null;
};

/** What a mailbox provider is built from: the password, or the sign-in tokens and where to keep new ones. */
export type MailAccountConfig = MailConnectInput & {
  id: string;
  auth?: MailAuth;
  tokens?: TokenSet;
  saveTokens?: (tokens: TokenSet) => Promise<void>;
};

/** Makes the provider of one account. Injected, so tests and test runs need no network. */
export type MailProviderFactory = (account: MailAccountConfig) => MailProvider;

/** "Sign in with ...". Missing (test runs, a build without client ids) = only the app password is offered. */
export type SignIns = {
  google?: { available(): boolean; signIn(options: { signal: AbortSignal; calendar?: boolean; loginHint?: string; onUrl?: (url: string) => void }): Promise<TokenSet> };
  microsoft?: { available(): boolean; start(options: { signal: AbortSignal; calendar?: boolean }): Promise<DeviceSignIn> };
};

export const RECONNECT = "Connect this mailbox again.";
const NAME_CHANGED = "Your sender name changed: check it before sending.";
const REMOVED = "The mailbox was removed: check it before sending.";
const secretName = (id: string) => `mail-${id}`;
/** One line, so a name can never add a header. */
const senderName = (v: unknown) => text(v, 1_000).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, " ").trim().slice(0, 100).trim();

const configOf = (r: AccountRow): MailAccountConfig => ({
  id: r.id,
  provider: r.provider,
  email: r.email,
  auth: r.auth,
  username: r.username ?? undefined,
  imapHost: r.imap_host ?? undefined,
  imapPort: r.imap_port ?? undefined,
  smtpHost: r.smtp_host ?? undefined,
  smtpPort: r.smtp_port ?? undefined,
  smtpSecurity: (r.smtp_security as MailConnectInput["smtpSecurity"]) ?? undefined,
});

/**
 * Connected mailboxes and their one open provider each. Passwords and tokens live only in the SecretStore
 * (never in the database).
 */
export class MailAccounts {
  /** A mailbox was connected or tested with success: there may be something to read or write. */
  onConnected: (id: string) => void = () => {};
  private open = new Map<string, { provider: MailProvider; live: boolean }>();
  private calendars = new Map<string, { calendar: Calendar; live: boolean }>();
  /** Secrets are written and removed one at a time. */
  private queued: Promise<unknown> = Promise.resolve();
  private signingIn: AbortController | null = null;

  constructor(
    private ctx: OutreachContext,
    private factory: MailProviderFactory,
    private secrets: SecretStore,
    private signIns: SignIns = {},
  ) {}

  row(id: string): AccountRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM mail_accounts WHERE id = ?").get(id) as AccountRow | undefined;
  }

  /** The default account, or the oldest working one. */
  defaultRow(): AccountRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM mail_accounts WHERE status = 'ok' ORDER BY is_default DESC, created_at LIMIT 1").get() as
      | AccountRow
      | undefined;
  }

  byEmail(email: string): AccountRow | undefined {
    return this.ctx.db.prepare("SELECT * FROM mail_accounts WHERE email = ? AND status = 'ok'").get(cleanEmail(email)) as AccountRow | undefined;
  }

  rows(): AccountRow[] {
    return this.ctx.db.prepare("SELECT * FROM mail_accounts ORDER BY created_at, rowid").all() as AccountRow[];
  }

  list(): MailAccount[] {
    return this.rows().map((r) => this.toAccount(r));
  }

  /**
   * Emails that count against today's limit: everything recorded as sent since local midnight, plus sends
   * of today whose outcome is still open.
   */
  sentToday(accountId: string): number {
    const since = localMidnight(this.ctx.now()).toISOString();
    const n = (sql: string) => (this.ctx.db.prepare(sql).get(accountId, since) as { n: number }).n;
    return (
      n("SELECT count(*) AS n FROM lead_messages WHERE account_id = ? AND direction = 'out' AND created_at >= ?") +
      // Notices to the owner are not part of a conversation, but they are mail that left.
      n("SELECT count(*) AS n FROM email_drafts WHERE account_id = ? AND to_owner = 1 AND status = 'sent' AND sent_at >= ?") +
      n("SELECT count(*) AS n FROM email_drafts WHERE account_id = ? AND status IN ('sending', 'unknown') AND attempted_at >= ?")
    );
  }

  setDefault(id: string): MailAccount[] {
    this.require(id);
    this.ctx.db.prepare("UPDATE mail_accounts SET is_default = (id = ?)").run(id);
    this.ctx.changed();
    return this.list();
  }

  setDailyLimit(id: string, limit: number): MailAccount[] {
    this.require(id);
    if (!Number.isInteger(limit) || limit < 0 || limit > 10_000) throw new UserError("Choose a daily limit between 0 and 10,000.");
    this.ctx.db.prepare("UPDATE mail_accounts SET daily_limit = ?, updated_at = ? WHERE id = ?").run(limit, this.iso(), id);
    this.ctx.changed();
    return this.list();
  }

  // ── Providers ─────────────────────────────────────────────────────────

  /** The one provider of this account, shared by sending, look-ups and the inbox. */
  provider(row: AccountRow): MailProvider {
    const open = this.open.get(row.id);
    if (open) return open.provider;
    const secret = this.secrets.get(secretName(row.id));
    const entry = { live: true } as { provider: MailProvider; live: boolean };
    const config = configOf(row);
    try {
      if (secret === null) throw new Error("no secret");
      if (row.auth === "password") config.password = secret;
      else {
        config.tokens = JSON.parse(secret) as TokenSet;
        // A provider that was replaced or removed must not write its old tokens back.
        config.saveTokens = (tokens) =>
          this.inTurn(async () => {
            if (entry.live) await this.secrets.set(secretName(row.id), JSON.stringify(tokens));
          });
      }
    } catch {
      this.loginFailed(row.id, RECONNECT);
      throw new LoginError(RECONNECT);
    }
    entry.provider = this.factory(config);
    this.open.set(row.id, entry);
    return entry.provider;
  }

  /** Whether this sign-in came with calendar permission. */
  hasCalendar(row: AccountRow): boolean {
    if (row.auth === "password") return false;
    try {
      return hasCalendarScope(row.auth, (JSON.parse(this.secrets.get(secretName(row.id)) ?? "") as TokenSet).scope ?? "");
    } catch {
      return false;
    }
  }

  /** The one calendar of a signed-in account; forgotten with its mailbox. */
  calendar(row: AccountRow, factory: CalendarFactory): Calendar {
    const open = this.calendars.get(row.id);
    if (open) return open.calendar;
    if (row.auth === "password") throw new LoginError("Sign in again to use the calendar.");
    const entry = { live: true } as { calendar: Calendar; live: boolean };
    let tokens: TokenSet;
    try {
      tokens = JSON.parse(this.secrets.get(secretName(row.id)) ?? "") as TokenSet;
    } catch {
      throw new LoginError("Sign in again to use the calendar.");
    }
    entry.calendar = factory({
      id: row.id,
      email: row.email,
      auth: row.auth,
      tokens,
      saveTokens: (next) =>
        this.inTurn(async () => {
          if (entry.live) await this.secrets.set(secretName(row.id), JSON.stringify(next));
        }),
    });
    this.calendars.set(row.id, entry);
    return entry.calendar;
  }

  private dropCalendar(id: string) {
    const open = this.calendars.get(id);
    if (open) open.live = false;
    this.calendars.delete(id);
  }

  /** False for a provider that was replaced or removed: what it says no longer counts. */
  isCurrent(id: string, provider: MailProvider): boolean {
    return this.open.get(id)?.provider === provider;
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queued.then(work);
    this.queued = run.catch(() => {});
    return run;
  }

  /** Forgets the open provider of an account. One that is sending is left to finish. */
  private drop(id: string) {
    this.dropCalendar(id);
    const open = this.open.get(id);
    if (!open) return;
    open.live = false;
    this.open.delete(id);
    if (!this.sending(id)) void open.provider.close().catch(() => {});
  }

  /** Closes every mailbox (quit, outreach off). */
  closeAll() {
    for (const open of this.open.values()) {
      open.live = false;
      void open.provider.close().catch(() => {});
    }
    this.open.clear();
    for (const id of [...this.calendars.keys()]) this.dropCalendar(id);
  }

  /** The mailbox refused the sign-in: nothing is read or sent from it until it is connected again. */
  loginFailed(id: string, message: string) {
    const n = this.ctx.db
      .prepare("UPDATE mail_accounts SET status = 'error', last_error = ?, updated_at = ? WHERE id = ? AND (status != 'error' OR last_error IS NOT ?)")
      .run(message, this.iso(), id, message).changes;
    if (n) this.ctx.changed();
  }

  /** At start-up: an account whose secret can't be read on this PC has to be connected again. */
  checkSecrets() {
    for (const r of this.rows()) if (this.secrets.get(secretName(r.id)) === null) this.loginFailed(r.id, RECONNECT);
  }

  // ── Connect ───────────────────────────────────────────────────────────

  /** Tries the mailbox first; only a working one is saved. Connecting the same address again updates it. */
  async connect(input: MailConnectInput): Promise<MailAccount> {
    const email = cleanEmail(input?.email);
    if (!EMAIL_PATTERN.test(email)) throw new UserError("Enter a valid email address.");
    if (!Object.hasOwn(DEFAULT_DAILY_LIMITS, input.provider)) throw new UserError("Choose a mail provider.");
    if (input.provider === "outlook" && this.signIns.microsoft) {
      throw new UserError(
        this.signIns.microsoft.available() ? "Use Sign in with Microsoft for this mailbox." : "Outlook mailboxes can't be connected in this copy of GrowMos.",
      );
    }
    if (input.smtpSecurity === "none") throw new UserError("A connection without encryption isn't allowed.");
    for (const port of [input.imapPort, input.smtpPort]) {
      if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65_536)) throw new UserError("Enter a valid port number.");
    }
    if (typeof input.password !== "string" || !input.password) throw new UserError("Enter the password.");
    const fields = {
      provider: input.provider,
      email,
      username: text(input.username, 320) || undefined,
      imapHost: text(input.imapHost, 255) || undefined,
      imapPort: input.imapPort,
      smtpHost: text(input.smtpHost, 255) || undefined,
      smtpPort: input.smtpPort,
      smtpSecurity: input.smtpSecurity,
    };
    await this.tryOut({ ...fields, id: this.idOf(email) ?? randomUUID(), auth: "password", password: input.password });
    return this.save(fields, "password", input.password, input.senderName);
  }

  signInOptions(): MailSignInOptions {
    return { google: Boolean(this.signIns.google?.available()), microsoft: Boolean(this.signIns.microsoft?.available()) };
  }

  /**
   * Sign in with Google or Microsoft, then save the mailbox the sign-in belongs to. One sign-in at a time.
   * `onCode`: Microsoft's code to type; `onLink`: the address of Google's page.
   */
  async signIn(input: MailSignInInput, onCode: (code: MailSignInCode) => void, onLink?: (url: string) => void): Promise<MailAccount> {
    const provider = input?.provider;
    if (provider !== "gmail" && provider !== "outlook") throw new UserError("Choose Google or Microsoft.");
    const options = this.signInOptions();
    if (!(provider === "gmail" ? options.google : options.microsoft)) throw new UserError("Signing in isn't set up in this copy of GrowMos.");
    this.signingIn?.abort();
    const controller = (this.signingIn = new AbortController());
    const { signal } = controller;
    const cancelled = () => {
      if (signal.aborted) throw new UserError("The sign-in was cancelled.");
    };
    const auth: MailAuth = provider === "gmail" ? "google" : "microsoft";
    const again = input.accountId ? this.require(input.accountId) : undefined;
    if (again && again.auth !== auth) throw new UserError("Connect that mailbox the way it was connected before.");
    // Signing in again must not lose a calendar permission: it is asked for when this mailbox, or all of its kind, had it.
    const same = again ? [again] : this.rows().filter((r) => r.auth === auth);
    const calendar = input.calendar === true || (same.length > 0 && same.every((r) => this.hasCalendar(r)));
    try {
      let tokens: TokenSet;
      if (provider === "gmail") tokens = await this.signIns.google!.signIn({ signal, calendar, loginHint: again?.email, onUrl: onLink });
      else {
        const device = await this.signIns.microsoft!.start({ signal, calendar });
        cancelled();
        onCode({ userCode: device.userCode, verificationUri: device.verificationUri });
        tokens = await device.done;
      }
      cancelled();
      const mailbox = this.factory({
        id: randomUUID(),
        provider,
        email: "",
        auth,
        tokens,
        saveTokens: async (next) => void (tokens = next),
      });
      let email: string;
      let name = input.senderName;
      try {
        email = cleanEmail(await mailbox.test());
        // A new mailbox starts with the name it already sends with; a name chosen here is never replaced.
        if (!senderName(name) && !this.rows().find((r) => r.email === email)?.sender_name) name = await mailbox.ownName?.().catch(() => "");
      } finally {
        await mailbox.close().catch(() => {});
      }
      cancelled();
      if (!EMAIL_PATTERN.test(email)) throw new UserError("The sign-in didn't give a mailbox address. Try another account.");
      if (again && email !== again.email) throw new UserError(`You signed in as ${email}. Sign in as ${again.email} to reconnect that mailbox.`);
      const known = this.rows().find((r) => r.email === email);
      if (known && this.hasCalendar(known) && !hasCalendarScope(auth, tokens.scope)) {
        throw new UserError("This mailbox is used for your calendar. Use Reconnect.");
      }
      return await this.save({ provider, email }, auth, JSON.stringify(tokens), name);
    } finally {
      if (this.signingIn === controller) this.signingIn = null;
    }
  }

  cancelSignIn() {
    this.signingIn?.abort();
  }

  async test(id: string): Promise<MailAccount> {
    const row = this.require(id);
    let provider: MailProvider | undefined;
    try {
      provider = this.provider(row);
      await provider.test();
      if (this.isCurrent(id, provider)) {
        this.ctx.db.prepare("UPDATE mail_accounts SET status = 'ok', last_error = NULL, updated_at = ? WHERE id = ?").run(this.iso(), id);
        this.onConnected(id);
      }
    } catch (err) {
      const why = err instanceof UserError ? err.message : "The mailbox couldn't be reached.";
      if (provider && this.isCurrent(id, provider)) {
        // Only a refused sign-in needs the owner; a network problem passes.
        if (err instanceof LoginError) this.loginFailed(id, why);
        else this.ctx.db.prepare("UPDATE mail_accounts SET last_error = ?, updated_at = ? WHERE id = ?").run(why, this.iso(), id);
      }
    }
    this.ctx.changed();
    return this.toAccount(this.require(id));
  }

  /** The name is part of what the owner approves: approved emails of this mailbox wait again. */
  setSenderName(id: string, name: string): MailAccount[] {
    this.require(id);
    const clean = senderName(name);
    if (!clean) throw new UserError("Enter the name to send with.");
    tx(this.ctx.db, () => this.applyName(id, clean));
    this.ctx.changed();
    return this.list();
  }

  /** Leads and history stay. Refused while it is sending or in doubt; its approved emails wait for approval again. */
  remove(id: string): Promise<MailAccount[]> {
    return this.inTurn(async () => {
      const row = this.require(id);
      tx(this.ctx.db, () => {
        if (this.sending(id)) throw new UserError("This mailbox is sending an email. Try again in a moment.");
        if (this.ctx.db.prepare("SELECT 1 FROM email_drafts WHERE account_id = ? AND status = 'unknown'").get(id)) {
          throw new UserError("Settle the email that may have been sent first.");
        }
        this.ctx.db
          .prepare(
            `UPDATE email_drafts SET status = 'pending', revision = revision + 1, approved_revision = NULL, message_id = NULL, error = ?, updated_at = ?
             WHERE account_id = ? AND status = 'approved'`,
          )
          .run(REMOVED, this.iso(), id);
        this.ctx.db.prepare("DELETE FROM incoming_retry WHERE account_id = ?").run(id);
        // Connecting the same address again gets the same id, so its leads and replies are found again.
        this.ctx.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`outreach_removed:${row.email}`, id);
        // Deleting the mailbox empties the emails' choice of it; the screens still have to say which one it was.
        this.ctx.db
          .prepare(
            `UPDATE email_drafts SET removed_account_id = ? WHERE account_id = ?
               OR (account_id IS NULL AND lead_id IN (SELECT id FROM leads WHERE account_id = ?))`,
          )
          .run(id, id, id);
        this.ctx.db.prepare("DELETE FROM mail_accounts WHERE id = ?").run(id);
        this.ensureDefault();
      });
      this.drop(id);
      this.secrets.delete(secretName(id));
      this.ctx.changed();
      return this.list();
    });
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private idOf(email: string): string | undefined {
    const found = this.ctx.db.prepare("SELECT id FROM mail_accounts WHERE email = ?").get(email) as { id: string } | undefined;
    return found?.id;
  }

  private sending(id: string): boolean {
    return Boolean(this.ctx.db.prepare("SELECT 1 FROM email_drafts WHERE account_id = ? AND status = 'sending'").get(id));
  }

  private async tryOut(config: MailAccountConfig) {
    const provider = this.factory(config);
    try {
      await provider.test();
    } finally {
      await provider.close().catch(() => {});
    }
  }

  /** One save at a time, so two connects of one address end as one account with one secret. */
  private save(
    fields: Omit<MailConnectInput, "password" | "senderName">,
    auth: MailAuth,
    secret: string,
    name: string | undefined,
  ): Promise<MailAccount> {
    return this.inTurn(async () => {
      const email = fields.email;
      const removedKey = `outreach_removed:${email}`;
      const removed = this.ctx.db.prepare("SELECT value FROM meta WHERE key = ?").get(removedKey) as { value: string } | undefined;
      const id = this.idOf(email) ?? removed?.value ?? randomUUID();
      // The old provider may still hold the old secret.
      this.drop(id);
      await this.secrets.set(secretName(id), secret);
      const at = this.iso();
      tx(this.ctx.db, () => {
        this.ctx.db
          .prepare(
            `INSERT INTO mail_accounts (id, provider, email, username, imap_host, imap_port, smtp_host, smtp_port, smtp_security,
               daily_limit, is_default, status, auth, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'ok', ?, ?, ?)
             ON CONFLICT(email) DO UPDATE SET provider = excluded.provider, username = excluded.username, imap_host = excluded.imap_host,
               imap_port = excluded.imap_port, smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port,
               smtp_security = excluded.smtp_security, auth = excluded.auth, status = 'ok', last_error = NULL, checked_at = NULL,
               updated_at = excluded.updated_at`,
          )
          .run(
            id,
            fields.provider,
            email,
            fields.username ?? null,
            fields.imapHost ?? null,
            fields.imapPort ?? null,
            fields.smtpHost ?? null,
            fields.smtpPort ?? null,
            fields.smtpSecurity ?? null,
            DEFAULT_DAILY_LIMITS[fields.provider],
            auth,
            at,
            at,
          );
        if (removed) {
          this.ctx.db
            .prepare("UPDATE leads SET account_id = ? WHERE account_id IS NULL AND id IN (SELECT lead_id FROM lead_messages WHERE account_id = ?)")
            .run(id, id);
          this.ctx.db.prepare("DELETE FROM meta WHERE key = ?").run(removedKey);
        }
        const clean = senderName(name);
        if (clean) this.applyName(id, clean);
        this.ensureDefault();
      });
      // A new sign-in may belong to an account that can make online meetings after all.
      this.ctx.db.prepare("DELETE FROM meta WHERE key = ?").run(`outreach_no_online:${id}`);
      this.ctx.changed();
      this.onConnected(id);
      return this.toAccount(this.require(id));
    });
  }

  /** The first account becomes the default. */
  private ensureDefault() {
    if (this.ctx.db.prepare("SELECT 1 FROM mail_accounts WHERE is_default = 1").get()) return;
    this.ctx.db.prepare("UPDATE mail_accounts SET is_default = 1 WHERE id = (SELECT id FROM mail_accounts ORDER BY created_at, rowid LIMIT 1)").run();
  }

  private applyName(id: string, name: string) {
    if (this.require(id).sender_name === name) return;
    const at = this.iso();
    this.ctx.db.prepare("UPDATE mail_accounts SET sender_name = ?, updated_at = ? WHERE id = ?").run(name, at, id);
    // The emails this mailbox would send: a new revision, so an approval given on an older screen is refused.
    const fallback = this.defaultRow()?.id ?? null;
    this.ctx.db
      .prepare(
        `UPDATE email_drafts SET revision = revision + 1, approved_revision = NULL, updated_at = ?,
           error = CASE WHEN status = 'approved' THEN ? ELSE error END,
           status = CASE WHEN status = 'approved' THEN 'pending' ELSE status END
         -- A meeting's skipped email can be sent after all: what was seen of it is old too.
         WHERE (status IN ('pending', 'approved', 'failed') OR (meeting_change_id IS NOT NULL AND status IN ('skipped', 'cancelled')))
           AND coalesce(account_id, (SELECT account_id FROM leads WHERE leads.id = email_drafts.lead_id), ?) = ?`,
      )
      .run(at, NAME_CHANGED, fallback, id);
  }

  private require(id: string): AccountRow {
    const row = this.row(id);
    if (!row) throw new UserError("That mail account no longer exists.");
    return row;
  }

  private iso() {
    return this.ctx.now().toISOString();
  }

  private toAccount(r: AccountRow): MailAccount {
    return {
      id: r.id,
      provider: r.provider,
      email: r.email,
      isDefault: r.is_default === 1,
      dailyLimit: r.daily_limit,
      sentToday: this.sentToday(r.id),
      status: r.status,
      error: r.last_error,
      auth: r.auth,
      senderName: r.sender_name,
      checkedAt: r.checked_at,
      calendar: this.hasCalendar(r),
      server:
        r.auth === "password"
          ? {
              username: r.username,
              imapHost: r.imap_host,
              imapPort: r.imap_port,
              smtpHost: r.smtp_host,
              smtpPort: r.smtp_port,
              smtpSecurity: r.smtp_security === "ssl" || r.smtp_security === "starttls" ? r.smtp_security : null,
            }
          : null,
    };
  }
}
