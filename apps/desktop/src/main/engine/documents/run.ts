import type { Worker, WorkerOptions } from "node:worker_threads";
import { PROBLEMS, Unreadable, type Parsed } from "./parse";

const TIME_MS = 60_000;
const HEAP_MB = 512;
/** What the whole process may grow by while one file is read (buffers aren't part of a thread's heap limit). */
const GROWTH_BYTES = 700 * 1024 * 1024;

export type ParseRunner = (name: string, bytes: Uint8Array) => Promise<Parsed>;

/** Reads each file in its own thread, so a big or broken one never freezes the app. */
export function workerRunner(start: (options: WorkerOptions) => Worker, limits = { ms: TIME_MS, bytes: GROWTH_BYTES }): ParseRunner {
  return (name, bytes) =>
    new Promise((resolve, reject) => {
      const worker = start({ workerData: { name, bytes }, resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
      const before = process.memoryUsage().rss;
      let done = false;
      const finish = (parsed: Parsed | null, problem: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(watch);
        void worker.terminate();
        if (parsed) resolve(parsed);
        else reject(new Unreadable(problem));
      };
      const timer = setTimeout(() => finish(null, "This file takes too long to read."), limits.ms);
      const watch = setInterval(() => {
        if (process.memoryUsage().rss - before > limits.bytes) finish(null, "This file is too big once opened.");
      }, 100);
      worker.once("message", (m: { parsed?: Parsed; problem?: string }) => finish(m.parsed ?? null, m.problem ?? PROBLEMS.broken));
      // Out of memory, or a crash of the reader.
      worker.once("error", () => finish(null, PROBLEMS.broken));
      worker.once("exit", () => finish(null, PROBLEMS.broken));
    });
}
