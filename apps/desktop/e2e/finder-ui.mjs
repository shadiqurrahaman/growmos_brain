// Clicks through the lead finder screens (dialog, strip, results, adding, dismissing, proposal cards) with the
// built-in test AI and a web in memory. No network, no key, nothing leaves the PC.
// Run after `npm run build`: node e2e/finder-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-finder-ui-"));

const app = await electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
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
/** A page of the base, or the Leads tab of the Outreach page. */
const nav = async (name) => {
  if (name !== "Leads") return menu(name).click();
  await menu("Outreach").click();
  await main.getByRole("tab", { name, exact: true }).click();
};
const leadsPage = async () => {
  await nav("Home");
  await nav("Leads");
};
const dialog = (name) => page.getByRole("dialog", { name });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const enabled = (locator) => until(() => locator.isEnabled(), "enabled");
const press = async (scope, name) => {
  await enabled(button(scope, name));
  await button(scope, name).click();
};
const toast = (text) => page.locator(".fui-Toast", { hasText: text }).last();
const look = (text) => toast(text).locator(".fui-ToastTitle__media").evaluate((el) => getComputedStyle(el).color);
const focused = (locator) => until(() => locator.evaluate((el) => el === document.activeElement), "focus");
const sql = (run) => {
  const db = new DatabaseSync(join(tmp, "data", "growmos.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return run(db);
  } finally {
    db.close();
  }
};
const searches = () => g(() => window.growmos.finder.list());
const numbers = () => g(() => window.growmos.outreach.numbers());
const leads = async () => (await g(() => window.growmos.leads.list({ perPage: 100 }))).leads;
/** Tells the screens something changed, without changing anything. */
const ping = async () => {
  const id = (await searches())[0].id;
  await g((s) => window.growmos.finder.dismiss(s, []), id);
};
const row = (db, id, patch) => {
  const now = new Date().toISOString();
  const all = { id, who: "bakeries", place: "Leeds", wanted: 3, status: "done", seen: 1, created_at: now, ...patch };
  const keys = Object.keys(all);
  db.prepare(`INSERT INTO lead_searches (${keys.join()}) VALUES (${keys.map(() => "?").join()})`).run(...keys.map((k) => all[k]));
};
const runSearch = async (who, where) => {
  const s = await g((x) => window.growmos.finder.start(x), { who, where });
  await until(async () => (await searches()).find((x) => x.id === s.id).status === "done", "search done");
  return s.id;
};
/** Answers an engine call with something the test AI can't produce; `null` puts the real one back. */
const answer = (channel, result) =>
  app.evaluate(
    ({ ipcMain }, [name, value]) => {
      const kept = (globalThis.__real ??= new Map());
      if (!kept.has(name)) kept.set(name, ipcMain._invokeHandlers.get(name));
      const real = kept.get(name);
      ipcMain._invokeHandlers.set(name, value ? async (e, ...a) => ({ ok: true, value: { ...(await real(e, ...a)).value, ...value } }) : real);
    },
    [channel, result],
  );
/** Notes, for each button, whether it was off the moment it came on screen. */
const watchNew = (label, names) =>
  g(
    ([name, wanted]) => {
      const seen = (window.__new = {});
      new MutationObserver((_, o) => {
        for (const el of document.querySelectorAll(name)) {
          for (const b of el.querySelectorAll("button")) {
            const text = b.textContent.trim().replace(/ \d+ leads?$/, "");
            if (wanted.includes(text) && !(text in seen)) seen[text] = b.disabled;
          }
        }
        if (wanted.every((n) => n in seen)) o.disconnect();
      }).observe(document.body, { childList: true, subtree: true });
    },
    [label, names],
  );
const opened = () => g(() => window.__opened?.splice(0));
const catchLinks = () => g(() => void ((window.__opened = []), (window.open = (url) => void window.__opened.push(url))));
const dblclick = async (locator) => {
  const at = await locator.boundingBox();
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  await page.mouse.click(x, y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
};

const result = (name) => main.getByRole("row", { name, exact: true });
const tick = (name) => main.getByRole("checkbox", { name: `Select ${name}`, exact: true });
const find = () => dialog("Find leads");
let first;
let okLook;

try {
  await step("the dialog says what a search may use; Start waits for who and where; typing is kept", async () => {
    await g(() => window.growmos.plugins.enable("outreach"));
    await g(() => window.growmos.mail.connect({ provider: "gmail", email: "me@acme.test", password: "test", senderName: "Sam" }));
    await nav("Leads");
    await watchNew('[role="dialog"]', ["Start"]);
    await press(main, "Find leads");
    const cost = find().getByRole("group", { name: "Cost" });
    await cost.getByText("At most 27 AI calls. Your AI provider charges web searches extra.").waitFor();
    await cost.getByText("0 of 5 today").waitFor();
    assert.deepEqual(await g(() => window.__new), { Start: true });
    assert.equal(await button(find(), "Start").isDisabled(), true);
    await find().getByRole("textbox", { name: "Who" }).fill("dental clinics");
    assert.equal(await button(find(), "Start").isDisabled(), true);
    await find().getByRole("textbox", { name: "Where" }).fill("Bristol");
    await enabled(button(find(), "Start"));
    await find().getByRole("textbox", { name: "Also" }).fill("family run");
    await press(find(), "Cancel");
    await leadsPage();
    // Filled in already, so only the first moment keeps a second click from starting it.
    await g(() => {
      new MutationObserver((_, o) => {
        const cost = document.querySelector('[role="dialog"] [aria-label="Cost"]');
        if (!cost) return;
        window.__atOpen = [...cost.closest('[role="dialog"]').querySelectorAll("button")].find((b) => b.textContent.trim() === "Start").disabled;
        o.disconnect();
      }).observe(document.body, { childList: true, subtree: true });
    });
    await press(main, "Find leads");
    await find().getByRole("group", { name: "Cost" }).waitFor();
    assert.equal(await g(() => window.__atOpen), true);
    assert.equal(await find().getByRole("textbox", { name: "Who" }).inputValue(), "dental clinics");
    assert.equal(await find().getByRole("textbox", { name: "Also" }).inputValue(), "family run");
    await find().getByRole("spinbutton", { name: "How many" }).focus();
    await page.keyboard.type("1e");
    await press(find(), "Start");
    await find().getByRole("alert").getByText("Finish the number, or clear it.").waitFor();
    assert.equal((await searches()).length, 0);
    await find().getByRole("spinbutton", { name: "How many" }).fill("40");
    await press(find(), "Start");
    await find().getByRole("alert").getByText("Choose between 1 and 25", { exact: false }).waitFor();
    await find().getByRole("spinbutton", { name: "How many" }).fill("");
    await shot("130-find-dialog");
    await press(find(), "Cancel");
  });

  await step("no AI key: the reason and Settings; the day's limit: the reason and no Start", async () => {
    await answer("finder:options", { available: false, reason: "Add your AI key in Settings." });
    await press(main, "Find leads");
    await find().getByText("Add your AI key in Settings.").waitFor();
    await page.waitForTimeout(900);
    assert.equal(await button(find(), "Start").isDisabled(), true);
    await press(find(), "Settings");
    await main.getByRole("heading", { name: "Settings" }).waitFor();
    await answer("finder:options", null);
    sql((db) => [1, 2, 3, 4, 5].forEach((n) => row(db, `limit-${n}`)));
    await nav("Leads");
    await press(main, "Find leads");
    await find().getByText("You've used today's 5 searches. Try again tomorrow.").waitFor();
    await find().getByText("5 of 5 today").waitFor();
    await page.waitForTimeout(900);
    assert.equal(await button(find(), "Start").isDisabled(), true);
    assert.equal(await button(find(), "Settings").count(), 0);
    await shot("131-limit");
    await press(find(), "Cancel");
    sql((db) => db.prepare("DELETE FROM lead_searches").run());
  });

  await step("start; the strip reports the finished search without opening it", async () => {
    await leadsPage();
    await press(main, "Find leads");
    await press(find(), "Start");
    await find().waitFor({ state: "detached" });
    await toast("Searching").waitFor();
    okLook = await look("Searching");
    const strip = main.getByRole("status", { name: "Search result" });
    await strip.getByText("Search finished: 3 found").waitFor();
    first = (await searches())[0].id;
    assert.equal((await searches()).length, 1);
    await page.waitForTimeout(500);
    assert.equal((await numbers()).newSearches, 1);
    await shot("132-strip-finished");
    // A new search starts with an empty form.
    await press(main, "Find leads");
    assert.equal(await find().getByRole("textbox", { name: "Who" }).inputValue(), "");
    await press(find(), "Cancel");
    await press(strip, "Open");
    await result("Bright Smile Dental").waitFor();
    await until(async () => (await numbers()).newSearches === 0, "seen");
  });

  await step("results: only ready ones can be ticked; links open as given", async () => {
    const bright = result("Bright Smile Dental");
    await bright.getByText("anna.berg@bright-smile.example.test").waitFor();
    await bright.getByText("Anna Berg, Owner").waitFor();
    await bright.getByText("AI: Fake reason: they match the request.").waitFor();
    assert.equal(await tick("Quiet Dental").isDisabled(), true);
    await result("Quiet Dental").getByText("No email").waitFor();
    await catchLinks();
    await button(bright, "Seen here").click();
    await button(bright, "Source").click();
    await button(bright, "Bright Smile Dental").click();
    assert.deepEqual(await opened(), [
      "https://bright-smile.example.test/team",
      "https://directory.example.test/bright-smile",
      "https://bright-smile.example.test/",
    ]);
    await press(main, "Ready 2");
    await result("Quiet Dental").waitFor({ state: "detached" });
    await press(main, "All 3");
    await result("Quiet Dental").waitFor();
    await main.getByRole("checkbox", { name: "Select all" }).check();
    await button(main, "Add 2 leads").waitFor();
    assert.equal(await tick("Quiet Dental").isChecked(), false);
    await shot("133-results");
  });

  await step("a result that changes state loses its tick", async () => {
    const oak = (state) => sql((db) => db.prepare("UPDATE lead_candidates SET state = ? WHERE company = 'Oak Dental'").run(state));
    oak("already_lead");
    await ping();
    await result("Oak Dental").getByText("Already a lead").waitFor();
    await button(main, "Add 1 lead").waitFor();
    oak("ready");
    await ping();
    await result("Oak Dental").getByText("Ready").waitFor();
    assert.equal(await tick("Oak Dental").isChecked(), false);
    await enabled(tick("Oak Dental"));
    await tick("Oak Dental").check();
    await button(main, "Add 2 leads").waitFor();
    // The running line above the buttons goes away: they move, and are off as they do.
    sql((db) => db.prepare("UPDATE lead_searches SET status = 'running' WHERE id = ?").run(first));
    await ping();
    await main.getByRole("status", { name: "Search running" }).waitFor();
    await enabled(button(main, "Add 2 leads"));
    await g(() => {
      new MutationObserver((_, o) => {
        if (document.querySelector('[aria-label="Search running"]')) return;
        window.__atMove = [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Add 2 leads")?.disabled;
        o.disconnect();
      }).observe(document.body, { childList: true, subtree: true });
    });
    sql((db) => db.prepare("UPDATE lead_searches SET status = 'done' WHERE id = ?").run(first));
    await ping();
    await main.getByRole("status", { name: "Search running" }).waitFor({ state: "detached" });
    assert.equal(await g(() => window.__atMove), true);
  });

  await step("add: off as the dialog opens, adds once, and says who was skipped and why", async () => {
    // An address whose domain is only checked when adding, and turns out to take no mail.
    sql((db) => db.prepare("UPDATE lead_candidates SET email = 'omar@no-mail.example.test', mail_checked = 0 WHERE company = 'Oak Dental'").run());
    await watchNew('[role="dialog"]', ["Add"]);
    await press(main, "Add 2 leads");
    const add = dialog("Add 2 leads");
    await add.waitFor();
    assert.deepEqual(await g(() => window.__new), { Add: true });
    await add.getByLabel("Not before").focus();
    await page.keyboard.type("12");
    await press(add, "Add 2 leads");
    await add.getByRole("alert").getByText("Finish the time, or clear it.").waitFor();
    assert.equal((await leads()).length, 0);
    await add.getByLabel("Not before").fill("2030-01-07T10:00");
    await shot("134-add-dialog");
    await enabled(button(add, "Add 2 leads"));
    await app.evaluate(({ ipcMain }) => {
      const real = ipcMain._invokeHandlers.get("finder:add");
      globalThis.__adds = 0;
      // Slow, so the second click of the double click comes while the first is still under way.
      ipcMain._invokeHandlers.set("finder:add", async (e, ...a) => (globalThis.__adds++, await new Promise((done) => setTimeout(done, 800)), real(e, ...a)));
    });
    await dblclick(button(add, "Add 2 leads"));
    await add.waitFor({ state: "detached" });
    await toast("1 added, 1 skipped").waitFor();
    assert.notEqual(await look("1 added, 1 skipped"), okLook);
    const panel = main.getByRole("region", { name: "Added" });
    await panel.getByText("Oak Dental: That address can't receive email.").waitFor();
    await focused(main.getByRole("heading", { name: "dental clinics · Bristol" }));
    await result("Bright Smile Dental").getByText("Added", { exact: true }).waitFor();
    assert.equal(await tick("Bright Smile Dental").isDisabled(), true);
    assert.equal((await leads()).length, 1);
    assert.equal(await app.evaluate(() => globalThis.__adds), 1);
    await shot("135-added");
    await leadsPage();
    await press(main, "Searches");
    await focused(main.getByRole("heading", { name: "Searches" }));
    await main.getByRole("group", { name: "Searches" }).getByRole("button", { name: /dental clinics/ }).click();
    await panel.getByText("1 added").waitFor();
    await press(panel, "Close");
    await panel.waitFor({ state: "detached" });
  });

  await step("the added lead: 'Found here' opens its page", async () => {
    await nav("Leads");
    await main.getByRole("row", { name: "Open lead anna.berg@bright-smile.example.test" }).click();
    const drawer = page.getByRole("dialog").first();
    await catchLinks();
    await drawer.getByRole("button", { name: "Found here" }).click();
    assert.deepEqual(await opened(), ["https://bright-smile.example.test/team"]);
    await button(drawer, "Close").click();
    // Results were looked at last; "Next meeting" on Home still means the leads.
    const at = new Date(Date.now() + 86_400_000).toISOString();
    sql((db) => db.prepare("INSERT INTO meetings (id, lead_id, start_at, end_at, created_at, updated_at) SELECT 'e2e-meeting', id, ?, ?, ?, ? FROM leads").run(at, at, at, at));
    await press(main, "Searches");
    await main.getByRole("group", { name: "Searches" }).getByRole("button", { name: /dental clinics/ }).click();
    await main.getByRole("heading", { name: "dental clinics · Bristol" }).waitFor();
    await nav("Home");
    await main.getByRole("button", { name: /^Next meeting: / }).click();
    await main.getByRole("row", { name: "Open lead anna.berg@bright-smile.example.test" }).waitFor();
    sql((db) => db.prepare("DELETE FROM meetings").run());
  });

  await step("dismiss leaves the result out, with the keyboard still on the page", async () => {
    // The addresses of the first search are leads by now: forget them, so the next one finds them ready again.
    sql((db) => db.prepare("DELETE FROM leads").run());
    const second = await runSearch("dentists", "Bath");
    await leadsPage();
    await main.getByRole("status", { name: "Search result" }).getByRole("button", { name: "Open" }).click();
    await main.getByRole("heading", { name: "dentists · Bath" }).waitFor();
    const states = async () => (await g((id) => window.growmos.finder.get(id), second)).candidates.map((c) => c.state);
    await enabled(tick("Oak Dental"));
    await tick("Oak Dental").check();
    await tick("Bright Smile Dental").check();
    await press(main, "Dismiss 2");
    await result("Oak Dental").getByText("Dismissed").waitFor();
    await shot("144-dismissed");
    await button(toast("2 dismissed"), "Undo").click();
    await result("Oak Dental").getByText("Ready").waitFor();
    assert.deepEqual(await states(), ["ready", "ready", "no_email"]);
    // Noticed later: each dismissed row has its own way back.
    await enabled(tick("Oak Dental"));
    await tick("Oak Dental").check();
    await watchNew('tr[aria-label="Oak Dental"]', ["Restore"]);
    await press(main, "Dismiss 1");
    await button(main, "Restore Oak Dental").waitFor();
    assert.deepEqual(await g(() => window.__new), { Restore: true });
    await press(main, "Restore Oak Dental");
    await result("Oak Dental").getByText("Ready").waitFor();
    assert.deepEqual(await states(), ["ready", "ready", "no_email"]);
    await enabled(tick("Oak Dental"));
    await tick("Oak Dental").check();
    await press(main, "Dismiss 1");
    await result("Oak Dental").getByText("Dismissed").waitFor();
    assert.equal(await tick("Oak Dental").isDisabled(), true);
    await focused(main.getByRole("heading", { name: "dentists · Bath" }));
    const found = await g((id) => window.growmos.finder.get(id), second);
    assert.deepEqual(found.candidates.map((c) => c.state), ["ready", "dismissed", "no_email"]);
  });

  await step("a running search: step and count on the strip, Stop", async () => {
    sql((db) => row(db, "running", { who: "florists", place: "York", status: "running", seen: 0, step: "Searching the web" }));
    await nav("Leads");
    await watchNew('[aria-label="Search running"]', ["Stop"]);
    await ping();
    const strip = main.getByRole("status", { name: "Search running" });
    await strip.getByText("Searching the web · 0 found").waitFor();
    sql((db) => db.prepare("UPDATE lead_searches SET step = 'Reading <b>Petal</b> (1 of 3)' WHERE id = 'running'").run());
    await ping();
    // Words from the web stay words.
    await strip.getByText("Reading <b>Petal</b> (1 of 3) · 0 found").waitFor();
    assert.deepEqual(await g(() => window.__new), { Stop: true });
    await shot("136-strip-running");
    await press(strip, "Stop");
    await main.getByRole("status", { name: "Search result" }).getByText("Search stopped: 0 found").waitFor();
    assert.equal((await searches()).find((x) => x.id === "running").status, "stopped");
    assert.equal(await strip.count(), 0);
    // The same from inside its results.
    sql((db) => row(db, "inside", { who: "cafes", place: "Ely", status: "running", seen: 0, step: "Listing companies" }));
    await ping();
    await watchNew('[aria-label="Search running"]', ["Stop"]);
    await press(strip, "Open");
    await main.getByRole("heading", { name: "cafes · Ely" }).waitFor();
    await strip.getByText("Listing companies · 0 found").waitFor();
    assert.deepEqual(await g(() => window.__new), { Stop: true });
    await press(strip, "Stop");
    await main.getByText("Stopped", { exact: true }).waitFor();
    await focused(main.getByRole("heading", { name: "cafes · Ely" }));
  });

  await step("a model that can't search: said on the strip and in the results, with AI settings", async () => {
    const why = "This model can't search the web. Choose another: recent Claude, OpenAI, Google Gemini (2.0 or newer) and OpenRouter models can.";
    sql((db) => row(db, "nosearch", { who: "gyms", place: "Hull", status: "failed", seen: 0, error: why, created_at: new Date().toISOString() }));
    await leadsPage();
    const strip = main.getByRole("status", { name: "Search result" });
    await strip.getByText(`Search failed: ${why}`).waitFor();
    await press(strip, "Open");
    await main.getByRole("alert").getByText(why).waitFor();
    await main.getByText("Nothing found").waitFor();
    await shot("137-cannot-search");
    await press(main, "AI settings");
    await main.getByRole("heading", { name: "Settings" }).waitFor();
  });

  await step("an agent's search card says what it may use, then links to its results", async () => {
    sql((db) => db.prepare("DELETE FROM lead_searches").run());
    const agent = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach");
    await g(async (chatId) => {
      const done = new Promise((res) => {
        const off = window.growmos.chats.onEvent((e) => (e.type === "done" || e.type === "error") && (off(), res(e)));
      });
      await window.growmos.chats.send({ chatId, text: "Please search new leads: dental clinics in Bristol" });
      await done;
    }, agent.defaultChatId);
    await nav("Approvals");
    const card = main.getByRole("region", { name: "Proposal: Find new leads" });
    await card.getByText("At most 27 AI calls · 0 of 5 today").waitFor();
    await card.getByText("Your AI provider charges web searches extra.", { exact: false }).waitFor();
    assert.equal((await searches()).length, 0);
    await shot("138-search-card");
    await press(card, "Start search");
    await until(async () => (await searches())[0]?.status === "done", "searched");
    // A later search with the same words must not be taken for this card's.
    const own = (await searches())[0];
    sql((db) => row(db, "later", { who: own.who, place: own.where, created_at: new Date(Date.now() + 60_000).toISOString() }));
    await press(card, "See results");
    await result("Bright Smile Dental").waitFor();
  });

  await step("a card that adds results shows where each address stands", async () => {
    const own = (await searches()).find((x) => x.id !== "later");
    const detail = await g((id) => window.growmos.finder.get(id), own.id);
    const anna = detail.candidates[0];
    const agent = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach");
    const plan = {
      title: "Add leads",
      summary: "1 of 1 lead ready.",
      approveLabel: "Add 1 lead",
      warnings: [],
      blocked: "",
      fields: [
        {
          name: "leads",
          label: "Leads",
          type: "items",
          value: [{ key: `found:${anna.id}`, ok: true, include: true, note: "", cells: { email: anna.email, description: "Dentist", proof: anna.proofUrl } }],
          columns: [
            { key: "email", label: "Email", editable: true },
            { key: "description", label: "About them", editable: true },
            { key: "proof", label: "Published on" },
          ],
        },
      ],
    };
    sql((db) =>
      db
        .prepare("INSERT INTO action_cards (id, agent_id, tool, plan, status, created_at, updated_at) VALUES ('e2e-add', ?, 'propose_add_leads', ?, 'proposed', ?, ?)")
        .run(agent.id, JSON.stringify(plan), new Date().toISOString(), new Date().toISOString()),
    );
    await nav("Home");
    await nav("Approvals");
    const card = main.getByRole("region", { name: "Proposal: Add leads" });
    await catchLinks();
    await button(card, "Seen here").click();
    assert.deepEqual(await opened(), [anna.proofUrl]);
    await card.getByRole("textbox", { name: "Email" }).fill("someone.else@bright-smile.example.test");
    await card.getByText("Not for this address").waitFor();
    assert.equal(await button(card, "Seen here").count(), 0);
  });

  await step("900x600: long words from the web, results, both dialogs", async () => {
    const long = "The Extraordinarily Long Named Family Dental And Orthodontic Practice Of Greater Bristol And Surroundings Limited";
    sql((db) => {
      const id = db.prepare("SELECT id FROM lead_searches WHERE id != 'later'").get().id;
      db.prepare(
        `INSERT INTO lead_candidates (id, search_id, company, website, site, source_url, contact, role, email, general, proof_url, reason, state, note)
         VALUES ('long', ?, ?, 'https://long.example.test/', 'long.example.test', 'https://directory.example.test/long', '', '', ?, 1, 'https://long.example.test/contact', ?, 'ready', ?)`,
      ).run(
        id,
        long,
        "reception.and.appointments@the-extraordinarily-long-named-practice.example.test",
        "<img src=x> They match because ".repeat(8),
        "Other domain: the-extraordinarily-long-named-practice.example.test.",
      );
    });
    await size(900, 600);
    const noSideScroll = async () => assert.equal(await main.evaluate((el) => el.scrollWidth - el.clientWidth), 0, "the page scrolls sideways");
    await leadsPage();
    await press(main, "Searches");
    await shot("139-small-searches");
    const own = (await searches()).find((x) => x.id !== "later");
    await main.getByRole("group", { name: "Searches" }).getByRole("button").nth((await searches()).findIndex((x) => x.id === own.id)).click();
    const row_ = result(long);
    await row_.getByText("General address").waitFor();
    // Cut on screen, whole on hover.
    assert.match(await row_.getByTitle(/<img src=x> They match/).getAttribute("title"), /^AI|<img/);
    assert.equal(await main.locator("img").count(), 0);
    await noSideScroll();
    await shot("140-small-results");
    await enabled(tick(long));
    await tick(long).check();
    await press(main, "Add 1 lead");
    await shot("141-small-add");
    await press(dialog("Add 1 lead"), "Cancel");
    await press(main, "Searches");
    await press(main, "Find leads");
    await shot("142-small-find");
    await press(find(), "Cancel");
    await nav("Leads");
    await noSideScroll();
    await shot("143-small-leads");
  });

  assert.deepEqual(errors, [], "renderer errors");
} catch (err) {
  await page.screenshot({ path: join(shots, "finder-failure.png") }).catch(() => {});
  throw err;
} finally {
  await app.close();
}
console.log("Lead finder screens: all steps passed");
