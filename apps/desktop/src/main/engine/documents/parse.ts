import mammoth from "mammoth";
import { getDocumentProxy } from "unpdf";
import WordExtractor from "word-extractor";
import { decodeEntities } from "../web/entities";
import { boundedZip } from "../zip";
import { splitBlocks, type Block, type Part } from "./split";

/**
 * Reads one uploaded document. The file is untrusted: this runs in a worker thread with a time and a memory limit.
 * What kind it is is decided by its content, and by its name where the content can't tell (text and Markdown).
 */

export type Kind = "pdf" | "docx" | "doc" | "md" | "markdown" | "txt";

export type Parsed = {
  kind: Kind;
  parts: Part[];
  /** Only the start of the document was read. */
  cut: boolean;
  /** Some characters have no meaning in the file and are missing. */
  unclear: boolean;
};

/** What stands for a character the file can't name (some PDFs, mostly non-Latin scripts). */
const UNKNOWN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/g;

export const PROBLEMS = {
  kind: "This kind of file can't be read. Use PDF, Word, Markdown or text.",
  password: "This PDF has a password.",
  empty: "No text found. It may be a scan.",
  big: "This file is too big (20 MB at most).",
  broken: "This file couldn't be read.",
};

/** A reason the owner is told; anything else that goes wrong is "This file couldn't be read." */
export class Unreadable extends Error {}

/** More text than 300 parts can hold. */
const MAX_TEXT = 1_000_000;
const MAX_PDF_PAGES = 1_000;
const MAX_DOCX_BYTES = 30 * 1024 * 1024;

export async function parseDocument(name: string, bytes: Uint8Array): Promise<Parsed> {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  let kind: Kind;
  let read: { blocks: Block[]; cut: boolean };
  if (file.subarray(0, 1024).includes("%PDF-")) {
    kind = "pdf";
    read = await readPdf(file);
  } else if (file.length >= 8 && file.readUInt32BE(0) === 0xd0cf11e0) {
    // The same container holds old spreadsheets and presentations.
    if (ext !== "doc" && ext !== "docx") throw new Unreadable(PROBLEMS.kind);
    kind = "doc";
    read = await readDoc(file);
  } else if (file.length >= 4 && file.readUInt32LE(0) === 0x04034b50) {
    if (ext !== "docx" && ext !== "doc") throw new Unreadable(PROBLEMS.kind);
    kind = "docx";
    read = await readDocx(file);
  } else if (ext === "md" || ext === "markdown" || ext === "txt") {
    kind = ext;
    const text = decodeText(file);
    read = { blocks: textBlocks(text.slice(0, MAX_TEXT), ext !== "txt"), cut: text.length > MAX_TEXT };
  } else {
    throw new Unreadable(ext === "pdf" || ext === "docx" || ext === "doc" ? PROBLEMS.broken : PROBLEMS.kind);
  }
  let unclear = false;
  const blocks = read.blocks.map((b) => {
    const text = b.text.replace(UNKNOWN, "");
    if (text !== b.text) unclear = true;
    return { ...b, text };
  });
  const parts = splitBlocks(blocks);
  if (!parts.length) throw new Unreadable(PROBLEMS.empty);
  return { kind, parts, cut: read.cut, unclear };
}

// ── Text and Markdown ──────────────────────────────────────────────────────

