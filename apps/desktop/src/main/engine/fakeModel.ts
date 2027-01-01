import type { LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { PLUGINS } from "./plugins/catalog";

/** Markers the engine puts in prompts for one-shot tasks, so the fake model can answer them. */
export const TASK_DRAFT = "[task: draft-role-card]";
export const TASK_SUGGEST = "[task: suggest-change]";
export const TASK_EXTRACT = "[task: extract-profile]";
/** The main agent helping to fill a knowledge base. */
export const TASK_KNOWLEDGE = "[task: fill-knowledge]";
/** Put in the prompt of every background task run. */
export const TASK_RUN = "[task: run-task]";
/** The master agent's prompt starts with this sentence (the fake model recognises it). */
export const MASTER_INTRO = "You are the master agent of one business owner's team of AI agents.";

export const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

function promptParts(options: LanguageModelV4CallOptions) {
  let system = "";
  let lastUser = "";
  for (const m of options.prompt) {
    if (m.role === "system") system += m.content;
    else if (m.role === "user") {
      lastUser = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
    }
  }
  return { system, lastUser };
}

/** A plugin's answers of the test AI; its prompt files add them. */
export type FakeAnswers = {
  /** A one-shot task: the object to answer with, or a whole result; undefined when the prompt isn't the plugin's. */
  generate: (system: string, lastUser: string) => { out: unknown } | { result: any } | undefined;
  /** The next tool call of a chat or task run, decided from the owner's words; null for none. */
  step?: (tools: string[], lastUser: string, results: { name: string; value: any }[]) => FakeCall | null;
};

const pluginAnswers: FakeAnswers[] = [];
export function addFakeAnswers(answers: FakeAnswers) {
  pluginAnswers.push(answers);
}

/** A one-shot answer: the object as JSON text. */
function answer(system: string, lastUser: string, out: unknown) {
  const text = JSON.stringify(out);
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: "stop" },
    usage: usage(Math.ceil((system.length + lastUser.length) / 4), Math.ceil(text.length / 4)),
    warnings: [],
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A deterministic stand-in for the real AI (GROWMOS_FAKE_AI=1, tests): no network, no key.
 * Chat replies echo the owner's message and list the knowledge titles it was given.
 */
export function createFakeModel(delayMs = Number(process.env.GROWMOS_FAKE_AI_DELAY_MS ?? 15)) {
  return new MockLanguageModelV4({
    provider: "fake",
    modelId: "fake/echo",
    doGenerate: async (options) => {
      const { system, lastUser } = promptParts(options);
      let out: unknown;
      for (const plugin of pluginAnswers) {
        const given = plugin.generate(system, lastUser);
        if (given && "result" in given) return given.result;
        if (given) return answer(system, lastUser, given.out);
      }
      if (system.includes(TASK_DRAFT)) {
        const words = lastUser.trim().split(/\s+/).slice(0, 3).join(" ") || "Helper";
        out = {
          name: `Fake ${words}`.slice(0, 60),
          job: `Does this job: ${lastUser.trim().slice(0, 300)}`,
          never: ["Invent facts"],
          tools: [],
          schedule: "Only when asked",
          instructions: "Be brief and clear.",
        };
      } else if (system.includes(TASK_EXTRACT)) {
        // Deterministic drafts: the first sentence is "about"; a sentence mentioning offers/prices is "offer".
        const sentences = lastUser.replace(/<\/?pasted-text>/g, "").match(/[^.!?\n]+[.!?]?/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
        const answers: { questionId: string; text: string }[] = [];
        if (sentences[0]) answers.push({ questionId: "about", text: sentences[0] });
        const offer = sentences.find((s) => /\b(offer|sell|price|course)\b|[$€£]/i.test(s));
        if (offer) answers.push({ questionId: "offer", text: offer });
        out = { answers };
      } else if (system.includes(TASK_KNOWLEDGE)) {
        out = fakeKnowledge(lastUser);
      } else if (system.includes(TASK_SUGGEST)) {
        out = {
          reason: "Make replies shorter, as the feedback asked.",
          job: "Keep the job as it is.",
          never: ["Write long replies"],
          instructions: `Keep every reply short. Feedback was: ${lastUser.slice(0, 200)}`,
        };
      } else {
        out = { text: "fake" };
      }
      return answer(system, lastUser, out);
    },
    doStream: async (options) => {
      const { system, lastUser } = promptParts(options);
      if (system.includes(MASTER_INTRO)) {
        const enable = new RegExp(`\\benable\\s+(?:the\\s+)?(${PLUGINS.map((p) => p.name).join("|")})\\b`, "i");
        const plan = /\bplan\b/i.test(lastUser);
        const wanted = enable.exec(lastUser)?.[1];
        const calls: FakeCall[] = [];
        if (plan) calls.push({ name: "propose_plan", input: planInput(system, lastUser) });
        if (wanted) calls.push({ name: "offer_plugin", input: { pluginId: wanted.toLowerCase().replace(/ /g, "-"), reason: "It covers this work." } });
        if (calls.length) return toolStream(plan ? "Here is a plan for you to approve. " : "A plugin can do this. ", calls, delayMs);
      }
      // Tool use of plugins: decided from the owner's words only; tool results just fill in ids.
      const names = (options.tools ?? []).map((t) => t.name);
      const results = toolResults(options);
      for (const plugin of pluginAnswers) {
        const step = plugin.step?.(names, lastUser, results);
        if (step && names.includes(step.name)) return toolStream("", [step], delayMs);
      }
      if (results.length) return toolStream(`Fake reply after ${results.map((r) => r.name).join(", ")}.`, [], delayMs);
      const titles = [...system.matchAll(/^### \[[^\]]*\] (.+)$/gm)].map((m) => m[1]);
      let reply =
        `Fake reply to: "${lastUser.trim().slice(0, 200)}".` +
        (titles.length ? ` I used: ${titles.join(", ")}.` : " I had no knowledge for this.");
      // Proves the owner's profile summary reached the prompt: lists the labels it contains.
      const profile = /<owner-profile>\n([\s\S]*?)\n<\/owner-profile>/.exec(system)?.[1];
      if (profile) reply += ` I know the owner: ${[...profile.matchAll(/^- ([A-Za-z]+):/gm)].map((m) => m[1]).join(", ")}.`;
      if (system.includes(TASK_RUN)) {
        const title = /^Task: (.+)$/m.exec(lastUser)?.[1] ?? "task";
        const feedback = /^Owner feedback: (.+)$/m.exec(lastUser)?.[1];
        reply = `Fake result for task "${title.slice(0, 120)}".` + (feedback ? ` Revised after feedback: ${feedback.slice(0, 200)}` : "");
      }
      // Proves the plugin setup answers reached the prompt (chat and task runs).
      const setup = /<plugin-setup>\n([\s\S]*?)\n<\/plugin-setup>/.exec(system)?.[1];
      if (setup) reply += ` I know the setup: ${[...setup.matchAll(/^- ([^:]+):/gm)].map((m) => m[1]).join(", ")}.`;
      const chunks = reply.match(/\S+\s*/g) ?? [reply];
      const signal = options.abortSignal;
      let i = 0;
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async pull(controller) {
          if (i === 0) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t" });
          }
          if (signal?.aborted) return controller.close();
          if (i < chunks.length) {
            await sleep(delayMs);
            if (signal?.aborted) return controller.close();
            controller.enqueue({ type: "text-delta", id: "t", delta: chunks[i++] });
          } else {
            controller.enqueue({ type: "text-end", id: "t" });
            controller.enqueue({
              type: "finish",
              usage: usage(Math.ceil((system.length + lastUser.length) / 4), Math.ceil(reply.length / 4)),
              finishReason: { unified: "stop", raw: "stop" },
            });
            controller.close();
          }
        },
      });
      return { stream };
    },
  });
}

/** One entry per web page, else one from the owner's words; "shorter" shortens the current ones. */
function fakeKnowledge(prompt: string) {
  const asked = [...prompt.matchAll(/^Owner: (.+)$/gm)].at(-1)?.[1]?.trim() ?? "";
  const name = /^Knowledge base: \(no name yet\)$/m.test(prompt) ? "my services" : null;
  const pages = [...prompt.matchAll(/<web-page number="(\d+)">\nAddress: (.+)\n([\s\S]*?)\n<\/web-page>/g)];
  if (pages.length) {
    const entries = pages.map(([, n, url, text]) => {
      const lines = text!.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("mailto:"));
      return { key: null, title: lines[0]?.slice(0, 60) || url!, content: lines.join(" ").slice(0, 300), source: Number(n) };
    });
    return { reply: "I read the pages. Check what I wrote.", name, entries, remove: [] };
  }
  const list = /<current-list>\n([\s\S]*?)\n<\/current-list>/.exec(prompt)?.[1] ?? "";
  if (/shorter/i.test(asked) && list) {
    const entries = [...list.matchAll(/^key: (.+)\ntitle: (.+)\ntext: (.+)$/gm)].map(([, key, title, text]) => ({
      key: key!,
      title: title!,
      content: text!.slice(0, Math.ceil(text!.length / 2)),
      source: null,
    }));
    return { reply: "Made them shorter.", name, entries, remove: [] };
  }
  if (asked.split(/\s+/).length < 3) return { reply: "What do you offer, and to whom?", name: null, entries: [], remove: [] };
  return { reply: "Here is a first entry.", name, entries: [{ key: null, title: "About my service", content: asked.slice(0, 500), source: null }], remove: [] };
}

