/** A document as a flat list: headings, paragraphs, and lines (list items, table rows) that stay under each other. */
export type Block = { type: "heading" | "para" | "line"; text: string };

export type Part = { heading: string; content: string };

/** Agents read at most 1,500 characters of an entry. */
export const PART_CHARS = 1_400;
/** A rest shorter than this takes something from the part before it. */
const TINY = 200;
/** Text is handed to the sentence finder in windows: its cost grows faster than the text. */
const WINDOW = 5_000;

type Unit = { text: string; joint: string };

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** Cuts a text that is longer than a part: at sentences, else at spaces, else anywhere between two characters. */
function cut(text: string): string[] {
  const out: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + WINDOW);
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > at + WINDOW / 2) end = space + 1;
    }
    for (const { segment } of sentences.segment(text.slice(at, end))) {
      if (current.length + segment.length > PART_CHARS) push();
      let rest = segment;
      while (rest.length > PART_CHARS) {
        let stop = rest.lastIndexOf(" ", PART_CHARS);
        if (stop < PART_CHARS / 2) stop = rest.charCodeAt(PART_CHARS - 1) >> 10 === 0x36 ? PART_CHARS - 1 : PART_CHARS;
        current = rest.slice(0, stop);
        push();
        rest = rest.slice(stop);
      }
      current += rest;
    }
    at = end;
  }
  push();
  return out;
}

const size = (units: Unit[]) => units.reduce((n, u, i) => n + u.text.length + (i ? u.joint.length : 0), 0);
const join = (units: Unit[]) => units.map((u, i) => (i ? u.joint : "") + u.text).join("");

function pack(units: Unit[]): string[] {
  const groups: Unit[][] = [];
  let group: Unit[] = [];
  let length = 0;
  for (const u of units) {
    if (group.length && length + u.joint.length + u.text.length > PART_CHARS) {
      groups.push(group);
      group = [];
      length = 0;
    }
    length += (group.length ? u.joint.length : 0) + u.text.length;
    group.push(u);
  }
  if (group.length) groups.push(group);
  if (groups.length > 1) {
    const last = groups.at(-1)!;
    const before = groups.at(-2)!;
    while (before.length > 1 && size(last) < TINY && size([before.at(-1)!, ...last]) <= PART_CHARS) last.unshift(before.pop()!);
  }
  return groups.map(join);
}

/** Parts of at most PART_CHARS, cut at headings first, then between blocks, then between sentences. Words unchanged. */
export function splitBlocks(blocks: Block[]): Part[] {
  const parts: Part[] = [];
  let heading = "";
  let units: Unit[] = [];
  /** Headings with nothing of their own yet: kept as lines, so no word gets lost. */
  let open: string[] = [];
  const close = () => {
    for (const content of pack(units)) parts.push({ heading, content });
    units = [];
  };
  let previous: Block["type"] = "para";
  const add = (type: Block["type"], text: string) => {
    const joint = type === "line" && previous === "line" ? "\n" : "\n\n";
    previous = type;
    if (text.length <= PART_CHARS) units.push({ text, joint });
    else cut(text).forEach((piece, i) => units.push({ text: piece, joint: i ? " " : joint }));
  };
  for (const block of blocks) {
    const text = block.text.trim();
    if (!text) continue;
    if (block.type === "heading") {
      if (units.length) close();
      if (heading && !parts.some((p) => p.heading === heading) && !open.includes(heading)) open.push(heading);
      heading = text.replace(/\s+/g, " ");
      previous = "para";
      continue;
    }
    for (const parent of open) add("para", parent);
    open = [];
    add(block.type, text);
  }
  if (!units.length && heading && !parts.some((p) => p.heading === heading)) {
    // The document ends with headings only.
    for (const parent of open) add("para", parent);
    add("para", heading);
  }
  close();
  return parts;
}
