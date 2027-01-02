// Clicks through the meeting screens (settings, proposal, parts, lead drawer, booking, action card) with the built-in
// test AI, a mailbox and a calendar in memory. No network, no key, nothing leaves the PC.
// Run after `npm run build`: node e2e/meetings-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-meetings-"));
const mailFile = join(tmp, "inbox.json");
const calendarFile = join(tmp, "calendar.json");

const app = await electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
    GROWMOS_FAKE_MAIL_FILE: mailFile,
    GROWMOS_FAKE_SIGN_IN: "1",
    GROWMOS_FAKE_CALENDAR_FILE: calendarFile,
    GROWMOS_DATA_DIR: join(tmp, "data"),
    GROWMOS_FILES_DIR: join(tmp, "files"),
    ...(process.argv[3] ? { GROWMOS_MODEL_DIR: resolve(process.argv[3]) } : {}),
  },
});
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [width, height]);
  await page.setViewportSize({ width, height }).catch(() => {});
};
await size(1360, 860);
await page.waitForFunction(() => Boolean(window.growmos));

const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `);
  await fn();
  console.log("ok");
};
const g = (fn, arg) => page.evaluate(fn, arg);
const shot = async (name) => {
  // Toasts would cover the screen; drawers slide in.
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const until = async (check, message) => {
  const t0 = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - t0 > 20_000) throw new Error(`never: ${message}`);
    await page.waitForTimeout(100);
  }
};
const main = page.getByRole("main");
const menu = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: new RegExp(`^${name}`) });
/** A page of the base, or in the Outreach page: Leads, and "Settings" = its Meetings settings. */
const nav = async (name) => {
  if (name !== "Leads" && name !== "Settings") return menu(name).click();
  await menu("Outreach").click();
  await main.getByRole("tab", { name, exact: true }).click();
  if (name === "Settings") await main.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Meetings" }).click();
};
const reopen = async (name) => {
  await nav("Home");
  await nav(name);
};
const dialog = (name) => page.getByRole("dialog", { name });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
/** Opens the form and waits for the keyboard to arrive in it: typing before that could land in another field. */
const edit = async (scope) => {
  await press(scope, "Edit");
  await until(() => scope.evaluate((el) => el.contains(document.activeElement) && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)), "focus in the form");
};
const enabled = (locator) => until(() => locator.isEnabled(), "enabled");
const press = async (scope, name) => {
  await enabled(button(scope, name));
  await button(scope, name).click();
};
const card = (address) => page.getByRole("region", { name: `Meeting with ${address}`, exact: true });
const part = (address, label) => card(address).getByRole("group", { name: label, exact: true });
const emails = () => main.getByRole("region", { name: "Emails", exact: true });
const sql = (run) => {
  const db = new DatabaseSync(join(tmp, "data", "growmos.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return run(db);
  } finally {
    db.close();
  }
};
const toast = (text) => page.locator(".fui-Toast", { hasText: text }).last();
const look = (text) => toast(text).locator(".fui-ToastTitle__media").evaluate((el) => getComputedStyle(el).color);
const events = () => JSON.parse(readFileSync(calendarFile, "utf8"));

/** A weekday at least three days ahead, inside the default working hours. */
const weekday = (skip, hour) => {
  const d = new Date();
  let left = 3 + skip;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) left--;
  }
  d.setHours(hour, 0, 0, 0);
  const two = (n) => String(n).padStart(2, "0");
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return {
    at: d.toISOString(),
    local: `${day}T${two(hour)}:00`,
    text: `${day} ${two(hour)}:00`,
    shown: `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })} ${two(hour)}:00`,
  };
};

const leadId = async (address) => (await g(() => window.growmos.leads.list({ perPage: 100 }))).leads.find((l) => l.email === address).id;
const changesOf = async (address) => (await g((id) => window.growmos.meetings.list({ leadId: id }), await leadId(address))).changes;
const latest = async (address) => (await changesOf(address))[0];
const parts = async (address) => Object.values((await latest(address)).parts).map((p) => p.state);
const allDone = (address) => until(async () => (await parts(address)).every((s) => s === "done" || s === "none"), `${address} done`);
/** A lead whose first email went out. */
const newLead = async (address, name) => {
  const id = (await g((x) => window.growmos.leads.add(x), { email: address, name, description: "Florist" })).id;
  await g((l) => window.growmos.outreach.writeFirst([l]), id);
  const d = await until(async () => (await g((l) => window.growmos.outreach.drafts({ leadId: l }), id)).find((x) => x.status === "pending"), `email to ${address}`);
  await g((x) => window.growmos.outreach.approve([{ id: x.id, revision: x.revision, accountId: x.accountId }]), d);
  await until(async () => (await g((l) => window.growmos.leads.get(l), id)).status === "sent", `${address} contacted`);
  return id;
};
const propose = async (address, start) => g((x) => window.growmos.meetings.propose(x), { leadId: await leadId(address), start });
/** Notes, for each button, whether it was off the moment it came on screen. */
const watchNew = (region, names) =>
  g(
    ([label, wanted]) => {
      const seen = (window.__new = {});
      new MutationObserver((_, o) => {
        const el = document.querySelector(`[aria-label="${label}"]`);
        if (!el) return;
        for (const b of el.querySelectorAll("button")) {
          const name = b.textContent.trim();
          if (wanted.includes(name) && !(name in seen)) seen[name] = b.disabled;
        }
        if (wanted.every((n) => n in seen)) o.disconnect();
      }).observe(document.body, { childList: true, subtree: true });
    },
    [region, names],
  );

const first = weekday(0, 14);
const second = weekday(1, 15);
const third = weekday(2, 11);
const fourth = weekday(3, 16);
const fifth = weekday(4, 10);
const sixth = weekday(5, 12);
let okLook;
let account;

try {
  await step("settings: a calendar needs a new sign-in, which stays on the same mailbox", async () => {
    await g(() => window.growmos.plugins.enable("outreach"));
    await g(() => window.growmos.mail.signIn({ provider: "gmail", senderName: "Sam" }));
    // Notes what the screens ask for: the test sign-in can't tell a new mailbox from the same one.
    await app.evaluate(({ ipcMain }) => {
      const real = ipcMain._invokeHandlers.get("mail:signIn");
      ipcMain._invokeHandlers.set("mail:signIn", (e, input) => ((globalThis.__signIn = input), real(e, input)));
    });
    await nav("Settings");
    const form = main.getByRole("form", { name: "Meetings" });
    await form.getByRole("radio", { name: "Booking link" }).check();
    await form.getByLabel("Booking link", { exact: true }).last().fill("http://not-secure.test");
    await press(form, "Save meetings");
    await form.getByRole("alert").getByText("https://", { exact: false }).waitFor();
    await form.getByRole("radio", { name: "My calendar" }).check();
    const id = (await g(() => window.growmos.mail.accounts()))[0].id;
    await form.getByLabel("Calendar of").selectOption(id);
    await form.getByText("Sign in again to use the calendar").waitFor();
    // Typed and not saved: still there after a visit elsewhere.
    await form.getByLabel("Length (min)").fill("45");
    await reopen("Settings");
    assert.equal(await form.getByLabel("Length (min)").inputValue(), "45");
    await press(form, "Sign in");
    const connect = dialog("Connect Gmail");
    assert.equal(await connect.getByLabel("App password").count(), 0);
    await press(connect, "Continue with Gmail");
    await connect.waitFor({ state: "detached" });
    const accounts = await g(() => window.growmos.mail.accounts());
    assert.deepEqual(accounts.map((a) => [a.id, a.calendar]), [[id, true]]);
    const asked = await app.evaluate(() => globalThis.__signIn);
    assert.deepEqual([asked.accountId, asked.calendar], [id, true]);
    account = accounts[0];
    await form.getByText("Sign in again to use the calendar").waitFor({ state: "detached" });
    await press(form, "Save meetings");
    await until(async () => (await g(() => window.growmos.meetings.settings())).mode === "calendar", "saved");
    const saved = await g(() => window.growmos.meetings.settings());
    assert.deepEqual([saved.calendarAccountId, saved.minutes, saved.calendarProblem], [id, 45, null]);
    await form.scrollIntoViewIfNeeded();
    await shot("110-settings-meetings");
  });

  await step("a reply asks for a time: the proposal as it will go out, off in its first moment", async () => {
    await newLead("mia@example.test", "Mia Stone");
    await watchNew("Meeting with mia@example.test", ["Approve", "Skip"]);
    await nav("Approvals");
    writeFileSync(mailFile, JSON.stringify([{ id: "m1", from: "mia@example.test", body: `Can we have a call ${first.text}?` }]));
    await g(() => window.growmos.outreach.checkNow());
    const c = card("mia@example.test");
    await c.getByText("New meeting").waitFor();
    await enabled(button(c, "Approve"));
    assert.deepEqual(await g(() => window.__new), { Approve: true, Skip: true });
    await c.getByLabel("When").getByText(first.shown).waitFor();
    const text = c.getByRole("group", { name: "Email text" });
    await text.getByText("Meeting link", { exact: true }).waitFor();
    assert.ok(!(await text.innerText()).includes("[Meeting link]"));
    // The notice is folded, with its first line on show.
    await c.getByText("Your meeting with Mia Stone (mia@example.test) is booked.").waitFor();
    assert.equal(await c.getByRole("group", { name: "Your copy" }).count(), 0);
    await c.getByRole("button", { name: "Your copy" }).click();
    await c.getByRole("group", { name: "Your copy" }).getByText("Meeting booked: Mia Stone").waitFor();
    assert.equal(await c.getByRole("group", { name: "Other free times" }).getByRole("button").count(), 3);
    await shot("111-meeting-proposal");
  });

  await step("edit: a half-typed time is refused, a change from outside keeps the typing, the marker can go", async () => {
    const c = card("mia@example.test");
    await edit(c);
    const body = c.getByRole("textbox", { name: "Email to them" });
    const when = c.getByLabel("When");
    assert.match(await body.inputValue(), /\[Meeting link\]/);
    await body.fill("Hi Mia,\n\nTalk soon.");
    await when.focus();
    await page.keyboard.press("Delete");
    assert.equal(await when.evaluate((el) => el.validity.badInput), true);
    await press(c, "Save");
    await c.getByRole("alert").getByText("Finish the time, or clear it.").waitFor();
    assert.equal((await latest("mia@example.test")).revision, 1);
    await reopen("Approvals");
    assert.equal(await when.inputValue(), first.local);
    assert.equal(await body.inputValue(), "Hi Mia,\n\nTalk soon.");
    // Someone else changes it meanwhile.
    const seen = await latest("mia@example.test");
    await g((x) => window.growmos.meetings.update({ id: x.id, revision: x.revision, noticeSubject: "Changed elsewhere" }), seen);
    await c.getByText("This proposal changed while you were editing.").waitFor();
    assert.equal(await button(c, "Save").isDisabled(), true);
    await press(c, "Keep mine");
    await press(c, "Save");
    await c.getByRole("group", { name: "Email text" }).getByText("Talk soon.").waitFor();
    await c.getByText("The email to them has no meeting link in it.").waitFor();
    const after = await latest("mia@example.test");
    assert.deepEqual([after.noticeSubject, after.body], ["Changed elsewhere", "Hi Mia,\n\nTalk soon."]);
    await edit(c);
    await body.fill("Hi Mia,\n\nTalk soon.\n\nMeeting link: [Meeting link]");
    await body.fill("Hi Mia,\n\nTalk soon. [Meeting link]");
    await press(c, "Save");
    await c.getByRole("group", { name: "Email text" }).getByText("Meeting link", { exact: true }).waitFor();
  });

  await step("another free time by its chip", async () => {
    const before = await latest("mia@example.test");
    await enabled(card("mia@example.test").getByRole("group", { name: "Other free times" }).getByRole("button").first());
    await card("mia@example.test").getByRole("group", { name: "Other free times" }).getByRole("button").first().click();
    await until(async () => (await latest("mia@example.test")).start !== before.start, "moved to the chip's time");
    // The owner's own choice is no news; a change from elsewhere is marked, and the buttons are off as it lands.
    await enabled(button(card("mia@example.test"), "Approve"));
    assert.equal(await card("mia@example.test").getByText("Changed", { exact: true }).count(), 0);
    const back = await latest("mia@example.test");
    await g((shown) => {
      new MutationObserver((_, o) => {
        const el = document.querySelector('[aria-label="Meeting with mia@example.test"]');
        if (!el?.querySelector('[aria-label="When"]')?.textContent.includes(shown)) return;
        window.__atChange = [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === "Approve").disabled;
        o.disconnect();
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    }, first.shown);
    await g((x) => window.growmos.meetings.update({ id: x.id, revision: x.revision, start: x.at }), { ...back, at: first.local });
    await card("mia@example.test").getByLabel("When").getByText(first.shown).waitFor();
    await card("mia@example.test").getByText("Changed", { exact: true }).waitFor();
    assert.equal(await g(() => window.__atChange), true);
  });

  await step("the time was taken meanwhile: the reason stays on the card, nothing is done", async () => {
    await newLead("ben@example.test", "Ben Ray");
    const other = await propose("ben@example.test", first.local);
    await g((x) => window.growmos.meetings.approve(x.id, x.revision), other);
    await allDone("ben@example.test");
    const c = card("mia@example.test");
    await press(c, "Approve");
    await c.getByRole("alert").getByText("was taken in the meantime", { exact: false }).waitFor();
    assert.equal((await latest("mia@example.test")).status, "proposed");
    assert.equal(events().length, 1);
    await shot("112-time-taken");
    // Another time, then it goes through.
    const seen = await latest("mia@example.test");
    await g((x) => window.growmos.meetings.update({ id: x.id, revision: x.revision, start: x.at }), { ...seen, at: second.local });
    await c.getByLabel("When").getByText(second.shown).waitFor();
    await press(c, "Approve");
    await allDone("mia@example.test");
    await c.waitFor({ state: "detached" });
    okLook = await look("Approved");
    assert.equal(events().length, 2);
  });

  await step("skip moves the keyboard on; a double click approves once", async () => {
    for (const [a, n] of [["cy@example.test", "Cy"], ["di@example.test", "Di"], ["ed@example.test", "Ed"]]) await newLead(a, n);
    await propose("cy@example.test", third.local);
    await propose("di@example.test", fourth.local);
    await propose("ed@example.test", fifth.local);
    await reopen("Approvals");
    await press(card("cy@example.test"), "Skip");
    await until(() => card("di@example.test").evaluate((el) => el === document.activeElement), "focus on the next card");
    await card("cy@example.test").waitFor({ state: "detached" });
    await page.waitForTimeout(1000);
    await enabled(button(card("di@example.test"), "Approve"));
    const at = await button(card("di@example.test"), "Approve").boundingBox();
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    await page.mouse.click(x, y);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await allDone("di@example.test");
    await card("di@example.test").waitFor({ state: "detached" });
    // A separate click right after the next card came up does nothing.
    await page.mouse.click(x, y);
    await page.waitForTimeout(600);
    assert.equal((await latest("ed@example.test")).status, "proposed");
  });

  await step("a failed calendar part: Retry; an unclear one: Check", async () => {
    const broke = (state) =>
      sql((db) =>
        db
          .prepare(
            "UPDATE meeting_changes SET status = 'approved', cal_state = ?, attempted = ?, error = 'The calendar could not be reached.', decided_at = ? WHERE id = (SELECT c.id FROM meeting_changes c JOIN leads l ON l.id = c.lead_id WHERE l.email = 'ed@example.test' AND c.status = 'proposed')",
          )
          .run(state, state === "unknown" ? 1 : 0, new Date().toISOString()),
      );
    broke("unknown");
    await reopen("Approvals");
    const calendar = part("ed@example.test", "Calendar");
    await calendar.getByText("Unclear").waitFor();
    await press(calendar, "Check");
    await toast("Still unclear").waitFor();
    assert.notEqual(await look("Still unclear"), okLook);
    // Not found: trying again is offered too.
    await button(calendar, "Retry").waitFor();
    sql((db) => db.prepare("UPDATE meeting_changes SET cal_state = 'failed' WHERE cal_state = 'unknown'").run());
    await reopen("Approvals");
    await calendar.getByText("Failed").waitFor();
    await calendar.getByText("The calendar could not be reached.").waitFor();
    await button(card("ed@example.test"), "Drop").waitFor();
    await shot("113-calendar-failed");
    const before = events().length;
    await press(calendar, "Retry");
    await allDone("ed@example.test");
    assert.equal(events().length, before + 1);
  });

  await step("emails of a meeting show on its card only: failed, unclear and cancelled ones", async () => {
    const id = await leadId("ed@example.test");
    // Made to look as if it never left: its record in the conversation goes too.
    const set = (toOwner, change) =>
      sql((db) => {
        db.prepare("DELETE FROM lead_messages WHERE draft_id IN (SELECT id FROM email_drafts WHERE lead_id = ? AND kind = 'meeting' AND to_owner = ?)").run(id, toOwner);
        db
          .prepare(
            `UPDATE email_drafts SET ${change}, account_id = (SELECT id FROM mail_accounts LIMIT 1) WHERE lead_id = ? AND kind = 'meeting' AND to_owner = ?`,
          )
          .run(id, toOwner);
      });
    set(0, "status = 'failed', error = 'The mail server said no.', sent_at = NULL, message_id = NULL, unsure_message_id = NULL");
    set(1, "status = 'unknown', message_id = '<lost@acme.test>', attempted_at = created_at, sent_at = NULL");
    await reopen("Approvals");
    await part("ed@example.test", "Email to lead").getByText("The mail server said no.").waitFor();
    await part("ed@example.test", "Calendar").getByText("Done").waitFor();
    assert.equal(await page.getByRole("region", { name: "Email to ed@example.test" }).count(), 0);
    assert.equal(await button(card("ed@example.test"), "Drop").count(), 0);
    await shot("114-parts");
    // Notes what the buttons ask for: Check looks, and Retry names the email and mailbox on screen.
    await app.evaluate(({ ipcMain }) => {
      const calls = (globalThis.__calls = []);
      for (const name of ["meetings:retry", "meetings:checkUnknown"]) {
        const real = ipcMain._invokeHandlers.get(name);
        ipcMain._invokeHandlers.set(name, (e, ...args) => (calls.push([name, ...args]), real(e, ...args)));
      }
    });
    const asked = () => app.evaluate(() => globalThis.__calls.splice(0));
    const shown = await latest("ed@example.test");
    await press(part("ed@example.test", "Your copy"), "Check");
    await toast(/Still unclear|Found/).waitFor();
    assert.deepEqual(await asked(), [["meetings:checkUnknown", shown.id, "owner"]]);
    assert.ok(shown.parts.lead.revision != null && shown.parts.lead.accountId);
    await press(part("ed@example.test", "Email to lead"), "Retry");
    await until(async () => (await app.evaluate(() => globalThis.__calls.length)) > 0, "retry asked");
    assert.deepEqual(await asked(), [["meetings:retry", shown.id, "lead", shown.parts.lead.revision, shown.parts.lead.accountId]]);
    await until(async () => (await latest("ed@example.test")).parts.lead.state === "done", "sent again");
    set(1, "status = 'cancelled', error = NULL, message_id = NULL, unsure_message_id = NULL");
    set(0, "status = 'failed', error = 'Again.', message_id = NULL, unsure_message_id = NULL");
    await reopen("Approvals");
    await part("ed@example.test", "Your copy").getByText("Not sent").waitFor();
    await press(part("ed@example.test", "Your copy"), "Send");
    await until(async () => (await latest("ed@example.test")).parts.owner.state === "done", "notice sent after all");
    await press(part("ed@example.test", "Email to lead"), "Retry");
    await allDone("ed@example.test");
  });

  await step("the lead drawer: the coming meeting, its history, Move", async () => {
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead mia@example.test" }).getByText(`Meeting ${second.shown}`).waitFor();
    await main.getByRole("row", { name: "Open lead mia@example.test" }).click();
    const drawer = page.getByRole("dialog").first();
    const meetings = drawer.getByRole("region", { name: "Meetings" });
    const coming = meetings.getByRole("group", { name: "Next meeting" });
    await coming.getByText("In your calendar").waitFor();
    await meetings.getByRole("list", { name: "Meeting history" }).getByText(`Booked ${second.shown}`, { exact: false }).waitFor();
    // The browser is not opened in a test: only the address is noted.
    await g(() => (window.open = (url) => void (window.__opened = url)));
    await button(coming, "Open link").click();
    assert.match(await g(() => window.__opened), /^https:\/\//);
    await button(coming, "Move").click();
    const book = dialog("Move meeting");
    await book.getByRole("group", { name: "Free times" }).getByRole("button").first().waitFor();
    assert.equal(await button(book, "Prepare").isDisabled(), true);
    // A chosen chip, then half a date: the chip must not be taken instead.
    await book.getByRole("group", { name: "Free times" }).getByRole("button").first().click();
    await book.getByLabel("Or another time").focus();
    await page.keyboard.type("12");
    await button(book, "Prepare").click();
    await book.getByRole("alert").getByText("Finish the time").waitFor();
    assert.equal((await latest("mia@example.test")).kind, "book");
    await shot("115-move-dialog");
    await book.getByLabel("Or another time").fill(sixth.local);
    await press(book, "Prepare");
    await book.waitFor({ state: "detached" });
    const c = card("mia@example.test");
    await c.getByText("Move", { exact: true }).waitFor();
    await c.getByLabel("When").getByText(`${second.shown} → ${sixth.shown}`).waitFor();
    await shot("116-drawer-move");
    await press(c, "Approve");
    await allDone("mia@example.test");
    await coming.getByText(sixth.shown).waitFor();
    await meetings.getByRole("list", { name: "Meeting history" }).getByText(`Moved ${second.shown} → ${sixth.shown}`, { exact: false }).waitFor();
    assert.ok(events().some((e) => e.start === sixth.at));
    await button(drawer, "Close").click();
    await nav("Home");
    await main.getByRole("button", { name: /^Next meeting: / }).waitFor();
    await shot("117-home");
  });

  await step("book without a calendar", async () => {
    await nav("Settings");
    const form = main.getByRole("form", { name: "Meetings" });
    await form.getByRole("radio", { name: "Ask me" }).check();
    await press(form, "Save meetings");
    await until(async () => (await g(() => window.growmos.meetings.settings())).mode === "ask", "saved");
    await newLead("flo@example.test", "Flo");
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead flo@example.test" }).click();
    const drawer = page.getByRole("dialog").first();
    await button(drawer, "Book a meeting").click();
    const book = dialog("Book a meeting");
    await book.getByLabel("Or another time").fill(third.local);
    await press(book, "Prepare");
    const c = card("flo@example.test");
    await c.getByText("No meeting link: the emails go out without one.").waitFor();
    const before = events().length;
    await press(c, "Approve");
    await allDone("flo@example.test");
    assert.equal(events().length, before);
    assert.deepEqual(await parts("flo@example.test"), ["none", "done", "done"]);
    await button(drawer, "Close").click();
  });

  await step("an agent's meeting card looks the same, with Edit and Skip", async () => {
    const id = await newLead("gus@example.test", "Gus");
    const agent = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach");
    const text = (name, label, value, extra = {}) => ({ name, label, type: "text", value, ...extra });
    // The time as the engine writes it, taken from the other meeting at this time.
    const writtenFor = (await latest("di@example.test")).body.match(/for (\w+ \d+ \w+ \d{4} at \d\d:\d\d [^.]+)\./)[1];
    const plan = {
      title: "Book a meeting",
      summary: "Meeting with gus@example.test",
      approveLabel: "Book and send",
      warnings: [],
      blocked: "",
      fields: [
        text("lead_id", "Lead id", id, { readonly: true }),
        text("to", "To", "gus@example.test", { readonly: true }),
        { name: "start", label: "When", type: "datetime", value: fourth.local },
        text("link", "Your own meeting link", ""),
        { name: "from_account", label: "Send from", type: "select", value: account.email, options: [{ value: account.email, label: account.email }] },
        text("subject", "Subject", "Our call"),
        { name: "body", label: "Email to them", type: "textarea", value: "Hi Gus,\n\nSee you.\n\nMeeting link: [Meeting link]" },
        text("notice_subject", "Your notice: subject", "Meeting booked: Gus"),
        { name: "notice_body", label: "Your notice", type: "textarea", value: "Booked with Gus." },
        text("time_in_text", "Texts written for", writtenFor, { readonly: true }),
        text("calendar", "Calendar", "", { readonly: true }),
      ],
    };
    sql((db) =>
      db
        .prepare("INSERT INTO action_cards (id, agent_id, tool, plan, status, created_at, updated_at) VALUES ('e2e-card', ?, 'propose_meeting', ?, 'proposed', ?, ?)")
        .run(agent.id, JSON.stringify(plan), new Date().toISOString(), new Date().toISOString()),
    );
    await reopen("Approvals");
    const c = main.getByRole("region", { name: "Proposal: Book a meeting" });
    await c.getByRole("group", { name: "Email text" }).getByText("Meeting link", { exact: true }).waitFor();
    await c.getByLabel("When").getByText(fourth.shown).waitFor();
    assert.equal(await c.getByRole("textbox").count(), 0);
    await shot("118-action-card");
    await press(c, "Edit");
    await c.getByRole("textbox", { name: "Email to them" }).fill("Hi Gus,\n\nMy words. [Meeting link]");
    assert.equal(await c.getByText("Texts written for").count(), 0);
    await reopen("Approvals");
    assert.equal(await c.getByRole("textbox", { name: "Email to them" }).inputValue(), "Hi Gus,\n\nMy words. [Meeting link]");
    await press(c, "Discard");
    await c.getByRole("group", { name: "Email text" }).getByText("See you.").waitFor();
    // Another meeting has this time: the reason shows on the card, and approving again is the answer.
    await press(c, "Book and send");
    await c.getByText("That time is taken. Approve again to use it anyway.").waitFor();
    await press(c, "Book and send");
    await c.getByText("Done", { exact: true }).waitFor();
    await allDone("gus@example.test");
  });

  /** A lead with an approved, fully sent meeting, in "Ask me" mode. */
  const booked = async (address, name, when) => {
    await newLead(address, name);
    const x = await propose(address, when);
    await g((m) => window.growmos.meetings.approve(m.id, m.revision), x);
    await allDone(address);
  };
  /** Rewrites the email to the lead of their meeting, as if it had not gone out. */
  const leadEmail = async (address, change, toOwner = 0) => {
    const id = await leadId(address);
    sql((db) => {
      const where = "lead_id = ? AND kind = 'meeting' AND to_owner = ?";
      db.prepare(`DELETE FROM lead_messages WHERE draft_id IN (SELECT id FROM email_drafts WHERE ${where})`).run(id, toOwner);
      db.prepare(`UPDATE email_drafts SET sent_at = NULL, message_id = NULL, unsure_message_id = NULL, ${change} WHERE ${where}`).run(id, toOwner);
    });
  };
  /** What a change made outside the screens looks like to them: they read again, without being drawn anew. */
  const changedOutside = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("outreach:changed", { waiting: 0 }));

  await step("a time that is no date is shown as written; a card that can't be shown keeps its Skip", async () => {
    const agent = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach");
    const field = (name, value, type = "text") => ({ name, label: name, type, value });
    const add = (id, title, start, warnings) => {
      const plan = {
        title,
        summary: "",
        approveLabel: "Book and send",
        warnings,
        blocked: "",
        fields: [field("lead_id", "x"), field("to", "x@example.test"), field("start", start, "datetime"), field("subject", "S"), field("body", "B", "textarea"), field("notice_subject", "N"), field("notice_body", "NB", "textarea")],
      };
      const at = new Date().toISOString();
      sql((db) =>
        db
          .prepare("INSERT INTO action_cards (id, agent_id, tool, plan, status, created_at, updated_at) VALUES (?, ?, 'propose_meeting', ?, 'proposed', ?, ?)")
          .run(id, agent.id, JSON.stringify(plan), at, at),
      );
    };
    add("e2e-word", "Word time", "tomorrow", []);
    add("e2e-day", "Wrong day", "2027-02-30T10:00", []);
    await reopen("Approvals");
    const proposal = (title) => main.getByRole("region", { name: `Proposal: ${title}` });
    await proposal("Word time").getByLabel("When").getByText("tomorrow", { exact: true }).waitFor();
    await proposal("Wrong day").getByLabel("When").getByText("2027-02-30T10:00", { exact: true }).waitFor();
    assert.deepEqual(errors, [], "renderer errors");
    // Editing it: what was written is there to be put right.
    await press(proposal("Wrong day"), "Edit");
    assert.equal(await proposal("Wrong day").getByRole("textbox", { name: "start" }).inputValue(), "2027-02-30T10:00");
    await proposal("Wrong day").getByText("Not a date").waitFor();
    await press(proposal("Wrong day"), "Discard");
    add("e2e-broken", "Broken", first.local, null);
    await reopen("Approvals");
    await proposal("Broken").getByText("Can't show this card").waitFor();
    await proposal("Word time").getByLabel("When").waitFor();
    await shot("125-broken-card");
    await press(proposal("Broken"), "Skip");
    await proposal("Broken").waitFor({ state: "detached" });
    for (const title of ["Word time", "Wrong day"]) await press(proposal(title), "Skip");
    // The broken card was meant to fail.
    errors.length = 0;
  });

  await step("typing stays when the proposal is gone", async () => {
    await newLead("ivy@example.test", "Ivy");
    const x = await propose("ivy@example.test", first.local);
    await reopen("Approvals");
    const c = card("ivy@example.test");
    await edit(c);
    const body = c.getByRole("textbox", { name: "Email to them" });
    await body.fill("My own words for Ivy.");
    await g((id) => window.growmos.meetings.reject(id), x.id);
    await c.getByText("This proposal was replaced.").waitFor();
    assert.equal(await body.inputValue(), "My own words for Ivy.");
    assert.equal(await button(c, "Save").count(), 0);
    await reopen("Approvals");
    assert.equal(await body.inputValue(), "My own words for Ivy.");
    await press(c, "Discard");
    await c.waitFor({ state: "detached" });
  });

  await step("after approval the card shows the email that would go out", async () => {
    await booked("jo@example.test", "Jo", second.local);
    await leadEmail("jo@example.test", "status = 'failed', error = 'No.', body = 'The words as they are now.'");
    await reopen("Approvals");
    const c = card("jo@example.test");
    await c.getByRole("group", { name: "Email text" }).getByText("The words as they are now.").waitFor();
    await leadEmail("jo@example.test", "revision = 2, approved_revision = 2, body = 'Edited since the approval.'");
    await reopen("Approvals");
    const own = c.getByRole("region", { name: "Email to jo@example.test" });
    await own.getByText("Edited since the approval.").waitFor();
    assert.equal(await button(part("jo@example.test", "Email to lead"), "Retry").count(), 0);
    await shot("126-own-email");
    // Back to waiting for a new approval: it is under Emails.
    await leadEmail("jo@example.test", "status = 'pending', error = NULL, approved_revision = NULL");
    await reopen("Approvals");
    await emails().getByRole("region", { name: "Email to jo@example.test" }).waitFor();
    await leadEmail("jo@example.test", "status = 'skipped'");
  });

  await step("an unclear email can be settled, a failed one skipped, and a cancelled one dismissed", async () => {
    await booked("kim@example.test", "Kim", third.local);
    await leadEmail("kim@example.test", "status = 'unknown', message_id = '<kim@acme.test>', attempted_at = created_at");
    await leadEmail("kim@example.test", "status = 'failed', error = 'No.'", 1);
    await reopen("Approvals");
    const toLead = part("kim@example.test", "Email to lead");
    const copy = part("kim@example.test", "Your copy");
    await press(toLead, "Send again");
    const ask = page.getByRole("alertdialog", { name: "Send again?" });
    await ask.getByText("It may arrive twice.").waitFor();
    await press(ask, "Cancel");
    assert.equal((await latest("kim@example.test")).parts.lead.state, "unknown");
    await press(toLead, "It was sent");
    await until(async () => (await latest("kim@example.test")).parts.lead.state === "done", "marked as sent");
    await press(copy, "Skip");
    await card("kim@example.test").waitFor({ state: "detached" });
    // Taken back by the engine: the card says so until the owner has seen it.
    await leadEmail("kim@example.test", "status = 'cancelled', error = NULL");
    await reopen("Approvals");
    await toLead.getByText("Not sent").waitFor();
    await press(card("kim@example.test"), "Dismiss");
    await card("kim@example.test").waitFor({ state: "detached" });
    await reopen("Approvals");
    assert.equal(await card("kim@example.test").count(), 0);
  });

  await step("a change in the card above turns the buttons below off for a moment", async () => {
    await booked("lee@example.test", "Lee", fourth.local);
    await booked("mo@example.test", "Mo", fifth.local);
    for (const a of ["lee@example.test", "mo@example.test"]) await leadEmail(a, "status = 'failed', error = 'No.'");
    await reopen("Approvals");
    await enabled(button(part("mo@example.test", "Email to lead"), "Retry"));
    await g(() => {
      window.__below = undefined;
      new MutationObserver((_, o) => {
        const above = document.querySelector('[aria-label="Meeting with lee@example.test"]');
        if (!above?.textContent.includes("A much longer reason.")) return;
        const below = document.querySelector('[aria-label="Meeting with mo@example.test"]');
        window.__below = [...below.querySelectorAll("button")].find((b) => b.textContent.trim() === "Retry").disabled;
        o.disconnect();
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    });
    await leadEmail("lee@example.test", "error = 'A much longer reason.'");
    await changedOutside();
    await card("lee@example.test").getByText("A much longer reason.").waitFor();
    assert.equal(await g(() => window.__below), true);
    for (const a of ["lee@example.test", "mo@example.test"]) await leadEmail(a, "status = 'skipped', error = NULL");
  });

  await step("Drop ends a booking the calendar refused", async () => {
    await newLead("ned@example.test", "Ned");
    const x = await propose("ned@example.test", sixth.local);
    sql((db) =>
      db
        .prepare("UPDATE meeting_changes SET status = 'approved', calendar_id = account_id, cal_state = 'failed', error = 'The calendar said no.', decided_at = created_at WHERE id = ?")
        .run(x.id),
    );
    await reopen("Approvals");
    await press(card("ned@example.test"), "Drop");
    await card("ned@example.test").waitFor({ state: "detached" });
    assert.equal((await latest("ned@example.test")).status, "rejected");
  });

  await step("the drawer: a meeting that is over asks for nothing; only an https link opens", async () => {
    await booked("oz@example.test", "Oz", first.local);
    await leadEmail("oz@example.test", "status = 'skipped'");
    const id = await leadId("oz@example.test");
    const drawer = page.getByRole("dialog").first();
    const open = async () => {
      await reopen("Leads");
      await main.getByRole("row", { name: "Open lead oz@example.test" }).click();
      await drawer.getByRole("region", { name: "Meetings" }).waitFor();
    };
    sql((db) => db.prepare("UPDATE meetings SET link = 'http://plain.example.test/room' WHERE lead_id = ?").run(id));
    await open();
    await drawer.getByRole("group", { name: "Next meeting" }).waitFor();
    await drawer.getByRole("region", { name: "Meeting with oz@example.test" }).waitFor();
    assert.equal(await button(drawer, "Open link").count(), 0);
    await button(drawer, "Close").click();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    sql((db) => {
      db.prepare("UPDATE meeting_changes SET start_at = ?, end_at = ? WHERE lead_id = ?").run(past, past, id);
      db.prepare("UPDATE meetings SET start_at = ?, end_at = ? WHERE lead_id = ?").run(past, past, id);
    });
    await open();
    await drawer.getByRole("list", { name: "Meeting history" }).waitFor();
    assert.equal(await drawer.getByRole("region", { name: "Meeting with oz@example.test" }).count(), 0);
    await button(drawer, "Close").click();
  });

  await step("From is the mailbox the email would really go from", async () => {
    await g(() => window.growmos.mail.connect({ provider: "gmail", email: "two@acme.test", password: "test", senderName: "Sam" }));
    await booked("pia@example.test", "Pia", second.local);
    const box = (address) => `account_id = (SELECT id FROM mail_accounts WHERE email = '${address}'), status = 'cancelled', error = NULL`;
    await leadEmail("pia@example.test", box("two@acme.test"));
    await reopen("Approvals");
    const c = card("pia@example.test");
    await c.getByText("two@acme.test", { exact: true }).waitFor();
    assert.equal(await c.getByText(account.email, { exact: true }).count(), 0);
    // The copy goes from another one: its line says so.
    await leadEmail("pia@example.test", box(account.email), 1);
    await reopen("Approvals");
    await part("pia@example.test", "Your copy").getByText(`From ${account.email}`).waitFor();
    await shot("127-from");
    await leadEmail("pia@example.test", "status = 'skipped'");
    await leadEmail("pia@example.test", "status = 'skipped'", 1);
  });

  await step("a removed mailbox is said in Edit, not swapped for another", async () => {
    await newLead("quin@example.test", "Quin");
    const x = await propose("quin@example.test", third.local);
    sql((db) => db.prepare("UPDATE meeting_changes SET account_id = 'gone' WHERE id = ?").run(x.id));
    await reopen("Approvals");
    const c = card("quin@example.test");
    await edit(c);
    assert.equal(await c.getByLabel("From").locator("option:checked").innerText(), "No mailbox");
    await press(c, "Cancel");
    await g((id) => window.growmos.meetings.reject(id), x.id);
  });

  await step("in the lead drawer, a change above turns the buttons below off for a moment", async () => {
    await booked("rae@example.test", "Rae", fourth.local);
    await leadEmail("rae@example.test", "status = 'failed', error = 'No.'");
    await propose("rae@example.test", fifth.local);
    await reopen("Leads");
    await main.getByRole("row", { name: "Open lead rae@example.test" }).click();
    const drawer = page.getByRole("dialog").first();
    const cards = drawer.getByRole("region", { name: "Meeting with rae@example.test" });
    await enabled(button(cards.nth(1), "Retry"));
    await g((shown) => {
      new MutationObserver((_, o) => {
        const [above, below] = document.querySelectorAll('[aria-label="Meeting with rae@example.test"]');
        if (!above?.querySelector('[aria-label="When"]')?.textContent.includes(shown)) return;
        window.__inDrawer = [...below.querySelectorAll("button")].find((b) => b.textContent.trim() === "Retry").disabled;
        o.disconnect();
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    }, sixth.shown);
    const x = await latest("rae@example.test");
    await g((u) => window.growmos.meetings.update(u), { id: x.id, revision: x.revision, start: sixth.local });
    await cards.first().getByLabel("When").getByText(sixth.shown, { exact: false }).waitFor();
    assert.equal(await g(() => window.__inDrawer), true);
    await button(drawer, "Close").click();
    await g((id) => window.growmos.meetings.reject(id), x.id);
    await leadEmail("rae@example.test", "status = 'skipped', error = NULL");
  });

  await step("900x600: meeting card, editing, drawer, dialog, settings", async () => {
    await newLead("hal.with.a.rather.long.address@example-company.test", "Hal Longname-Worthington");
    await propose("hal.with.a.rather.long.address@example-company.test", fifth.local);
    await size(900, 600);
    const noSideScroll = async () => assert.equal(await main.evaluate((el) => el.scrollWidth - el.clientWidth), 0, "the page scrolls sideways");
    await reopen("Approvals");
    const c = card("hal.with.a.rather.long.address@example-company.test");
    await c.waitFor();
    await noSideScroll();
    await shot("119-small-meeting");
    await edit(c);
    await button(c, "Save").scrollIntoViewIfNeeded();
    await noSideScroll();
    await shot("120-small-editing");
    await press(c, "Cancel");
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead mia@example.test" }).click();
    const drawer = page.getByRole("dialog").first();
    await drawer.getByRole("region", { name: "Meetings" }).waitFor();
    await shot("121-small-drawer");
    await button(drawer.getByRole("group", { name: "Next meeting" }), "Move").click();
    await dialog("Move meeting").getByRole("group", { name: "Free times" }).waitFor();
    await shot("122-small-book");
    await press(dialog("Move meeting"), "Cancel");
    await button(drawer, "Close").click();
    await nav("Settings");
    const form = main.getByRole("form", { name: "Meetings" });
    await button(form, "Save meetings").scrollIntoViewIfNeeded();
    await noSideScroll();
    await shot("123-small-settings");
    await nav("Home");
    await main.getByRole("button", { name: /^Next meeting: / }).waitFor();
    await noSideScroll();
    await shot("124-small-home");
  });

  assert.deepEqual(errors, [], "renderer errors");
} catch (err) {
  await page.screenshot({ path: join(shots, "meetings-failure.png") }).catch(() => {});
  if (errors.length) console.log(errors);
  throw err;
} finally {
  await app.close();
}
console.log("Meeting screens: all steps passed");
