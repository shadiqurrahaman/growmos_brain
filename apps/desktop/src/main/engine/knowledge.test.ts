import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "./db";
import { KnowledgeStore, meaningCutoff, UserError, type Embedder } from "./knowledge";

/**
 * A fake embedder: each text becomes a vector of "topic" flags, so texts that share a topic
 * are similar without any shared words. Real embeddings come from the local model.
 */
const TOPICS: Record<string, string[]> = {
  voice: ["tone", "sound", "voice", "casual", "formal", "write"],
  price: ["price", "cost", "fee", "$", "pay"],
};
function fakeVector(text: string): Float32Array {
  const t = text.toLowerCase();
  const v = new Float32Array([0.1, 0.1, 0.1]);
  if (TOPICS.voice.some((w) => t.includes(w))) v[0] = 1;
  if (TOPICS.price.some((w) => t.includes(w))) v[1] = 1;
  let n = 0;
  for (const x of v) n += x * x;
  return v.map((x) => x / Math.sqrt(n));
}
const fakeEmbedder: Embedder = {
  model: "fake",
  isReady: () => true,
  embedQuery: async (text) => fakeVector(text),
};

let store: KnowledgeStore;

beforeEach(() => {
  store = new KnowledgeStore(openDb(":memory:"), fakeEmbedder);
  store.ensureStarterTables();
});

const tableId = (name: string) => store.listTables().find((t) => t.name === name)!.id;

async function embedAll() {
  for (const e of store.entriesNeedingEmbedding("fake", 100)) {
    store.storeEmbedding(e.id, e.version, "fake", fakeVector(e.text));
  }
}

describe("search with excluded entries", () => {
  it("scores only the entries left, so an excluded best match does not hide the others", async () => {
    const at = (sim: number) => new Float32Array([sim, Math.sqrt(1 - sim * sim)]);
    const s = new KnowledgeStore(openDb(":memory:"), { model: "m", isReady: () => true, embedQuery: async () => new Float32Array([1, 0]) });
    s.ensureStarterTables();
    const offers = s.tableIdsByName(["offers"])[0];
    const add = (title: string, sim: number) => {
      const e = s.saveEntry({ tableId: offers, title, content: "text" });
      s.storeEmbedding(e.id, e.version, "m", at(sim));
      return e.id;
    };
    const near = add("near", 0.86);
    const best = add("best", 0.9);
    const ids = async (opts?: { excludeIds?: string[] }) => (await s.search("zzz", 10, undefined, opts)).map((h) => h.entryId);
    expect(await ids()).toEqual([best]);
    expect(await ids({ excludeIds: [] })).toEqual([best]);
    expect(await ids({ excludeIds: [best] })).toEqual([near]);
  });
});

describe("tables", () => {
  it("starts with empty profile, tones and offers tables, only once", () => {
    store.ensureStarterTables();
    const tables = store.listTables();
    expect(tables.map((t) => t.name).sort()).toEqual(["offers", "profile", "tones"]);
    expect(tables.every((t) => t.kind === "shared" && t.entryCount === 0)).toBe(true);
  });

  it("turns a friendly name into a table name", () => {
    expect(store.createTable({ name: "Video Script", kind: "agent" }).name).toBe("video_script");
  });

  it("refuses duplicate names", () => {
    store.createTable({ name: "video_script", kind: "agent" });
    expect(() => store.createTable({ name: "Video script", kind: "agent" })).toThrow(UserError);
  });

  it("does not delete a table that still has entries", () => {
    const id = tableId("profile");
    store.saveEntry({ tableId: id, title: "What I do", content: "GTM setup" });
    expect(() => store.deleteTable(id)).toThrow(/still has entries/);
  });
});

