import type { EmbeddingStatus } from "@growmos/shared";
import type { Embedder, KnowledgeStore } from "./knowledge";

/**
 * Local embeddings with a small multilingual model (it handles Bangla and English).
 * The model is downloaded once into the app's data folder, then works offline.
 *
 * Every PC must use the same model: embeddings from different models can't be compared.
 * Changing MODEL later makes every entry "stale", and the worker re-embeds them all.
 */
export const MODEL = "Xenova/multilingual-e5-small";
const DTYPE = "q8";
const BATCH = 8;

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{
  data: Float32Array;
  dims: number[];
}>;

type ProgressEvent = { status: string; file?: string; loaded?: number; total?: number };

export class EmbeddingService implements Embedder {
  readonly model = MODEL;
  private extractor: Extractor | null = null;
  private status: EmbeddingStatus = { state: "idle", progress: 0, message: "", pending: 0 };
  private listeners = new Set<(s: EmbeddingStatus) => void>();
  private working = false;
  private again = false;

  constructor(private cacheDir: string, private store: KnowledgeStore) {}

  getStatus(): EmbeddingStatus {
    return { ...this.status, pending: this.store.countNeedingEmbedding(MODEL) };
  }

  onStatus(listener: (s: EmbeddingStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isReady() {
    return this.extractor !== null;
  }

  /** Loads the model (downloading it the first time), then embeds anything waiting. */
  async start() {
    if (this.extractor || this.status.state === "downloading" || this.status.state === "loading") return;
    this.setStatus({ state: "loading", progress: 0, message: "Preparing smart search" });
    try {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.cacheDir = this.cacheDir;
      env.allowRemoteModels = true;

      const files = new Map<string, { loaded: number; total: number }>();
      const extractor = await pipeline("feature-extraction", MODEL, {
        dtype: DTYPE,
        progress_callback: (e: ProgressEvent) => {
          let loaded = 0;
          let total = 0;
          if (e.status === "progress_total" && e.total) {
            loaded = e.loaded ?? 0;
            total = e.total;
          } else if (e.status === "progress" && e.file && e.total) {
            files.set(e.file, { loaded: e.loaded ?? 0, total: e.total });
            for (const f of files.values()) {
              loaded += f.loaded;
              total += f.total;
            }
          } else {
            return;
          }
          this.setStatus({
            state: "downloading",
            progress: total ? Math.round((loaded / total) * 100) : 0,
            message: "Downloading the search model (first run only)",
          });
        },
      });
      this.extractor = extractor as unknown as Extractor;
      this.setStatus({ state: "ready", progress: 100, message: "Smart search is ready" });
      this.kick();
    } catch (err) {
      console.error("[embeddings] failed to load model", err);
      this.setStatus({
        state: "error",
        progress: 0,
        message: "Smart search couldn't start. Check your internet connection; word search still works.",
      });
    }
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const [v] = await this.embed([`query: ${text}`]);
    return v;
  }

  /** Embeds pending entries in the background. Safe to call often. */
  kick() {
    if (!this.extractor) return;
    if (this.working) {
      this.again = true;
      return;
    }
    this.working = true;
    void this.drain().finally(() => {
      this.working = false;
      if (this.again) {
        this.again = false;
        this.kick();
      }
    });
  }

  private async drain() {
    for (;;) {
      const batch = this.store.entriesNeedingEmbedding(MODEL, BATCH);
      if (!batch.length) break;
      try {
        const vectors = await this.embed(batch.map((b) => `passage: ${b.text}`));
        batch.forEach((b, i) => this.store.storeEmbedding(b.id, b.version, MODEL, vectors[i]));
      } catch (err) {
        console.error("[embeddings] batch failed", err);
        break;
      }
      this.emit();
    }
    this.emit();
  }

  private async embed(texts: string[]): Promise<Float32Array[]> {
    if (!this.extractor) throw new Error("Embedding model is not loaded yet.");
    const out = await this.extractor(texts, { pooling: "mean", normalize: true });
    const dim = out.dims[out.dims.length - 1];
    return texts.map((_, i) => out.data.slice(i * dim, (i + 1) * dim));
  }

  private setStatus(partial: Omit<EmbeddingStatus, "pending">) {
    this.status = { ...this.status, ...partial };
    this.emit();
  }

  private emit() {
    const s = this.getStatus();
    for (const l of this.listeners) l(s);
  }
}
