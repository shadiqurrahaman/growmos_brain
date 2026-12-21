// Dev check: loads the local embedding model with Electron's Node and prints similarities,
// to confirm the model works and to tune the search cut-off.
// Run: npx cross-env ELECTRON_RUN_AS_NODE=1 electron scripts/check-embeddings.mjs <cacheDir>
import { pipeline, env } from "@huggingface/transformers";
env.cacheDir = process.argv[2] ?? "./.model-cache";
const t0 = Date.now();
let last = -1;
const extractor = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", {
  dtype: "q8",
  progress_callback: (e) => {
    if (e.status === "progress_total" && e.total) {
      const p = Math.round((e.loaded / e.total) * 100);
      if (p % 20 === 0 && p !== last) { last = p; console.log(`download ${p}%`); }
    }
  },
});
console.log(`model ready in ${((Date.now() - t0) / 1000).toFixed(1)}s, node ${process.versions.node}, electron ${process.versions.electron}`);
const passages = [
  "LinkedIn voice\n\nShort, casual, first person. Talk like I do.",
  "GTM offer\n\nThe setup costs $900 per month.",
  "What I do\n\nI help B2B founders set up go-to-market: outbound, content and CRM.",
  "আমার পরিচয়\n\nআমি বি২বি প্রতিষ্ঠাতাদের গো-টু-মার্কেট সিস্টেম তৈরি করতে সাহায্য করি।",
];
const queries = ["how should I sound when writing?", "what does it cost?", "who are my customers?", "আমি কী করি?", "weather in Paris tomorrow"];
const embed = async (texts) => {
  const out = await extractor(texts, { pooling: "mean", normalize: true });
  const d = out.dims.at(-1);
  return texts.map((_, i) => out.data.slice(i * d, (i + 1) * d));
};
const P = await embed(passages.map((p) => "passage: " + p));
const t1 = Date.now();
const Q = await embed(queries.map((q) => "query: " + q));
console.log(`embedded ${queries.length} queries in ${Date.now() - t1}ms, dim ${Q[0].length}`);
for (let i = 0; i < queries.length; i++) {
  const sims = P.map((p) => p.reduce((s, x, k) => s + x * Q[i][k], 0).toFixed(3));
  console.log(queries[i].padEnd(36), sims.join("  "));
}