describe("entries and versions", () => {
  it("keeps every version and can restore an old one as a new version", () => {
    const id = tableId("tones");
    const v1 = store.saveEntry({ tableId: id, title: "LinkedIn voice", content: "Formal" });
    const v2 = store.saveEntry({ id: v1.id, tableId: id, title: "LinkedIn voice", content: "Casual", baseVersion: 1 });
    expect(v2.version).toBe(2);

    const restored = store.restore(v1.id, 1);
    expect(restored.version).toBe(3);
    expect(restored.content).toBe("Formal");
    expect(store.history(v1.id).map((h) => h.version)).toEqual([3, 2, 1]);
    expect(store.history(v1.id)[0].reason).toBe("Restored version 1");
  });

  it("rejects a save based on an old version (someone else changed it)", () => {
    const id = tableId("tones");
    const e = store.saveEntry({ tableId: id, title: "A", content: "one" });
    store.saveEntry({ id: e.id, tableId: id, title: "A", content: "two", baseVersion: 1 });
    expect(() => store.saveEntry({ id: e.id, tableId: id, title: "A", content: "three", baseVersion: 1 })).toThrow(
      /changed while you were editing/,
    );
  });

  it("refuses empty titles and content", () => {
    expect(() => store.saveEntry({ tableId: tableId("profile"), title: " ", content: "x" })).toThrow(UserError);
    expect(() => store.saveEntry({ tableId: tableId("profile"), title: "x", content: "" })).toThrow(UserError);
  });

  it("hides deleted entries but keeps their history", () => {
    const id = tableId("offers");
    const e = store.saveEntry({ tableId: id, title: "GTM offer", content: "Setup in 30 days" });
    store.deleteEntry(e.id);
    expect(store.listEntries(id)).toEqual([]);
    expect(store.getEntry(e.id)).toBeNull();
    expect(store.listTables().find((t) => t.id === id)!.entryCount).toBe(0);
  });
});

describe("embeddings bookkeeping", () => {
  it("marks an entry for re-embedding when it changes, and ignores stale results", () => {
    const id = tableId("tones");
    const e = store.saveEntry({ tableId: id, title: "Voice", content: "Casual" });
    expect(store.countNeedingEmbedding("fake")).toBe(1);

    store.storeEmbedding(e.id, 1, "fake", fakeVector("Voice Casual"));
    expect(store.countNeedingEmbedding("fake")).toBe(0);

    store.saveEntry({ id: e.id, tableId: id, title: "Voice", content: "Formal", baseVersion: 1 });
    expect(store.countNeedingEmbedding("fake")).toBe(1);

    // A result computed for version 1 arrives late: it must not be stored for version 2.
    store.storeEmbedding(e.id, 1, "fake", fakeVector("Voice Casual"));
    expect(store.countNeedingEmbedding("fake")).toBe(1);
  });

  it("re-embeds everything when the model changes", () => {
    const e = store.saveEntry({ tableId: tableId("tones"), title: "Voice", content: "Casual" });
    store.storeEmbedding(e.id, 1, "fake", fakeVector("x"));
    expect(store.countNeedingEmbedding("other-model")).toBe(1);
  });
});

describe("search", () => {
  beforeEach(async () => {
    store.saveEntry({ tableId: tableId("tones"), title: "LinkedIn voice", content: "Short, casual, first person." });
    store.saveEntry({ tableId: tableId("offers"), title: "GTM offer", content: "The setup costs $900 per month." });
    store.saveEntry({ tableId: tableId("profile"), title: "What I do", content: "I set up go-to-market systems." });
    await embedAll();
  });

  it("finds by meaning even with no shared words", async () => {
    const hits = await store.search("how should I sound?");
    expect(hits[0].title).toBe("LinkedIn voice");
    expect(hits[0].matchedBy).toBe("meaning");
  });

  it("finds by words", async () => {
    const hits = await store.search("go-to-market");
    expect(hits[0].title).toBe("What I do");
    expect(["words", "both"]).toContain(hits[0].matchedBy);
  });

  it("ranks entries matching by both meaning and words first", async () => {
    const hits = await store.search("GTM price");
    expect(hits[0].title).toBe("GTM offer");
    expect(hits[0].matchedBy).toBe("both");
  });

  it("works with words only while the model is not ready", async () => {
    const offline = new KnowledgeStore(openDb(":memory:"), { ...fakeEmbedder, isReady: () => false });
    offline.ensureStarterTables();
    const t = offline.listTables()[0].id;
    offline.saveEntry({ tableId: t, title: "Refunds", content: "Full refund within 14 days." });
    const hits = await offline.search("refund");
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedBy).toBe("words");
  });

  it("returns nothing for an empty query", async () => {
    expect(await store.search("   ")).toEqual([]);
  });
});

describe("meaning cut-off (numbers measured with the real model)", () => {
  const keep = (sims: number[]) => sims.map((s) => s >= meaningCutoff(sims));

  it("keeps only the close-to-best matches", () => {
    // "what does it cost?" vs voice, offer, profile, Bangla profile
    expect(keep([0.806, 0.846, 0.827, 0.786])).toEqual([false, true, true, false]);
    // "how should I sound when writing?"
    expect(keep([0.847, 0.747, 0.772, 0.744])).toEqual([true, false, false, false]);
  });

  it("finds nothing for an unrelated question", () => {
    // "weather in Paris tomorrow"
    expect(keep([0.739, 0.737, 0.708, 0.699])).toEqual([false, false, false, false]);
  });
});
