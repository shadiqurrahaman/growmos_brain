// Clicks through the Plugins page, the setup dialog, the plugin card in the main chat and disable / enable with the
// built-in test AI. Run after `npm run build`: node e2e/plugins-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-plugins-ui-"));
const launch = async () => {
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)("electron"),
    args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
    env: {
      ...process.env,
      GROWMOS_FAKE_AI: "1",
      // Slow enough that a task is still running when Disable is asked.
      GROWMOS_FAKE_AI_DELAY_MS: "350",
      GROWMOS_DATA_DIR: join(tmp, "data"),
      GROWMOS_FILES_DIR: join(tmp, "files"),
      ...(process.argv[3] ? { GROWMOS_MODEL_DIR: resolve(process.argv[3]) } : {}),
    },
  });
  const page = await app.firstWindow();
  page.on("console", (m) => m.type() === "error" && console.log("[renderer error]", m.text()));
  await page.setViewportSize({ width: 1360, height: 860 }).catch(() => {});
  await page.waitForFunction(() => Boolean(window.growmos));
  return { app, page };
};
let { app, page } = await launch();
const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `);
  await fn();
  console.log("ok");
};
const shot = async (name) => {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const T = 30_000;
const nav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name }).click();
const tile = (name) => page.getByRole("main").getByRole("region", { name, exact: true });
const dialog = (name = "Outreach setup") => page.getByRole("dialog", { name });
const card = () => page.getByRole("region", { name: "Plugin: Content writer" });
const plugin = async (id) => (await page.evaluate(() => window.growmos.plugins.list())).find((p) => p.id === id);
const agents = () => page.evaluate(() => window.growmos.agents.list());
const ask = async (text) => {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByLabel("Message", { exact: true }).press("Enter");
};
const menu = async (name, item) => {
  await tile(name).getByRole("button", { name: `More: ${name}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
// A real double click whose second click lands after the screen changed (locator.dblclick is too fast for that).
const slowDoubleClick = async (locator) => {
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(250);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.waitForTimeout(500);
};
const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
let outreach;
let taskTitle;

