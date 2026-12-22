/**
 * Types shared by the GrowMos engine (Electron main process) and the screens (renderer).
 * The renderer never touches the database: it calls the engine through `window.growmos`,
 * whose shape is `GrowmosApi` below.
 */

export type KbTableKind = "shared" | "agent";

export type KbTable = {
  id: string;
  name: string;
  kind: KbTableKind;
  description: string;
  entryCount: number;
  createdAt: string;
  updatedAt: string;
};

export type KbEntry = {
  id: string;
  tableId: string;
  title: string;
  content: string;
  version: number;
  updatedAt: string;
  updatedBy: string;
};

export type KbEntryVersion = {
  version: number;
  title: string;
  content: string;
  changedBy: string;
  reason: string | null;
  createdAt: string;
};

export type SearchHit = {
  entryId: string;
  tableId: string;
  tableName: string;
  title: string;
  snippet: string;
  score: number;
  /** "meaning" = found by embedding similarity, "words" = found by keyword match, "both" = both. */
  matchedBy: "meaning" | "words" | "both";
};

export type EmbeddingStatus = {
  state: "idle" | "downloading" | "loading" | "ready" | "error";
  /** 0–100 while downloading the model the first time. */
  progress: number;
  message: string;
  /** Entries still waiting for an embedding. */
  pending: number;
};

export type UpdateStatus = {
  state: "idle" | "checking" | "downloading" | "ready" | "error";
  /** 0-100 while an update downloads. */
  progress: number;
  /** The new version once it is ready (or downloading). */
  version: string | null;
};

export type AppInfo = {
  version: string;
  dataFolder: string;
  filesFolder: string;
};

export type GrowmosApi = {
  app: {
    info(): Promise<AppInfo>;
    openFilesFolder(): Promise<void>;
  };
  kb: {
    listTables(): Promise<KbTable[]>;
    createTable(input: { name: string; kind: KbTableKind; description?: string }): Promise<KbTable>;
    deleteTable(id: string): Promise<void>;
    listEntries(tableId: string): Promise<KbEntry[]>;
    getEntry(id: string): Promise<KbEntry | null>;
    saveEntry(input: {
      id?: string;
      tableId: string;
      title: string;
      content: string;
      /** The version the user started editing from; a mismatch means someone else changed it. */
      baseVersion?: number;
      reason?: string;
    }): Promise<KbEntry>;
    deleteEntry(id: string): Promise<void>;
    history(entryId: string): Promise<KbEntryVersion[]>;
    restore(entryId: string, version: number): Promise<KbEntry>;
    search(query: string, limit?: number): Promise<SearchHit[]>;
  };
  embeddings: {
    status(): Promise<EmbeddingStatus>;
    onStatus(listener: (status: EmbeddingStatus) => void): () => void;
  };
  updates: {
    status(): Promise<UpdateStatus>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
    /** Closes GrowMos, installs the downloaded update and reopens it. */
    restart(): Promise<void>;
  };
};

/** Table and folder names: lowercase letters, digits and underscores, like "post_generation". */
export const TABLE_NAME = /^[a-z][a-z0-9_]{1,39}$/;

export function toTableName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "t_$1")
    .slice(0, 40);
}