/** UTF-16 with a mark, else UTF-8, else Windows-1252. */
export function decodeText(file: Buffer): string {
  const utf16 = file[0] === 0xff && file[1] === 0xfe ? "utf-16le" : file[0] === 0xfe && file[1] === 0xff ? "utf-16be" : null;
  let text: string;
  if (utf16) text = new TextDecoder(utf16).decode(file);
  else {
    if (file.includes(0)) throw new Unreadable(PROBLEMS.broken);
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(file);
    } catch {
      text = new TextDecoder("windows-1252").decode(file);
    }
  }
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** Blank lines end a paragraph; list items and table rows keep a line each; Markdown headings start a section. */
export function textBlocks(text: string, markdown: boolean): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let fence = false;
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "para", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bare = line.trimStart();
    if (markdown && (bare.startsWith("```") || bare.startsWith("~~~"))) {
      fence = !fence;
      paragraph.push(line);
    } else if (!bare) {
      flush();
    } else if (markdown && !fence && /^#{1,6}[ \t]/.test(line)) {
      flush();
      let title = line.replace(/^#+[ \t]+/, "");
      let end = title.length;
      while (end > 0 && title[end - 1] === "#") end--;
      if (end < title.length && (end === 0 || title[end - 1] === " ")) title = title.slice(0, end).trim();
      blocks.push({ type: "heading", text: title });
    } else if (markdown && !fence && paragraph.length === 1 && /^(=+|-{3,})$/.test(bare)) {
      blocks.push({ type: "heading", text: paragraph.pop()! });
    } else if (!fence && /^([-*+•]|\d{1,3}[.)]|\|)[ \t|-]/.test(bare)) {
      flush();
      blocks.push({ type: "line", text: line });
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

// ── Word ───────────────────────────────────────────────────────────────────

async function readDocx(file: Buffer) {
  const names = new Set<string>();
  const safe = boundedZip(file, {
    maxBytes: MAX_DOCX_BYTES,
    maxParts: 5_000,
    // Text, styles and numbering; pictures and everything else stay packed.
    wanted: (name) => {
      names.add(name);
      return /\.(xml|rels)$/i.test(name);
    },
    tooBig: () => new Unreadable("This file is too big once opened."),
    unreadable: () => new Unreadable(PROBLEMS.broken),
  });
  if (!names.has("word/document.xml")) throw new Unreadable(names.has("[Content_Types].xml") ? PROBLEMS.kind : PROBLEMS.broken);
  const { value } = await mammoth.convertToHtml(
    { buffer: safe },
    {
      styleMap: ["p[style-name='Title'] => h1:fresh"],
      // Pictures aren't read, and files outside the document never are.
      convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
      externalFileAccess: false,
    },
  );
  return htmlBlocks(value);
}

/** The HTML mammoth writes (well formed, text escaped), read in one pass. */
export function htmlBlocks(html: string): { blocks: Block[]; cut: boolean } {
  const blocks: Block[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  let text = "";
  let cells: string[] | null = null;
  let marker = "";
  let total = 0;
  const flush = (type: Block["type"]) => {
    const value = decodeEntities(text).trim();
    text = "";
    if (!value) return;
    total += value.length;
    blocks.push({ type: marker ? "line" : type, text: marker + value });
    marker = "";
  };
  for (const [token, slash, tag] of html.matchAll(/<(\/?)([a-z0-9]+)[^<>]*>|[^<]+/gi)) {
    if (total > MAX_TEXT) return { blocks, cut: true };
    if (tag === undefined) {
      text += token;
      continue;
    }
    const name = tag.toLowerCase();
    const closing = slash === "/";
    if (name === "br") text += "\n";
    else if (name === "tr") {
      if (!closing) cells = [];
      else if (cells) {
        const row = cells.join(" | ");
        if (row.replace(/[ |]/g, "")) blocks.push({ type: "line", text: row });
        total += row.length;
        cells = null;
        text = "";
      }
    } else if (cells) {
      if (closing && (name === "td" || name === "th")) {
        cells.push(decodeEntities(text).replace(/\s+/g, " ").trim());
        text = "";
      } else if (closing && (name === "p" || name === "li")) text += " ";
    } else if (name === "ul" || name === "ol") {
      flush("line");
      if (closing) lists.pop();
      else lists.push({ ordered: name === "ol", n: 0 });
    } else if (name === "li") {
      flush("line");
      marker = "";
      const list = lists.at(-1);
      if (!closing && list) marker = `${"  ".repeat(lists.length - 1)}${list.ordered ? `${++list.n}.` : "-"} `;
    } else if (closing && /^h[1-6]$/.test(name)) flush("heading");
    else if (closing && name === "p") flush("para");
  }
  flush("para");
  return { blocks, cut: false };
}

/** Old .doc files give plain text only: no headings, table cells separated by tabs. */
async function readDoc(file: Buffer) {
  const body = (await new WordExtractor().extract(file)).getBody();
  const text = body.slice(0, MAX_TEXT).replace(/\r\n?/g, "\n");
  const blocks = text.split("\n").map((line): Block => {
    const row = line.includes("\t");
    return { type: row ? "line" : "para", text: row ? line.split("\t").map((c) => c.trim()).filter(Boolean).join(" | ") : line };
  });
  return { blocks, cut: body.length > MAX_TEXT };
}

// ── PDF ────────────────────────────────────────────────────────────────────

type Line = { text: string; y: number; size: number; page: number };

/** Only text is asked of pdf.js: nothing in the document is rendered and no script of it runs. */
async function readPdf(file: Buffer) {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(file), { verbosity: 0, isEvalSupported: false } as never);
  } catch (err) {
    throw new Unreadable((err as Error)?.name === "PasswordException" ? PROBLEMS.password : PROBLEMS.broken);
  }
  const pages: Line[][] = [];
  let total = 0;
  const count = Math.min(pdf.numPages, MAX_PDF_PAGES);
  let read = 0;
  for (; read < count && total <= MAX_TEXT; read++) {
    const page = await pdf.getPage(read + 1);
    const { items } = await page.getTextContent();
    const lines: Line[] = [];
    let line: Line | null = null;
    let right = 0;
    const end = () => {
      if (line && line.text.trim()) {
        line.text = line.text.replace(/[ \t]+/g, " ").trim();
        total += line.text.length;
        lines.push(line);
      }
      line = null;
    };
    for (const item of items as { str?: string; transform: number[]; width: number; hasEOL?: boolean }[]) {
      if (typeof item.str !== "string") continue;
      const [, , c, d, x, y] = item.transform as [number, number, number, number, number, number];
      const size = Math.hypot(c, d) || 1;
      if (item.str.trim()) {
        if (line && Math.abs(y - line.y) > Math.max(size, line.size) * 0.5) end();
        if (!line) line = { text: "", y, size, page: read };
        else {
          const gap = x - right;
          // A wide gap is the next column of a table.
          if (gap > size * 2.5) line.text += " | ";
          else if (gap > size * 0.15 && !line.text.endsWith(" ")) line.text += " ";
          line.size = Math.max(line.size, size);
        }
        line.text += item.str;
        right = x + item.width;
      }
      // Blank items are left out: the gap between the words around them says more (they can span a whole table column).
      if (item.hasEOL) end();
    }
    end();
    pages.push(lines);
    page.cleanup();
  }
  await pdf.loadingTask.destroy();
  return { blocks: pdfBlocks(withoutRunningLines(pages)), cut: read < pdf.numPages };
}

