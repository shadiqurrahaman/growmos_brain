// Clicks through the outreach screens (connect, leads, import, approvals, lead drawer, cards, settings) with the
// built-in test AI and a mailbox in memory. No network, no key, no email leaves the PC.
// Run after `npm run build`: node e2e/outreach-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-outreach-ui-"));
const files = join(tmp, "files");
mkdirSync(files, { recursive: true });
const csv = join(tmp, "leads.csv");
// In a few hours: still written now (emails are written a day ahead), but not sent at once.
const later = new Date(Date.now() + 3 * 3_600_000);
const two = (n) => String(n).padStart(2, "0");
const soon = `${later.getFullYear()}-${two(later.getMonth() + 1)}-${two(later.getDate())} ${two(later.getHours())}:${two(later.getMinutes())}`;
writeFileSync(
  csv,
  [
    "to,name,company,description,send_time",
    "bo@example.test,Bo Miller,North Bakery,Sells bread online,",
    `cara@example.test,Cara Diaz,Studio Cara,Runs a yoga studio,${soon}`,
    "not-an-address,Broken,,Has no address,",
    "ann@example.test,Ann Again,,Listed once more,",
    "bo@example.test,Bo Twice,,Twice in the file,",
  ].join("\n"),
);
const attachment = join(tmp, "Price list.pdf");
writeFileSync(attachment, "prices");
const mailFile = join(tmp, "inbox.json");
const replies = [];
const reply = (from, body) => {
  replies.push({ id: `r${replies.length + 1}`, from, body });
  writeFileSync(mailFile, JSON.stringify(replies));
  return g(() => window.growmos.outreach.checkNow());
};

