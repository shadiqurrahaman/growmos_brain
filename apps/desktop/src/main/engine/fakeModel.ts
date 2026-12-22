import type { LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";

/** Markers the engine puts in prompts for one-shot tasks, so the fake model can answer them. */
export const TASK_DRAFT = "[task: draft-role-card]";
export const TASK_SUGGEST = "[task: suggest-change]";

const usage = (input: number, output: number) => ({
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
      const text = JSON.stringify(out);
      return {
        content: [{ type: "text" as const, text }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: usage(Math.ceil((system.length + lastUser.length) / 4), Math.ceil(text.length / 4)),
        warnings: [],
      };
    },
    doStream: async (options) => {
      const { system, lastUser } = promptParts(options);
      const titles = [...system.matchAll(/^### \[[^\]]*\] (.+)$/gm)].map((m) => m[1]);
      const reply =
        `Fake reply to: "${lastUser.trim().slice(0, 200)}".` +
        (titles.length ? ` I used: ${titles.join(", ")}.` : " I had no knowledge for this.");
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
