import { Button, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { ArrowUpload20Regular } from "@fluentui/react-icons";
import type { KbFileRead } from "@growmos/shared";
import { useRef, useState, type DragEvent } from "react";

/** The engine's limits, checked here too so a huge file is never read into memory. */
const MAX_FILES = 10;
const MAX_BYTES = 20 * 1024 * 1024;

const hasFiles = (e: { dataTransfer: DataTransfer | null }) => !!e.dataTransfer?.types.includes("Files");

/**
 * A file dropped where nothing takes it must do nothing (the window would open it instead). Places that take files
 * call `preventDefault` first (`useFileDrop`).
 */
export function ignoreStrayDrops() {
  for (const type of ["dragover", "drop"] as const) {
    window.addEventListener(type, (e) => {
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "none";
    });
  }
}

/** Handlers for a place that takes dropped files. `over` = files are being held above it. */
export function useFileDrop(onFiles: (files: File[]) => void, off = false) {
  const [over, setOver] = useState(false);
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (off || !hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        setOver(false);
        if (off || !hasFiles(e)) return;
        e.preventDefault();
        const files = [...e.dataTransfer.files];
        if (files.length) onFiles(files);
      },
    },
  };
}

let refused = 0;

/** Sends the documents to the engine as name and bytes; one result per file, in the same order. */
export async function readDocuments(files: File[], tableId?: string): Promise<KbFileRead[]> {
  if (files.length > MAX_FILES) throw new Error(`${MAX_FILES} files at most.`);
  const fits = files.filter((f) => f.size <= MAX_BYTES);
  const read = fits.length
    ? await window.growmos.kb.readFiles(await Promise.all(fits.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() }))), tableId)
    : [];
  let next = 0;
  return files.map((f) =>
    f.size <= MAX_BYTES ? read[next++]! : { id: `big-${++refused}`, name: f.name, proposals: [], problem: "This file is too big (20 MB at most)." },
  );
}

const useStyles = makeStyles({
  area: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "6px",
    padding: "14px",
    border: `1px dashed ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusXLarge,
  },
  over: { border: "1px dashed #0f6cbd", background: "#ebf3fc" },
  kinds: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
});

/** "Upload files": the button, or with `area` a place to drop them on that holds it. */
export function UploadFiles({ onFiles, disabled, area }: { onFiles: (files: File[]) => void; disabled?: boolean; area?: boolean }) {
  const s = useStyles();
  const input = useRef<HTMLInputElement>(null);
  const drop = useFileDrop(onFiles, disabled);
  const button = (
    <>
      <Button icon={<ArrowUpload20Regular />} disabled={disabled} onClick={() => input.current?.click()}>
        Upload files
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".pdf,.docx,.doc,.md,.markdown,.txt"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          // So the same file can be chosen again.
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
  if (!area) return button;
  return (
    <div className={mergeClasses(s.area, drop.over && s.over)} {...drop.handlers}>
      {button}
      <span className={s.kinds}>PDF, Word, Markdown, text</span>
    </div>
  );
}