const app = await electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
    GROWMOS_FAKE_IMPORT_FILE: csv,
    GROWMOS_FAKE_MAIL_FILE: mailFile,
    GROWMOS_FAKE_ATTACH_FILE: attachment,
    GROWMOS_DATA_DIR: join(tmp, "data"),
    GROWMOS_FILES_DIR: files,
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
/** A page of the base, or a tab of the Outreach page; "Settings/Mailboxes" opens that part of its settings. */
const nav = async (name) => {
  const [tab, part] = name.split("/");
  if (!["Dashboard", "Leads", "Templates", "Chat", "Settings"].includes(tab)) return menu(name).click();
  await menu("Outreach").click();
  await main.getByRole("tab", { name: tab, exact: true }).click();
  if (part) await main.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: part, exact: true }).click();
};
const dialog = (name) => page.getByRole("dialog", { name });
const email = (to) => page.getByRole("region", { name: `Email to ${to}`, exact: true });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const leads = async () => (await g(() => window.growmos.leads.list({ perPage: 100 }))).leads;
const lead = async (address) => (await leads()).find((l) => l.email === address);
const drafts = (filter) => g((f) => window.growmos.outreach.drafts(f), filter);
const draftTo = (to, status) => until(async () => (await drafts()).find((d) => d.to === to && (!status || d.status === status)), `${status ?? "open"} email to ${to}`);
/** First emails are only written when asked for. */
const writeTo = async (...addresses) => {
  const ids = (await leads()).filter((l) => addresses.includes(l.email)).map((l) => l.id);
  assert.equal(await g((list) => window.growmos.outreach.writeFirst(list), ids), addresses.length);
};
const isSent = (address) => until(async () => (await lead(address))?.status === "sent", `${address} sent`);
const sql = (run) => {
  const db = new DatabaseSync(join(tmp, "data", "growmos.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return run(db);
  } finally {
    db.close();
  }
};
/** Changes made behind the screens' back are only read again on the next visit. */
const reopen = async (name) => {
  await nav("Home");
  await nav(name);
};
let agent;
/** The icon colour of the toast with this text: tells a tick from a warning. */
const look = async (text) => {
  const media = page.locator(".fui-Toast", { hasText: text }).last().locator(".fui-ToastTitle__media");
  return media.evaluate((el) => getComputedStyle(el).color);
};
let okLook;


try {
  await step("enable Outreach and connect a mailbox from the setup", async () => {
    assert.equal(await menu("Outreach").count(), 0);
    await nav("Add plugin");
    await main.getByRole("button", { name: "Enable Outreach" }).click();
    const setup = dialog("Outreach setup");
    await button(setup, "Connect mailbox").click();
    const connect = dialog("Connect mailbox");
    assert.equal(await connect.getByRole("button", { name: /Outlook/ }).isDisabled(), true);
    await connect.getByText("Not available yet").waitFor();
    await shot("80-connect-providers");
    await connect.getByRole("button", { name: "Gmail" }).click();
    const form = dialog("Connect Gmail");
    const password = form.getByLabel("App password");
    await form.getByLabel("Email address").fill("me@acme.test");
    await password.fill("wrong");
    // The sender name is required.
    assert.equal(await button(form, "Connect").isDisabled(), true);
    await form.getByLabel("Your name").fill("Sam");
    await button(form, "Connect").click();
    await form.getByRole("alert").getByText("refused that password", { exact: false }).waitFor();
    assert.equal(await password.inputValue(), "");
    await password.fill("test");
    await shot("81-connect-form");
    await password.press("Enter");
    await form.waitFor({ state: "detached" });
    assert.equal((await g(() => window.growmos.mail.accounts()))[0].senderName, "Sam");
    agent = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach");
  });

  await step("leads: empty; a new email is saved and waits", async () => {
    await nav("Leads");
    await main.getByText("No leads yet").waitFor();
    await shot("82-leads-empty");
    await button(main, "New email").click();
    const mail = dialog("New email");
    assert.equal(await button(mail, "Save draft").isDisabled(), true);
    await mail.getByLabel("To", { exact: true }).fill("ann@example.test");
    await mail.getByLabel("Subject", { exact: true }).fill("Hello");
    await mail.getByLabel("Email text").fill("Hi Ann,\n\nA first text.\n\nSam");
    await shot("82b-new-email");
    await button(mail, "Save draft").click();
    await mail.waitFor({ state: "detached" });
    await draftTo("ann@example.test", "pending");
    await main.getByRole("row", { name: "Open lead ann@example.test" }).getByText("Email waiting").waitFor();
    // The same address again only with "Write anyway".
    await button(main, "New email").click();
    await mail.getByLabel("To", { exact: true }).fill("ann@example.test");
    await mail.getByLabel("Subject", { exact: true }).fill("Again");
    await mail.getByLabel("Email text").fill("Again");
    await button(mail, "Save draft").click();
    await button(mail, "Write anyway").waitFor();
    await button(mail, "Discard").click();
    await mail.waitFor({ state: "detached" });
  });

  await step("approvals: edit, a change from outside keeps the typed text, save and approve, sent", async () => {
    await nav("Approvals");
    const card = email("ann@example.test");
    await card.getByText("Sam <me@acme.test>").waitFor();
    await shot("83-approvals-email");
    await button(card, "Edit").click();
    const text = card.getByRole("textbox", { name: "Text" });
    await text.fill("Hi Ann,\n\nMy own words.\n\nSam");
    assert.equal(await button(card, "Rewrite").getAttribute("aria-disabled"), "true");
    // Someone else (an agent card, a rewrite) changes the email meanwhile.
    const d = await draftTo("ann@example.test", "pending");
    await g((x) => window.growmos.outreach.updateDraft({ id: x.id, revision: x.revision, subject: "Changed elsewhere" }), d);
    await card.getByText("This email changed while you were editing.").waitFor();
    assert.equal(await text.inputValue(), "Hi Ann,\n\nMy own words.\n\nSam");
    assert.equal(await button(card, "Save and approve").isDisabled(), true);
    // Leaving the page keeps it too.
    await reopen("Approvals");
    assert.equal(await text.inputValue(), "Hi Ann,\n\nMy own words.\n\nSam");
    await button(card, "Keep mine").click();
    await button(card, "Attach").click();
    await card.getByText("Price list.pdf").waitFor();
    await shot("84-editing");
    await button(card, "Save and approve").click();
    okLook = await look("Approved");
    await isSent("ann@example.test");
    const sent = (await g((id) => window.growmos.leads.get(id), (await lead("ann@example.test")).id)).messages.at(-1);
    assert.equal(sent.body, "Hi Ann,\n\nMy own words.\n\nSam");
  });

  await step("a reply: drawer, answer changed under the pointer, rewrite, approve", async () => {
    await reply("ann@example.test", "What does it cost?");
    await draftTo("ann@example.test", "pending");
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead ann@example.test" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByText("Question", { exact: true }).waitFor();
    await drawer.getByRole("list", { name: "Conversation" }).getByText("What does it cost?").waitFor();
    const card = email("ann@example.test");
    await button(card, "Their message").click();
    await shot("85-lead-drawer");
    const d = await draftTo("ann@example.test", "pending");
    await g((x) => window.growmos.outreach.updateDraft({ id: x.id, revision: x.revision, body: "A new text" }), d);
    await card.getByText("Changed", { exact: true }).waitFor();
    assert.equal(await button(card, "Approve").isDisabled(), true);
    await button(card, "Rewrite").click();
    await card.getByLabel("What to change").fill("Make it shorter");
    await card.getByLabel("What to change").press("Enter");
    await card.getByText("Rewritten as asked: Make it shorter", { exact: false }).waitFor();
    await shot("86-rewritten");
    await button(card, "Approve").click();
    await until(async () => (await g((id) => window.growmos.leads.get(id), (await lead("ann@example.test")).id)).messages.length === 3, "answer sent");
    await drawer.getByRole("list", { name: "Conversation" }).getByText("Rewritten as asked", { exact: false }).waitFor();
    await button(drawer, "Edit details").click();
    await drawer.getByRole("textbox", { name: "Company" }).fill("Ann's Bakery");
    await button(drawer, "Save details").click();
    await until(async () => (await lead("ann@example.test")).company === "Ann's Bakery", "details saved");
    await button(drawer, "Close").click();
  });

  await step("import: preview with a bad and a repeated row", async () => {
    await button(main, "Import").click();
    const imp = dialog("Import leads");
    await imp.getByText("Not a valid email address").waitFor();
    await imp.getByText("Listed twice in the file").waitFor();
    await imp.getByText("Already a lead").waitFor();
    assert.equal(await imp.getByRole("checkbox", { name: "Row 4: not-an-address" }).isDisabled(), true);
    assert.equal(await imp.getByRole("checkbox", { name: "Row 5: ann@example.test" }).isChecked(), false);
    await shot("87-import");
    await button(imp, "Import 2").click();
    await imp.getByText("2 added").waitFor();
    await button(imp, "Done").click();
    await main.getByRole("row", { name: "Open lead cara@example.test" }).getByText("No email yet").waitFor();
    await page.waitForTimeout(1500);
    assert.equal((await drafts()).filter((d) => d.kind === "first" && d.status === "pending").length, 0, "nothing is written by itself");
  });

  await step("Write email: the AI writes to the two ticked leads", async () => {
    for (const a of ["bo", "cara"]) await main.getByRole("checkbox", { name: `Select ${a}@example.test` }).check();
    await button(main, "Write email").click();
    const write = dialog("Write email to 2 leads");
    await write.getByRole("button", { name: "AI writes all", pressed: true }).waitFor();
    await shot("87b-write-email");
    await button(write, "Write 2 emails").click();
    await write.waitFor({ state: "detached" });
    await draftTo("bo@example.test", "pending");
    await draftTo("cara@example.test", "pending");
    await shot("88-leads");
  });

  await step("bulk: one of three fails and stays with its reason", async () => {
    writeFileSync(join(files, "gone.txt"), "x");
    await g(() => window.growmos.leads.add({ email: "dee@example.test", name: "Dee", description: "Florist", attachments: ["gone.txt"] }));
    await writeTo("dee@example.test");
    await draftTo("dee@example.test", "pending");
    rmSync(join(files, "gone.txt"));
    await nav("Approvals");
    const section = main.getByRole("region", { name: "Emails", exact: true });
    await section.getByRole("checkbox", { name: "All waiting" }).check();
    await button(section, "Approve 3").click();
    await email("dee@example.test").getByRole("alert").getByText("gone.txt", { exact: false }).waitFor();
    await isSent("bo@example.test");
    // Cara's is for later: approved and in the queue.
    await email("cara@example.test").getByText("Approved", { exact: true }).waitFor();
    assert.equal((await draftTo("dee@example.test")).status, "pending");
    await shot("89-bulk-failure");
  });

  await step("a new send time keeps the approval", async () => {
    const card = email("cara@example.test");
    await button(card, "Send time").click();
    const when = dialog("Send time");
    await when.getByRole("radio", { name: "Later" }).check();
    await when.getByLabel("Date and time").fill("2099-04-02T11:30");
    await button(when, "Set time").click();
    await when.waitFor({ state: "detached" });
    await card.getByText("2 Apr 2099 11:30").waitFor();
    assert.equal((await draftTo("cara@example.test")).status, "approved");
    // A past time is refused and nothing moves.
    await button(card, "Send time").click();
    await when.getByLabel("Date and time").fill("2001-01-01T10:00");
    await button(when, "Set time").click();
    await when.getByRole("alert").getByText("already passed", { exact: false }).waitFor();
    await button(when, "Cancel").click();
    await button(card, "Show").click();
    await card.getByRole("group", { name: "Email text" }).waitFor();
  });

  await step("an unknown outcome: check the mailbox, then send again with a warning", async () => {
    const d = await draftTo("cara@example.test", "approved");
    sql((db) =>
      db
        .prepare("UPDATE email_drafts SET status = 'unknown', message_id = '<lost@acme.test>', attempted_at = ?, send_at = ? WHERE id = ?")
        .run(new Date().toISOString(), new Date().toISOString(), d.id),
    );
    await reopen("Approvals");
    const card = email("cara@example.test");
    await card.getByText("May have been sent").waitFor();
    await button(card, "Check mailbox").click();
    await page.getByText("Not found in the mailbox").first().waitFor();
    await shot("90-unknown");
    await button(card, "Send again").click();
    const confirm = page.getByRole("alertdialog", { name: "Send again?" });
    await confirm.getByText("It may arrive twice.").waitFor();
    assert.equal(await button(confirm, "Cancel").evaluate((el) => el === document.activeElement), true);
    await button(confirm, "Send again").click();
    await isSent("cara@example.test");
  });

  await step("chat: a card with a time that is not a date, fixed and approved", async () => {
    await nav("Chat");
    const box = page.getByLabel("Message", { exact: true });
    await box.fill("Please add lead eve@example.test");
    await box.press("Enter");
    const card = main.getByRole("region", { name: "Proposal: Add leads" });
    await card.waitFor();
    sql((db) => {
      const row = db.prepare("SELECT id, plan FROM action_cards WHERE status = 'proposed'").get();
      const plan = JSON.parse(row.plan);
      plan.fields.find((f) => f.name === "send_at").value = "next friday";
      plan.blocked = '"next friday" isn\'t a date I can read. Use YYYY-MM-DD HH:MM.';
      db.prepare("UPDATE action_cards SET plan = ? WHERE id = ?").run(JSON.stringify(plan), row.id);
    });
    await reopen("Approvals");
    await card.getByRole("alert").getByText("isn't a date", { exact: false }).waitFor();
    assert.equal(await card.getByLabel("First email not before").inputValue(), "next friday");
    assert.equal(await button(card, "Add 1 lead").isDisabled(), true);
    await button(card, "Reject").scrollIntoViewIfNeeded();
    await shot("91-card-blocked");
    await card.getByLabel("First email not before").fill("2099-05-05 10:00");
    await button(card, "Add 1 lead").click();
    // It stays here with what happened until dismissed.
    await card.getByText("Added 1 lead.").waitFor();
    await card.getByText("Done", { exact: true }).waitFor();
    await button(card, "Dismiss").click();
    await card.waitFor({ state: "detached" });
    assert.ok((await lead("eve@example.test")).sendAt.startsWith("2099-05-0"));
    // The done card stays in the chat.
    await nav("Chat");
    await card.getByText("Added 1 lead.").waitFor();
  });

  await step("tools in the agent settings", async () => {
    await nav("Settings/Agent");
    const tools = main.getByRole("region", { name: "Tools" });
    const stop = tools.getByRole("switch", { name: "Stop leads" });
    await stop.click();
    await until(
      async () => (await g((id) => window.growmos.agentTools.list(id), agent.id)).some((t) => t.label === "Stop leads" && !t.enabled),
      "tool off",
    );
    await tools.scrollIntoViewIfNeeded();
    await shot("92-tools");
    await stop.click();
  });

  await step("stop selected leads; do-not-contact and settings", async () => {
    await nav("Leads");
    await main.getByRole("checkbox", { name: "Select dee@example.test" }).check();
    await button(main, "Stop").click();
    await until(async () => (await lead("dee@example.test")).status === "stopped", "stopped");
    await main.getByRole("row", { name: "Open lead dee@example.test" }).getByText("Stopped").waitFor();
    await button(main, "Stopped").click();
    await until(async () => (await main.getByRole("row", { name: /^Open lead/ }).count()) === 1, "filtered to the stopped one");
    await nav("Settings/Do not contact");
    const card = main.getByRole("region", { name: "Email", exact: true });
    await card.getByText("dee@example.test").waitFor();
    await card.getByLabel("Email to block").fill("no@example.test");
    await card.getByLabel("Email to block").press("Enter");
    await card.getByText("Added by you").waitFor();
    await card.getByRole("searchbox", { name: "Search do not contact" }).fill("no@");
    assert.equal(await card.getByText("dee@example.test").count(), 0);
    await button(card, "Remove no@example.test").click();
    await button(page.getByRole("alertdialog"), "Allow").click();
    await card.getByText("Added by you").waitFor({ state: "detached" });
    await card.getByRole("searchbox", { name: "Search do not contact" }).fill("");
    await nav("Settings/Follow-ups");
    await card.getByLabel("Second (days)").fill("4");
    await card.getByLabel("Second (days)").press("Enter");
    await until(async () => (await g(() => window.growmos.outreach.settings())).secondWaitDays === 4, "wait saved");
    await nav("Settings/Mailboxes");
    await button(card, "More: me@acme.test").click();
    await page.getByRole("menuitem", { name: "Daily limit" }).click();
    await dialog("Daily limit").getByRole("spinbutton").fill("120");
    await button(dialog("Daily limit"), "Save").click();
    await card.getByText("of 120 today", { exact: false }).waitFor();
    await button(card, "Test").click();
    await page.getByText("Mailbox works").first().waitFor();
    await shot("93-settings-email");
  });

  // ── The rules of approving ──────────────────────────────────────────

  const addLead = async (address, extra = {}) => {
    await g((x) => window.growmos.leads.add(x), { email: address, name: address.split("@")[0], description: "Florist", ...extra });
    await writeTo(address);
    const d = await draftTo(address, "pending");
    // Same text everywhere: cards of the same height take each other's place exactly.
    await g((x) => window.growmos.outreach.updateDraft({ id: x.id, revision: x.revision, subject: "Same", body: "Same text" }), d);
  };
  const statusOf = async (address) => (await g((id) => window.growmos.leads.get(id), (await lead(address)).id)).drafts.at(-1).status;
  const approveOn = (address) => button(email(address), "Approve");
  const enabled = (locator) => until(() => locator.isEnabled(), "enabled");
  const proposal = () => main.getByRole("region", { name: "Proposal: Add leads" }).last();
  const propose = async (address) => {
    await nav("Chat");
    const box = page.getByLabel("Message", { exact: true });
    await box.fill(`Please add lead ${address}`);
    await box.press("Enter");
    await until(async () => (await g(() => window.growmos.actions.list({ status: "proposed" }))).length === 1, "a proposal");
  };
  const editPlan = (change) =>
    sql((db) => {
      const row = db.prepare("SELECT id, plan FROM action_cards WHERE status = 'proposed'").get();
      const plan = JSON.parse(row.plan);
      change(plan);
      db.prepare("UPDATE action_cards SET plan = ? WHERE id = ?").run(JSON.stringify(plan), row.id);
    });
  /** Notes, for each button, whether it was off the moment it came on screen. */
  const watchNew = (region, names) =>
    g(
      ([label, wanted]) => {
        const seen = (window.__new = {});
        new MutationObserver((_, o) => {
          const card = [...document.querySelectorAll(`[aria-label="${label}"]`)].at(-1);
          if (!card) return;
          for (const b of card.querySelectorAll("button")) {
            const name = b.textContent.trim();
            if (wanted.includes(name) && !(name in seen)) seen[name] = b.disabled;
          }
          if (wanted.every((n) => n in seen)) o.disconnect();
        }).observe(document.body, { childList: true, subtree: true });
      },
      [region, names],
    );

  assert.ok(okLook, "a success toast was seen");

  await step("a card that just appeared can't be approved, skipped or rejected", async () => {
    await nav("Home");
    await addLead("gil@example.test");
    await watchNew("Email to gil@example.test", ["Approve", "Skip"]);
    await nav("Approvals");
    await enabled(approveOn("gil@example.test"));
    assert.deepEqual(await g(() => window.__new), { Approve: true, Skip: true });
    await propose("hal@example.test");
    await nav("Home");
    await watchNew("Proposal: Add leads", ["Add 1 lead", "Reject"]);
    await nav("Approvals");
    await enabled(button(proposal(), "Reject"));
    assert.deepEqual(await g(() => window.__new), { "Add 1 lead": true, Reject: true });
  });

  await step("the list above a proposal changes: it is off for a moment", async () => {
    await enabled(button(proposal(), "Reject"));
    await proposal().evaluate((card) => {
      window.__went = false;
      const reject = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Reject");
      new MutationObserver(() => reject.disabled && (window.__went = true)).observe(reject, { attributes: true });
    });
    await addLead("ida@example.test");
    await until(() => g(() => window.__went), "the proposal locked when an email came in above it");
  });

  await step("a half-typed time never becomes now; typed values survive leaving the page", async () => {
    editPlan((plan) => (plan.fields.find((f) => f.name === "send_at").value = "2099-05-05T10:00"));
    await reopen("Approvals");
    const time = proposal().getByLabel("First email not before");
    const about = proposal().getByRole("textbox", { name: "About them" });
    await about.fill("Typed by me");
    await enabled(button(proposal(), "Add 1 lead"));
    await time.focus();
    await page.keyboard.press("Delete");
    assert.equal(await time.evaluate((el) => el.validity.badInput), true);
    await button(proposal(), "Add 1 lead").click();
    await proposal().getByRole("alert").getByText("Finish the time, or clear it.").waitFor();
    assert.equal(await lead("hal@example.test"), undefined);
    await reopen("Approvals");
    assert.equal(await time.inputValue(), "2099-05-05T10:00");
    assert.equal(await about.inputValue(), "Typed by me");
    // A finished time is kept like any other value.
    await time.fill("2099-08-08T09:00");
    await reopen("Approvals");
    assert.equal(await time.inputValue(), "2099-08-08T09:00");

    // The same in the send time window.
    const before = (await draftTo("gil@example.test")).sendAt;
    await button(email("gil@example.test"), "Send time").click();
    const when = dialog("Send time");
    await when.getByRole("radio", { name: "Later" }).check();
    await when.getByLabel("Date and time").focus();
    await page.keyboard.type("12");
    assert.equal(await button(when, "Set time").getAttribute("aria-disabled"), "true");
    await button(when, "Set time").click({ force: true });
    await page.waitForTimeout(500);
    assert.equal((await draftTo("gil@example.test")).sendAt, before);
    await button(when, "Cancel").click();

    // And in a lead's details, which also survive closing the drawer.
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead gil@example.test" }).click();
    const drawer = page.getByRole("dialog");
    await button(drawer, "Edit details").click();
    await drawer.getByRole("textbox", { name: "Company" }).fill("Gil & Co");
    const notBefore = drawer.getByLabel("Not before");
    const was = await notBefore.inputValue();
    await notBefore.focus();
    await page.keyboard.press("Delete");
    await button(drawer, "Save details").click();
    // The browser stops the form and says the date is incomplete.
    await page.waitForTimeout(500);
    assert.equal((await lead("gil@example.test")).company, "");
    await button(drawer, "Close").click();
    await drawer.waitFor({ state: "detached" });
    await nav("Home");
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead gil@example.test" }).click();
    assert.equal(await drawer.getByRole("textbox", { name: "Company" }).inputValue(), "Gil & Co");
    assert.equal(await notBefore.inputValue(), was);
    await button(drawer, "Save details").click();
    await until(async () => (await lead("gil@example.test")).company === "Gil & Co", "saved");
    await button(drawer, "Close").click();
  });

  await step("a proposal done in part stays, says what was left out, with a warning look", async () => {
    await nav("Approvals");
    editPlan((plan) => {
      plan.approveLabel = "Add 2 leads";
      const rows = plan.fields.find((f) => f.type === "items").value;
      const cells = { email: "jo@example.test", name: "Jo", company: "", description: "Baker" };
      rows.push({ key: "x1", cells, include: true, ok: true, note: "" });
      rows.push({ key: "x2", cells: { ...cells, email: "nope" }, include: false, ok: false, note: "Not a valid email address" });
    });
    await reopen("Approvals");
    await proposal().getByText("Not a valid email address").waitFor();
    // Added behind the card's back, so it is skipped.
    await g(() => window.growmos.leads.add({ email: "jo@example.test", name: "Jo", description: "Baker" }));
    await enabled(button(proposal(), "Add 2 leads"));
    await button(proposal(), "Add 2 leads").click();
    await proposal().getByText("Partly done").waitFor();
    await proposal().getByText("Skipped:", { exact: false }).waitFor();
    await proposal().getByText("nope: Not a valid email address").waitFor();
    assert.notEqual(await look("Skipped: jo@example.test"), okLook);
    await proposal().scrollIntoViewIfNeeded();
    await shot("100-partly-done");
    await enabled(button(proposal(), "Dismiss"));
    await button(proposal(), "Dismiss").click();
    await proposal().waitFor({ state: "detached" });
  });

  await step("a proposal where nothing can be done stays open with the reason and the edits", async () => {
    await propose("kim@example.test");
    await nav("Approvals");
    const about = proposal().getByRole("textbox", { name: "About them" });
    await about.fill("My own words");
    await g(() => window.growmos.leads.add({ email: "kim@example.test", name: "Kim", description: "Baker" }));
    await enabled(button(proposal(), "Add 1 lead"));
    await button(proposal(), "Add 1 lead").click();
    await proposal().getByRole("alert").getByText("No leads were added", { exact: false }).waitFor();
    assert.equal(await about.inputValue(), "My own words");
    await enabled(button(proposal(), "Reject"));
    await button(proposal(), "Reject").click();
    await proposal().waitFor({ state: "detached" });
  });

  await step("a double click approves once and never the card that moved up", async () => {
    // Clear what the steps above left waiting, for a known list.
    for (const d of await drafts()) if (d.status === "pending") await g((x) => window.growmos.outreach.skip(x.id, x.revision), d);
    for (const a of ["lea@example.test", "max@example.test", "ned@example.test"]) await addLead(a);
    await reopen("Approvals");
    await enabled(approveOn("lea@example.test"));
    const at = await approveOn("lea@example.test").boundingBox();
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    const under = () => g(([x, y]) => document.elementFromPoint(x, y)?.closest("section")?.getAttribute("aria-label"), [x, y]);
    await page.mouse.click(x, y);
    await until(async () => (await under()) === "Email to max@example.test", "the next card under the pointer");
    // A second, separate click straight away.
    await page.mouse.click(x, y);
    await page.waitForTimeout(500);
    assert.equal(await statusOf("max@example.test"), "pending");
    // The second half of a double click, even after the card is ready again.
    await enabled(approveOn("max@example.test"));
    await page.waitForTimeout(1500);
    assert.equal(await under(), "Email to max@example.test");
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(500);
    assert.equal(await statusOf("max@example.test"), "pending");
    await isSent("lea@example.test");
  });

  await step("skip moves the keyboard to the next card", async () => {
    await enabled(button(email("max@example.test"), "Skip"));
    await button(email("max@example.test"), "Skip").click();
    await until(async () => (await statusOf("max@example.test")) === "skipped", "skipped");
    await until(() => email("ned@example.test").evaluate((el) => el === document.activeElement), "focus on the next card");
  });

  await step("a ticked email that changes is not approved with the others", async () => {
    await addLead("oli@example.test");
    await reopen("Approvals");
    const section = main.getByRole("region", { name: "Emails", exact: true });
    await section.getByRole("checkbox", { name: "All waiting" }).check();
    await button(section, "Approve 2").waitFor();
    const d = await draftTo("oli@example.test", "pending");
    await g((x) => window.growmos.outreach.updateDraft({ id: x.id, revision: x.revision, body: "Changed after the tick" }), d);
    await email("oli@example.test").getByText("Changed", { exact: true }).waitFor();
    await button(section, "Approve 1").click();
    await isSent("ned@example.test");
    assert.equal(await statusOf("oli@example.test"), "pending");
  });

  await step("Use new drops the typed text; a typed rewrite instruction is kept", async () => {
    const card = email("oli@example.test");
    await button(card, "Rewrite").click();
    await card.getByLabel("What to change").fill("Warmer");
    await button(card, "Rewrite").click();
    await button(card, "Edit").click();
    const text = card.getByRole("textbox", { name: "Text" });
    await text.fill("Mine");
    const d = await draftTo("oli@example.test", "pending");
    await g((x) => window.growmos.outreach.updateDraft({ id: x.id, revision: x.revision, body: "Theirs" }), d);
    await card.getByText("This email changed while you were editing.").waitFor();
    await button(card, "Use new").click();
    assert.equal(await text.inputValue(), "Theirs");
    await button(card, "Cancel").click();
    await button(card, "Rewrite").click();
    assert.equal(await card.getByLabel("What to change").inputValue(), "Warmer");
    await button(card, "Rewrite").click();
  });

  await step("send time for several: nothing chosen until the owner picks", async () => {
    await addLead("pia@example.test");
    await reopen("Approvals");
    const section = main.getByRole("region", { name: "Emails", exact: true });
    await section.getByRole("checkbox", { name: "All waiting" }).check();
    await button(section, "Set send time").click();
    const when = dialog(/^Send time/);
    assert.equal(await when.getByRole("radio", { checked: true }).count(), 0);
    assert.equal(await button(when, "Set time").getAttribute("aria-disabled"), "true");
    await when.getByRole("radio", { name: "Later" }).check();
    await when.getByLabel("Date and time").fill("2099-06-07T08:15");
    await button(when, "Set time").click();
    await when.waitFor({ state: "detached" });
    for (const a of ["oli@example.test", "pia@example.test"]) await email(a).getByText("7 Jun 2099 08:15").waitFor();
  });

  await step("It was sent: marked, not sent again", async () => {
    const d = await draftTo("oli@example.test", "pending");
    sql((db) =>
      db
        .prepare("UPDATE email_drafts SET status = 'unknown', account_id = (SELECT id FROM mail_accounts WHERE email = 'me@acme.test'), message_id = '<gone@acme.test>', attempted_at = ?, send_at = ? WHERE id = ?")
        .run(new Date().toISOString(), new Date().toISOString(), d.id),
    );
    await reopen("Approvals");
    await enabled(button(email("oli@example.test"), "Check mailbox"));
    await button(email("oli@example.test"), "Check mailbox").click();
    await page.getByText("Not found in the mailbox").first().waitFor();
    assert.notEqual(await look("Not found in the mailbox"), okLook);
    await enabled(button(email("oli@example.test"), "It was sent"));
    await button(email("oli@example.test"), "It was sent").click();
    await isSent("oli@example.test");
  });

  await step("two mailboxes: changing it changes From and takes the approval back", async () => {
    const two = await g(() =>
      window.growmos.mail.connect({
        provider: "imap",
        email: "two@acme.test",
        senderName: "Sam Two",
        password: "test",
        username: "sam.two",
        imapHost: "imap.acme.test",
        imapPort: 1993,
        smtpHost: "smtp.acme.test",
        smtpPort: 2587,
        smtpSecurity: "starttls",
      }),
    );
    await reopen("Approvals");
    const card = email("pia@example.test");
    await enabled(button(card, "Approve"));
    await button(card, "Approve").click();
    await card.getByText("Approved", { exact: true }).waitFor();
    await enabled(button(card, "Edit"));
    await button(card, "Edit").click();
    await card.getByRole("combobox", { name: "From" }).selectOption(two.id);
    await enabled(button(card, "Save"));
    await button(card, "Save").click();
    await card.getByText("Sam Two <two@acme.test>").waitFor();
    assert.equal(await statusOf("pia@example.test"), "pending");
    await enabled(button(card, "Approve"));
  });

  await step("a broken mailbox: Needs reconnect, filled in as before", async () => {
    sql((db) => db.prepare("UPDATE mail_accounts SET status = 'error', last_error = 'Sign in again' WHERE email = 'two@acme.test'").run());
    await reopen("Approvals");
    const card = email("pia@example.test");
    await card.getByText("Needs reconnect: two@acme.test").waitFor();
    assert.equal(await card.getByText("No mailbox").count(), 0);
    await shot("101-reconnect");
    await button(card, "Reconnect").click();
    const form = dialog(/^Connect Other/);
    assert.equal(await form.getByRole("button", { name: "Advanced" }).getAttribute("aria-expanded"), "true");
    for (const [label, value] of [
      ["Username", "sam.two"],
      ["IMAP server", "imap.acme.test"],
      ["IMAP port", "1993"],
      ["SMTP server", "smtp.acme.test"],
      ["SMTP port", "2587"],
      ["Security", "starttls"],
    ])
      assert.equal(await form.getByLabel(label).inputValue(), value, label);
    await form.getByLabel("Password").fill("test");
    await button(form, "Connect").click();
    await form.waitFor({ state: "detached" });
    const again = (await g(() => window.growmos.mail.accounts())).find((a) => a.email === "two@acme.test");
    assert.equal(again.status, "ok");
    assert.deepEqual(again.server, {
      username: "sam.two",
      imapHost: "imap.acme.test",
      imapPort: 1993,
      smtpHost: "smtp.acme.test",
      smtpPort: 2587,
      smtpSecurity: "starttls",
    });
  });

  await step("an attachment survives Save and approve", async () => {
    await addLead("quin@example.test");
    await reopen("Approvals");
    const card = email("quin@example.test");
    await enabled(button(card, "Edit"));
    await button(card, "Edit").click();
    await button(card, "Attach").click();
    await card.getByText(/^Price list.*\.pdf$/).waitFor();
    await enabled(button(card, "Save and approve"));
    await button(card, "Save and approve").click();
    await isSent("quin@example.test");
    const id = (await lead("quin@example.test")).id;
    const row = sql((db) => db.prepare("SELECT attachments FROM email_drafts WHERE lead_id = ? AND status = 'sent'").get(id));
    assert.match(JSON.parse(row.attachments).join(), /^Price list.*\.pdf$/);
  });

  await step("bulk stop says how many stayed; a big import is paged; focus after Import and Providers", async () => {
    await nav("Leads");
    await button(main, "All").click();
    await main.getByRole("checkbox", { name: "Select dee@example.test" }).check();
    await main.getByRole("checkbox", { name: "Select quin@example.test" }).check();
    await button(main, "Stop").click();
    await page.getByText("1 stopped, 1 not changed").first().waitFor();
    assert.notEqual(await look("1 stopped, 1 not changed"), okLook);
    writeFileSync(csv, ["to,name,description", ...Array.from({ length: 150 }, (_, i) => `p${i}@big.test,P${i},Shop`)].join("\n"));
    await button(main, "Import").click();
    const imp = dialog("Import leads");
    await imp.getByText("1 / 2").waitFor();
    assert.equal(await imp.getByRole("row").count(), 101);
    await button(imp, "Next rows").click();
    await imp.getByRole("checkbox", { name: /p149@big.test/ }).uncheck();
    await button(imp, "Previous rows").click();
    await button(imp, "Import 149").waitFor();
    await button(imp, "Cancel").click();
    writeFileSync(csv, "to,name,description\nrae@example.test,Rae,Shop");
    await button(main, "Import").click();
    await button(imp, "Import 1").click();
    await until(() => button(imp, "Done").evaluate((el) => el === document.activeElement), "focus on Done");
    await button(imp, "Done").click();
    await nav("Settings/Mailboxes");
    await button(main, "Connect mailbox").click();
    await dialog("Connect mailbox").getByRole("button", { name: "Gmail" }).click();
    await button(dialog("Connect Gmail"), "Providers").click();
    await until(
      () => dialog("Connect mailbox").getByRole("button", { name: "Gmail" }).evaluate((el) => el === document.activeElement),
      "focus back on Gmail",
    );
    await page.keyboard.press("Escape");
  });

  await step("Leads: a failed first read shows the error and Try again", async () => {
    await nav("Home");
    await app.evaluate(({ ipcMain }) => {
      globalThis.__list = ipcMain._invokeHandlers.get("leads:list");
      ipcMain._invokeHandlers.set("leads:list", () => ({ ok: false, error: "Could not read your leads." }));
    });
    await nav("Leads");
    await main.getByRole("alert").getByText("Could not read your leads.").waitFor();
    await app.evaluate(({ ipcMain }) => void ipcMain._invokeHandlers.set("leads:list", globalThis.__list));
    await button(main, "Try again").click();
    await main.getByRole("table", { name: "Leads" }).waitFor();
  });

  await step("900x600: leads, approvals, drawer, import, settings, connect", async () => {
    await g(() => window.growmos.leads.add({ email: "fay.with.a.rather.long.address@example-company.test", name: "Fay Longname-Worthington", description: "Photographer" }));
    await writeTo("fay.with.a.rather.long.address@example-company.test");
    await draftTo("fay.with.a.rather.long.address@example-company.test", "pending");
    await size(900, 600);
    const noSideScroll = async () =>
      assert.equal(await main.evaluate((el) => el.scrollWidth - el.clientWidth), 0, "the page scrolls sideways");
    await nav("Leads");
    await button(main, "All").click();
    await main.getByRole("row", { name: /^Open lead fay/ }).waitFor();
    await noSideScroll();
    await shot("94-small-leads");
    await main.getByRole("row", { name: /^Open lead fay/ }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).waitFor();
    await shot("95-small-drawer");
    await page.keyboard.press("Escape");
    await nav("Approvals");
    await email("fay.with.a.rather.long.address@example-company.test").waitFor();
    await noSideScroll();
    await shot("96-small-approvals");
    await button(email("fay.with.a.rather.long.address@example-company.test"), "Edit").click();
    await button(email("fay.with.a.rather.long.address@example-company.test"), "Save and approve").scrollIntoViewIfNeeded();
    await shot("97-small-editing");
    await nav("Leads");
    await button(main, "Import").click();
    await dialog("Import leads").waitFor();
    await shot("98-small-import");
    await button(dialog("Import leads"), "Cancel").click();
    await nav("Settings/Mailboxes");
    await button(main, "Connect mailbox").click();
    await dialog("Connect mailbox").getByRole("button", { name: /Other/ }).click();
    assert.equal(
      await dialog(/^Connect Other/).locator("form").evaluate((el) => el.parentElement.scrollWidth - el.parentElement.clientWidth),
      0,
      "the dialog scrolls sideways",
    );
    await shot("99-small-connect");
    await page.keyboard.press("Escape");
    await noSideScroll();
  });

  assert.deepEqual(errors, [], "renderer errors");
} catch (err) {
  await page.screenshot({ path: join(shots, "outreach-failure.png") }).catch(() => {});
  if (errors.length) console.log(errors);
  throw err;
} finally {
  await app.close();
}
console.log("Outreach screens: all steps passed");
