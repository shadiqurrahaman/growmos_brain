import { parentPort, workerData } from "node:worker_threads";
import { parseDocument, PROBLEMS, Unreadable } from "./parse";

/** One document, then the thread ends. The parent ends it early when it takes too long or too much memory. */
const { name, bytes } = workerData as { name: string; bytes: Uint8Array };

parseDocument(name, bytes).then(
  (parsed) => parentPort!.postMessage({ parsed }),
  (err) => {
    if (!(err instanceof Unreadable)) console.error("[documents] couldn't read a file", err instanceof Error ? err.name : "");
    parentPort!.postMessage({ problem: err instanceof Unreadable ? err.message : PROBLEMS.broken });
  },
);