const PAGE_NUMBER = /^[-–—|\s]*(?:(?:page|seite|পৃষ্ঠা)\s*)?[\p{Nd}]{1,4}(?:\s*(?:\/|of|von)\s*[\p{Nd}]{1,4})?[-–—|\s]*$/iu;

/**
 * Takes out headers, footers and page numbers, only when certain: at the top or bottom of a page, at the same height,
 * with the same text on most pages (three at least).
 */
export function withoutRunningLines(pages: Line[][]): Line[] {
  const edges = (lines: Line[]) => {
    const byHeight = [...lines].sort((a, b) => b.y - a.y);
    return new Set([...byHeight.slice(0, 2), ...byHeight.slice(-2)]);
  };
  const key = (l: Line) => `${Math.round(l.y / 4)}:${PAGE_NUMBER.test(l.text) ? "#" : l.text}`;
  const seen = new Map<string, number>();
  const marked = pages.map(edges);
  for (const set of marked) for (const k of new Set([...set].map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
  const needed = Math.max(3, Math.ceil(pages.length * 0.6));
  return pages.flatMap((lines, i) => lines.filter((l) => !(marked[i]!.has(l) && seen.get(key(l))! >= needed)));
}

/** Lines to headings (bigger than the body text) and paragraphs (a wider gap starts a new one). */
function pdfBlocks(lines: Line[]): Block[] {
  const sizes = new Map<number, number>();
  for (const l of lines) sizes.set(Math.round(l.size * 2), (sizes.get(Math.round(l.size * 2)) ?? 0) + l.text.length);
  const body = ([...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 20) / 2;
  const blocks: Block[] = [];
  let text = "";
  let last: Line | null = null;
  const flush = () => {
    if (text) blocks.push({ type: "para", text });
    text = "";
  };
  for (const line of lines) {
    const heading = line.size > body * 1.15 && line.text.length <= 150 && /\p{L}/u.test(line.text);
    const samePage = last?.page === line.page;
    if (heading) {
      flush();
      const previous = blocks.at(-1);
      // A heading over two lines.
      if (previous?.type === "heading" && samePage && Math.abs(last!.size - line.size) < 0.5 && last!.y - line.y < line.size * 1.7) {
        previous.text += ` ${line.text}`;
      } else blocks.push({ type: "heading", text: line.text });
    } else {
      const apart = last && samePage && (last.y - line.y > line.size * 1.8 || line.y > last.y);
      const row = line.text.includes(" | ");
      const item = /^([-*•▪◦]|\d{1,3}[.)])\s/.test(line.text);
      if (apart) flush();
      if (row || item) {
        flush();
        blocks.push({ type: "line", text: line.text });
      } else if (!text) {
        const previous = blocks.at(-1);
        // The second line of a list item.
        if (previous?.type === "line" && !apart && samePage && !previous.text.includes(" | ")) previous.text = joinLines(previous.text, line.text);
        else text = line.text;
      } else text = joinLines(text, line.text);
    }
    last = line;
  }
  flush();
  return blocks;
}

/** A word broken by a hyphen at the line's end is put together again. */
export function joinLines(before: string, after: string): string {
  if (before.endsWith("\u00ad")) return before.slice(0, -1) + after;
  if (/\p{Ll}-$/u.test(before) && /^\p{Ll}/u.test(after) && !/^(und|oder|and|or)\b/.test(after)) return before.slice(0, -1) + after;
  return `${before} ${after}`;
}
