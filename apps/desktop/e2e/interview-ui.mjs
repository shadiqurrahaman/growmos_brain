// Clicks through the profile interview screens (first-run card, dialog, reminders, Settings > Profile, paste instead)
// with the built-in test AI. Run after `npm run build`: node e2e/interview-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-interview-ui-"));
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
page.on("console", (m) => m.type() === "error" && console.log("[renderer error]", m.text()));
await page.setViewportSize({ width: 1360, height: 860 }).catch(() => {});
const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `);
  await fn();
  console.log("ok");
};
const shot = async (name) => {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const nav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name }).click();
const dialog = () => page.getByRole("dialog", { name: "Profile interview" });
const status = () => page.evaluate(() => window.growmos.interview.status());

try {
  await page.waitForFunction(() => Boolean(window.growmos));

  await step("an old profile entry is offered, adopted without a duplicate", async () => {
    await page.evaluate(async () => {
      const t = (await window.growmos.kb.listTables()).find((x) => x.name === "profile");
      await window.growmos.kb.saveEntry({ tableId: t.id, title: "Old bio", content: "I run a small studio for founders." });
    });
    // The suggestion can move to another question while the entry is still being prepared for search.
    await page.waitForFunction(async () => {
      const e = await window.growmos.embeddings.status();
      return e.state === "ready" && e.pending === 0;
    }, null, { timeout: 60_000 });
    // The engine decides which question gets the old entry (best meaning match), so find it first.
    const before = await status();
    const target = before.questions.find((x) => x.suggestion?.title === "Old bio");
    assert.ok(target, "the old entry is suggested for a question");
    await nav("Settings");
    await page.getByRole("region", { name: "Profile" }).getByRole("button", { name: `Edit: ${target.text}` }).click();
    await dialog()
      .getByText("From: Old bio")
      .waitFor()
      .catch(async (err) => {
        // Failed twice for an unknown reason (Dec 2026): say what was there instead.
        const now = (await status()).questions.filter((x) => x.suggestion).map((x) => x.id);
        console.log(`\n  expected on "${target.id}", now suggested on: ${now.join(", ") || "none"}`);
        console.log(`  dialogs: ${JSON.stringify((await page.getByRole("dialog").allInnerTexts()).map((t) => t.slice(0, 300)))}`);
        throw err;
      });
    assert.equal(await dialog().getByRole("textbox").inputValue(), "I run a small studio for founders.");
    await shot("67-suggestion");
    // An untouched suggestion is not saved by Finish later.
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await dialog().waitFor({ state: "detached" });
    assert.equal((await status()).answered, 0);
    await page.getByRole("region", { name: "Profile" }).getByRole("button", { name: `Edit: ${target.text}` }).click();
    await dialog().getByText("From: Old bio").waitFor();
    await dialog().getByRole("button", { name: "Next" }).click();
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await dialog().waitFor({ state: "detached" });
    const entries = await page.evaluate(async () => {
      const t = (await window.growmos.kb.listTables()).find((x) => x.name === "profile");
      return window.growmos.kb.listEntries(t.id);
    });
    assert.equal(entries.length, 1);
    const s = await status();
    const done = s.questions.find((x) => x.id === target.id);
    assert.equal(done.status, "answered");
    assert.equal(done.entryId, entries[0].id);
    // Put the interview back to its start for the next steps.
    await page.evaluate((id) => window.growmos.kb.deleteEntry(id), entries[0].id);
    assert.equal((await status()).answered, 0);
    await nav("Home");
  });

  await step("first run: welcome card, Start opens question 1", async () => {
    await page.getByRole("region", { name: "Set up your profile" }).waitFor();
    await shot("60-first-run");
    await page.getByRole("button", { name: "Start" }).click();
    await dialog().getByText("1 / 8").waitFor();
    await dialog().getByText("You & your business").waitFor();
    await shot("61-question");
  });

  await step("answer 2 (Ctrl+Enter and Next), skip 1, finish later", async () => {
    const box = dialog().getByRole("textbox");
    await box.fill("I help small B2B teams find customers.");
    await box.press("Control+Enter");
    await dialog().getByText("2 / 8").waitFor();
    await box.fill("A done-for-you outbound setup, 1,500 dollars.");
    await dialog().getByRole("button", { name: "Next" }).click();
    await dialog().getByText("3 / 8").waitFor();
    await dialog().getByRole("button", { name: "Skip" }).click();
    await dialog().getByText("4 / 8").waitFor();
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await dialog().waitFor({ state: "detached" });
    const s = await status();
    assert.deepEqual([s.answered, s.skipped, s.pending], [2, 1, 5]);
  });

  await step("typed text survives Back and a click outside; Finish later and Esc save it", async () => {
    const open = async (n) => {
      await page.evaluate(() => window.growmos.interview.status());
      await nav("Settings");
      await page.getByRole("region", { name: "Profile" }).getByRole("button", { name: /^Edit: / }).nth(n).click();
    };
    const box = () => dialog().getByRole("textbox");
    await open(3);
    await dialog().getByText("4 / 8").waitFor();
    await box().fill("typed on four");
    await dialog().getByRole("button", { name: "Back" }).click();
    await dialog().getByText("3 / 8").waitFor();
    await box().fill("typed on three");
    await dialog().getByRole("button", { name: "Back" }).click();
    await dialog().getByRole("button", { name: "Next" }).click();
    await dialog().getByText("3 / 8").waitFor();
    assert.equal(await box().inputValue(), "typed on three");
    await page.mouse.click(10, 500);
    await page.waitForTimeout(400);
    assert.equal(await box().inputValue(), "typed on three");
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await dialog().waitFor({ state: "detached" });
    let s = await status();
    assert.deepEqual([s.questions[2].answer, s.questions[3].answer], ["typed on three", "typed on four"]);
    await open(4);
    await box().fill("typed then escaped");
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    s = await status();
    assert.equal(s.questions[4].answer, "typed then escaped");
    // Back to the state the next steps expect (3 skipped, 4 and 5 open).
    await page.evaluate(async ({ ids, skipped }) => {
      for (const id of ids) await window.growmos.kb.deleteEntry(id);
      await window.growmos.interview.skip(skipped);
    }, { ids: [2, 3, 4].map((i) => s.questions[i].entryId), skipped: s.questions[2].id });
    s = await status();
    assert.deepEqual([s.answered, s.skipped, s.pending], [2, 1, 5]);
    await nav("Home");
  });

  await step("home: first-run card gone, setup pill and chat strip show 2/8", async () => {
    await page.getByRole("region", { name: "Set up your profile" }).waitFor({ state: "detached" });
    await page.getByRole("region", { name: "Profile reminder" }).getByText("Agents know little about you").waitFor();
    await page.getByRole("button", { name: "Setup 1/3" }).click();
    await page.getByRole("button", { name: /Profile 2\/8/ }).waitFor();
    await shot("62-home-reminder");
    await page.keyboard.press("Escape");
  });

  await step("agent chat shows the strip too", async () => {
    await page.evaluate(() => window.growmos.agents.create({ name: "Post Writer", card: { job: "Writes posts" } }));
    await nav("My agents");
    await page.getByText("Post Writer").first().click();
    await page.getByRole("region", { name: "Profile reminder" }).waitFor();
    await shot("63-agent-strip");
  });

  await step("hide for today removes the reminder everywhere", async () => {
    await nav("Home");
    await page.getByRole("region", { name: "Profile reminder" }).getByRole("button").last().click();
    await page.getByRole("region", { name: "Profile reminder" }).waitFor({ state: "detached" });
    const s = await status();
    assert.ok(s.reminderHiddenUntil);
  });

  await step("settings > profile lists 8 rows; Edit changes an answer", async () => {
    await nav("Settings");
    const section = page.getByRole("region", { name: "Profile" });
    await section.getByText("2/8").waitFor();
    assert.equal(await section.getByRole("group").count(), 8);
    await shot("64-settings-profile");
    await section.getByRole("button", { name: /^Edit: / }).first().click();
    const box = dialog().getByRole("textbox");
    assert.equal(await box.inputValue(), "I help small B2B teams find customers.");
    await box.fill("I help founders find their first customers.");
    await dialog().getByRole("button", { name: "Next" }).click();
    await dialog().getByRole("button", { name: "Finish later" }).click();
    await section.getByText("I help founders find their first customers.").waitFor();
  });

  await step("knowledge shows the new text", async () => {
    await nav("Knowledge");
    await page.getByRole("navigation", { name: "Knowledge tables" }).getByRole("button", { name: /^profile/ }).click();
    await page.getByRole("row").nth(1).click();
    await page.getByLabel("Content").waitFor();
    assert.equal(await page.getByLabel("Content").inputValue(), "I help founders find their first customers.");
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("paste instead: drafts, edit, save selected, review", async () => {
    await nav("Settings");
    await page.getByRole("button", { name: "Run interview again" }).click();
    await dialog().getByText("1 / 8").waitFor();
    await dialog().getByRole("button", { name: "Paste instead" }).click();
    // Empty text: Read is not usable.
    assert.equal(await dialog().getByRole("button", { name: "Read" }).getAttribute("aria-disabled"), "true");
    await dialog().getByRole("textbox").fill("I run a studio for founders. My course sells for 300 dollars.");
    await dialog().getByRole("button", { name: "Read" }).click();
    await dialog().getByRole("group", { name: "Drafts" }).waitFor();
    await shot("65-paste-drafts");
    // Both drafts replace existing answers, so they start unticked; tick the offer one.
    assert.equal(await dialog().getByRole("checkbox").first().isChecked(), false);
    assert.equal(await dialog().getByRole("checkbox").nth(1).isChecked(), false);
    await dialog().getByRole("checkbox").nth(1).check();
    await dialog().getByRole("textbox").nth(1).fill("My course, 300 dollars.");
    await dialog().getByRole("button", { name: "Save selected" }).click();
    await page.getByText("1 answer saved").first().waitFor();
    await dialog().getByText("Your profile").waitFor();
    await shot("66-review");
    const s = await status();
    assert.equal(s.answered, 2);
    assert.equal(s.questions[1].answer, "My course, 300 dollars.");
  });

  await step("review: Edit jumps back, Done closes; chips show state", async () => {
    await dialog().getByText("Skipped", { exact: true }).waitFor();
    await dialog().getByRole("button", { name: /^Edit: / }).nth(2).click();
    await dialog().getByText("3 / 8").waitFor();
    await dialog().getByRole("button", { name: "Skip" }).click();
    await dialog().getByText("Your profile").waitFor();
    await dialog().getByRole("button", { name: "Done" }).click();
    await dialog().waitFor({ state: "detached" });
  });

  console.log("\nAll steps passed. Screenshots:", shots);
} catch (err) {
  await shot("failure-interview-ui").catch(() => {});
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