try {
  await step("plugins page: three can be enabled, coming soon has no button", async () => {
    await nav("Plugins");
    for (const name of ["Content writer", "Video script", "Outreach"]) {
      await tile(name).getByText("Available").waitFor();
      await tile(name).getByRole("button", { name: `Enable ${name}` }).waitFor();
    }
    await tile("WhatsApp").getByText("Coming soon").waitFor();
    assert.equal(await tile("WhatsApp").getByRole("button").count(), 0);
    await shot("70-plugins");
  });

  await step("a double click on Enable leaves setup open on question 1", async () => {
    await slowDoubleClick(tile("Outreach").getByRole("button", { name: "Enable Outreach" }));
    await dialog().getByText("1 / 3").waitFor();
    assert.equal((await plugin("outreach")).state, "enabled");
  });

  await step("setup keeps typed text (back, click outside); a double click on Skip moves one question", async () => {
    const box = () => dialog().getByRole("textbox");
    assert.equal(await dialog().getByRole("button", { name: "Back" }).isDisabled(), true);
    assert.equal(await dialog().getByRole("button", { name: "Next" }).getAttribute("aria-disabled"), "true");
    await box().fill("Bakery owners in Dhaka");
    await shot("71-setup-question");
    await box().press("Control+Enter");
    await dialog().getByText("2 / 3").waitFor();
    await box().fill("Book a call");
    await dialog().getByRole("button", { name: "Back" }).click();
    await dialog().getByText("1 / 3").waitFor();
    assert.equal(await box().inputValue(), "Bakery owners in Dhaka");
    await dialog().getByRole("button", { name: "Next" }).click();
    await dialog().getByText("2 / 3").waitFor();
    assert.equal(await box().inputValue(), "Book a call");
    await page.mouse.click(20, 500);
    await page.waitForTimeout(400);
    assert.equal(await box().inputValue(), "Book a call");
    await slowDoubleClick(dialog().getByRole("button", { name: "Skip" }));
    await dialog().getByText("3 / 3").waitFor();
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await dialog().waitFor({ state: "detached" });
    await tile("Outreach").getByRole("button", { name: "Setup 2/3" }).waitFor();
    // Skipping threw the typed text away; the focus is on the tile's Open button.
    assert.deepEqual((await plugin("outreach")).setup.map((q) => q.status), ["answered", "skipped", "pending"]);
    await page.waitForTimeout(200);
    assert.equal(await focused(tile("Outreach").getByRole("button", { name: "Open Outreach" })), true);
    outreach = (await agents())[0];
    await shot("72-tile-setup");
  });

  await step("finishing by keyboard reaches the answers; Esc closes", async () => {
    await tile("Outreach").getByRole("button", { name: "Setup 2/3" }).click();
    await dialog().getByText("3 / 3").waitFor();
    await dialog().getByRole("textbox").fill("Rahim, Founder");
    await dialog().getByRole("textbox").press("Control+Enter");
    await dialog().getByRole("list", { name: "Answers" }).waitFor();
    assert.equal(await tile("Outreach").getByRole("button", { name: /^Setup/ }).count(), 0);
    await page.waitForTimeout(200);
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
  });

  await step("Finish later saves typed text; answers can be edited; open agent", async () => {
    await menu("Outreach", "Setup");
    await dialog().getByRole("button", { name: "Edit: Who do you want to reach?" }).click();
    await dialog().getByRole("textbox").fill("Cafe owners in Dhaka");
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await dialog().waitFor({ state: "detached" });
    assert.equal((await plugin("outreach")).setup[0].answer, "Cafe owners in Dhaka");
    await menu("Outreach", "Setup");
    await dialog().getByText("Cafe owners in Dhaka").waitFor();
    await shot("73-setup-answers");
    await dialog().getByRole("button", { name: "Open agent" }).click();
    await dialog().waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "Outreach" }).waitFor();
    await ask("Hello there");
    await page.getByRole("button", { name: "Send" }).waitFor({ timeout: T });
    await page.getByText(/I know the setup/).waitFor({ timeout: T });
  });

  await step("disable asks first and says how many tasks stop", async () => {
    taskTitle = await page.evaluate(async () => {
      const master = await window.growmos.master.info();
      const done = new Promise((resolve) => {
        const off = window.growmos.chats.onEvent((e) => e.type === "done" && e.chatId === master.chatId && (off(), resolve(e)));
      });
      await window.growmos.chats.send({ chatId: master.chatId, text: "Please make a plan for a first message" });
      const plan = await window.growmos.plans.approve((await done).message.planId);
      return plan.tasks[0].title;
    });
    await nav("Plugins");
    await menu("Outreach", "Disable");
    const confirm = page.getByRole("alertdialog", { name: "Disable Outreach?" });
    await confirm.getByText("Chats and knowledge are kept. 1 open task will stop.").waitFor();
    await shot("74-disable-confirm");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await confirm.waitFor({ state: "detached" });
    assert.equal((await plugin("outreach")).state, "enabled");
    await menu("Outreach", "Disable");
    await confirm.getByRole("button", { name: "Disable" }).click();
    await confirm.waitFor({ state: "detached" });
    await tile("Outreach").getByText("Disabled").waitFor();
    await tile("Outreach").getByRole("button", { name: "Enable Outreach" }).waitFor();
    assert.equal((await agents()).length, 0);
    await shot("75-disabled");
    await nav("Agents");
    await page.getByText("No agents yet").waitFor();
  });

  await step("a stopped task of a turned-off agent offers no Retry", async () => {
    await nav("Tasks");
    await page.getByRole("row", { name: new RegExp(taskTitle) }).click();
    await page.getByText("Agent turned off").waitFor();
    assert.equal(await page.getByRole("button", { name: "Retry" }).count(), 0);
    await shot("79-drawer-agent-off");
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("enable again: no setup dialog, same agent and chat", async () => {
    await nav("Plugins");
    await tile("Outreach").getByRole("button", { name: "Enable Outreach" }).click();
    await tile("Outreach").getByText("Enabled").waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.deepEqual((await agents()).map((a) => a.id), [outreach.id]);
    await tile("Outreach").getByRole("button", { name: "Open Outreach" }).click();
    await page.getByRole("log").getByText("Hello there", { exact: true }).waitFor();
  });

  await step("main chat offers a plugin card; Enable turns it on there", async () => {
    await nav("Home");
    await ask("Can you enable content writer for me?");
    await card().getByText("Available").waitFor({ timeout: T });
    assert.equal((await plugin("content-writer")).state, "available");
    await page.getByRole("button", { name: "Send" }).waitFor({ timeout: T });
    await shot("76-chat-card");
    await card().getByRole("button", { name: "Enable Content writer" }).click();
    await dialog("Content writer setup").getByText("1 / 2").waitFor();
    await dialog("Content writer setup").getByRole("button", { name: "Finish later" }).click();
    await card().getByText("Enabled").waitFor();
    await card().getByRole("button", { name: "Open agent" }).waitFor();
    await page.getByRole("button", { name: "Agents 2" }).waitFor();
    await shot("77-chat-card-enabled");
  });

  await step("the card follows the Plugins page", async () => {
    await nav("Plugins");
    await menu("Content writer", "Disable");
    await page.getByRole("alertdialog").getByRole("button", { name: "Disable" }).click();
    await tile("Content writer").getByText("Disabled").waitFor();
    await nav("Home");
    await card().getByText("Disabled").waitFor();
    await card().getByRole("button", { name: "Enable Content writer" }).click();
    await card().getByText("Enabled").waitFor();
    await page.waitForTimeout(500);
    assert.equal((await plugin("content-writer")).setupPending, 2);
    assert.equal(await page.getByRole("dialog").count(), 0);
  });

  await step("after a restart the card still shows the live state", async () => {
    await app.close();
    ({ app, page } = await launch());
    await card().getByText("Enabled").waitFor({ timeout: T });
    await card().getByRole("button", { name: "Open agent" }).click();
    await page.getByRole("heading", { name: "Content writer" }).waitFor();
  });

  await step("Archive on the agent page asks the same way and stops its open task", async () => {
    // Plan a task for an agent, then archive it while that task runs.
    const planned = await page.evaluate(async () => {
      const master = await window.growmos.master.info();
      const done = new Promise((resolve) => {
        const off = window.growmos.chats.onEvent((e) => e.type === "done" && e.chatId === master.chatId && (off(), resolve(e)));
      });
      await window.growmos.chats.send({ chatId: master.chatId, text: "Please make a plan for a new agent" });
      const plan = await window.growmos.plans.approve((await done).message.planId);
      return plan.tasks.find((t) => t.agentId);
    });
    const agent = (await agents()).find((a) => a.id === planned.agentId);
    await nav("Agents");
    await page.getByRole("main").getByRole("button", { name: new RegExp(`^.{0,3}${agent.name}`) }).click();
    const openArchive = async () => {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
    };
    const confirm = page.getByRole("alertdialog", { name: `Archive ${agent.name}?` });
    await openArchive();
    await confirm.getByText("Chats and knowledge are kept. 1 open task will stop.").waitFor();
    await shot("79b-archive-confirm");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await confirm.waitFor({ state: "detached" });
    assert.ok((await agents()).some((a) => a.id === agent.id));
    await openArchive();
    await confirm.getByRole("button", { name: "Archive" }).click();
    await page.getByRole("heading", { name: "Agents" }).waitFor();
    assert.ok(!(await agents()).some((a) => a.id === agent.id));
    const after = await page.evaluate((id) => window.growmos.tasks.get(id), planned.id);
    assert.equal(after.status, "cancelled");
    await nav("Plugins");
    await tile(agent.name).getByText("Disabled").waitFor();

    // The stopped task can go to another agent.
    const other = (await agents())[0];
    await nav("Tasks");
    await page.getByRole("row", { name: new RegExp(planned.title) }).click();
    await page.getByText("Agent turned off").waitFor();
    await page.getByRole("combobox", { name: "Agent" }).selectOption(other.id);
    await shot("79c-drawer-assign");
    await page.getByRole("button", { name: "Assign" }).click();
    await page.getByText("Agent turned off").waitFor({ state: "detached" });
    assert.equal((await page.evaluate((id) => window.growmos.tasks.get(id), planned.id)).agentId, other.id);
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("Archived list: restore brings back the same agent, chat, plugin and Retry", async () => {
    // Stop the reassigned task, then archive the other agent too, so no active agent is left.
    const last = (await agents())[0];
    const stopped = await page.evaluate(async (id) => {
      const t = (await window.growmos.tasks.list()).find((x) => x.agentId === id && (x.status === "queued" || x.status === "working"));
      await window.growmos.agents.setStatus(id, "archived");
      return t?.id;
    }, last.id);
    assert.ok(stopped, "the reassigned task was still open");
    await nav("Agents");
    await page.getByText("No agents yet").waitFor();
    const toggle = page.getByRole("button", { name: "Archived (2)" });
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await page.getByRole("button", { name: /^Restore / }).count(), 0);
    await toggle.click();
    const list = page.getByRole("list", { name: "Archived agents" });
    await list.getByRole("button", { name: `Restore ${outreach.name}` }).waitFor();
    await shot("79d-archived");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
    await page.setViewportSize({ width: 900, height: 600 }).catch(() => {});
    await list.scrollIntoViewIfNeeded();
    await shot("79e-small-archived");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1360, 860));
    await page.setViewportSize({ width: 1360, height: 860 }).catch(() => {});

    // By keyboard: focus goes to the next row, then to the restored agent's card.
    await list.getByRole("button", { name: `Restore ${outreach.name}` }).press("Enter");
    await page.getByRole("button", { name: "Archived (1)" }).waitFor();
    await page.waitForTimeout(200);
    assert.equal(await focused(list.getByRole("button", { name: `Restore ${last.name}` })), true);
    await list.getByRole("button", { name: `Restore ${last.name}` }).press("Enter");
    await page.getByRole("button", { name: /^Archived/ }).waitFor({ state: "detached" });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-focus")), `agent-${last.id}`);

    // A double click restores one agent only and does not open it.
    await page.evaluate(async (ids) => {
      for (const id of ids) await window.growmos.agents.setStatus(id, "archived");
    }, [outreach.id, last.id]);
    await nav("Home");
    await nav("Agents");
    await page.getByRole("button", { name: "Archived (2)" }).click();
    await slowDoubleClick(list.getByRole("button", { name: `Restore ${outreach.name}` }));
    await page.getByRole("button", { name: "Archived (1)" }).waitFor();
    assert.deepEqual((await agents()).map((a) => a.id), [outreach.id]);
    await page.getByRole("heading", { name: "Agents" }).waitFor();
    // The list stays open unless the second click landed on its toggle.
    if (!(await list.isVisible())) await page.getByRole("button", { name: "Archived (1)" }).click();
    await list.getByRole("button", { name: `Restore ${last.name}` }).click();
    await page.getByRole("button", { name: /^Archived/ }).waitFor({ state: "detached" });
    assert.equal((await agents()).length, 2);

    await nav("Home");
    await page.getByRole("button", { name: "Agents 2" }).waitFor();
    await nav("Plugins");
    await tile("Outreach").getByText("Enabled").waitFor();
    await tile("Outreach").getByRole("button", { name: "Open Outreach" }).click();
    await page.getByRole("log").getByText("Hello there", { exact: true }).waitFor();
    await nav("Tasks");
    await page.getByRole("row", { name: new RegExp(taskTitle) }).first().click();
    await page.getByRole("button", { name: "Retry" }).waitFor();
    assert.equal(await page.getByText("Agent turned off").count(), 0);
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("smallest window: page, setup and card fit", async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
    await page.setViewportSize({ width: 900, height: 600 }).catch(() => {});
    const noSideScroll = async () =>
      assert.equal(await page.evaluate(() => document.querySelector("main").scrollWidth > document.querySelector("main").clientWidth), false);
    await nav("Plugins");
    await tile("WhatsApp").waitFor();
    await noSideScroll();
    await shot("78a-small-plugins");
    await tile("Content writer").getByRole("button", { name: "Setup 0/2" }).click();
    await dialog("Content writer setup").getByRole("button", { name: "Next" }).waitFor();
    await shot("78b-small-setup");
    // Keyboard only: Escape closes.
    await page.keyboard.press("Escape");
    await dialog("Content writer setup").waitFor({ state: "detached" });
    await nav("Home");
    await card().scrollIntoViewIfNeeded();
    await noSideScroll();
    await shot("78c-small-chat-card");
  });

  console.log("\nAll steps passed. Screenshots:", shots);
} catch (err) {
  await shot("failure-plugins-ui").catch(() => {});
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
} finally {
  await app.close().catch(() => {});
}