export type FakeCall = { name: string; input: unknown };

/** The tool results of this turn (after the owner's last message). */
function toolResults(options: LanguageModelV4CallOptions): { name: string; value: any }[] {
  const out: { name: string; value: any }[] = [];
  for (const m of options.prompt) {
    if (m.role === "user") out.length = 0;
    else if (m.role === "tool") {
      for (const p of m.content) if (p.type === "tool-result") out.push({ name: p.toolName, value: (p.output as { value?: unknown }).value });
    }
  }
  return out;
}

/**
 * For a message containing "plan": a propose_plan call with one task for the first existing agent (if any) and one
 * task that no agent fits (needs_agent).
 */
function planInput(system: string, lastUser: string) {
  const agentId = /\(id: ([0-9a-f-]{36})\)/.exec(system)?.[1] ?? null;
  // "new agent" in the message: different titles and a different suggested agent ("Story Planner").
  const fresh = /new agent/i.test(lastUser);
  const input = {
    summary: "Two steps for your request",
    tasks: [
      { title: fresh ? "Draft the story outline" : "Write the first draft", brief: `Do this for the owner: ${lastUser.trim().slice(0, 200)}`, agentId, suggestedAgent: null, due: null },
      {
        title: fresh ? "Plan the story series" : "Design the follow-up reel",
        brief: fresh ? "Plan a short story series." : "Plan and script a short follow-up reel.",
        agentId: null,
        suggestedAgent: { name: fresh ? "Story Planner" : "Reel Planner", job: fresh ? "Plans story series." : "Plans and scripts short reels.", never: ["Publish anything"], instructions: "Keep scripts under 60 seconds." },
        due: null,
      },
    ],
  };
  return input;
}

/** The master's answer with tool calls: a sentence, then the calls. */
async function toolStream(text: string, calls: FakeCall[], delayMs: number) {
  const chunks = text.match(/\S+\s*/g) ?? [];
  let i = 0;
  const stream = new ReadableStream<LanguageModelV4StreamPart>({
    async pull(controller) {
      if (i === 0) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "t" });
      }
      if (i < chunks.length) {
        await sleep(delayMs);
        controller.enqueue({ type: "text-delta", id: "t", delta: chunks[i++] });
      } else {
        controller.enqueue({ type: "text-end", id: "t" });
        const reason = calls.length ? "tool-calls" : "stop";
        calls.forEach((c, n) => controller.enqueue({ type: "tool-call", toolCallId: `call-${n + 1}`, toolName: c.name, input: JSON.stringify(c.input) }));
        controller.enqueue({ type: "finish", usage: usage(50, 80), finishReason: { unified: reason, raw: reason } });
        controller.close();
      }
    },
  });
  return { stream };
}
