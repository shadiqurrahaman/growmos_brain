import { decodeEntities } from "./entities";

/** Page text, links and addresses. The input is hostile: everything here looks at each part a bounded number of times. */

const MAX_LINKS = 400;
const MAX_HTML = 1_000_000;

export type PageContent = {
  url: string;
  /** What a visitor can read, as plain text, with the mailto addresses of the page at the top. */
  text: string;
  /** The same with a space at every formatting tag. An address counts only when it stands in both. */
  apart: string;
  links: { href: string; label: string }[];
};

/** Content that is code or never shown as text: skipped up to the closing tag. */
const RAW = new Set(["script", "style", "title", "textarea", "xmp", "iframe", "noembed"]);
/** Only these join the words around them; every other tag keeps them apart. */
const INLINE = new Set(["b", "i", "em", "strong", "u", "s", "small", "big", "mark", "font", "sub", "sup", "wbr"]);
/** Stands where a formatting tag was, until the two texts are made. */
const JOINT = "\uE000";
const LINE = new Set(["br", "p", "div", "li", "tr", "td", "th", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "table", "ul", "ol", "section", "address"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
/** A new one ends the one before it, as in a browser. */
const SELF_ENDING = new Set(["p", "li", "tr", "td", "th", "dt", "dd", "option"]);

type Tag = { name: string; closing: boolean; end: number; href: string; hidden: boolean };

const isSpace = (c: string) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";

/** The tag that starts at `open`, read once from left to right; null when it never ends. */
function readTag(html: string, open: number): Tag | null {
  let at = open + 1;
  const closing = html[at] === "/";
  if (closing) at++;
  const until = (stop: (c: string) => boolean) => {
    const from = at;
    while (at < html.length && !stop(html[at]!)) at++;
    return html.slice(from, at);
  };
  const skip = () => {
    while (at < html.length && (isSpace(html[at]!) || html[at] === "/")) at++;
  };
  const name = until((c) => isSpace(c) || c === "/" || c === ">").toLowerCase();
  const tag: Tag = { name, closing, end: 0, href: "", hidden: false };
  for (;;) {
    skip();
    if (at >= html.length) return null;
    if (html[at] === ">") return { ...tag, end: at + 1 };
    // A first "=" belongs to the name, as in a browser.
    const first = html[at++]!;
    const attribute = (first + until((c) => isSpace(c) || c === "/" || c === ">" || c === "=")).toLowerCase();
    let value = "";
    while (at < html.length && isSpace(html[at]!)) at++;
    if (html[at] === "=") {
      at++;
      while (at < html.length && isSpace(html[at]!)) at++;
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, at + 1);
        if (end < 0) return null;
        value = html.slice(at + 1, end);
        at = end + 1;
      } else value = until((c) => isSpace(c) || c === ">");
    }
    if (attribute === "href") tag.href ||= value.slice(0, 2_000);
    else if (attribute === "hidden") tag.hidden = true;
    else if (attribute === "aria-hidden") tag.hidden ||= value.trim().toLowerCase() === "true";
    else if (attribute === "style") tag.hidden ||= /display:none|visibility:hidden/.test(value.slice(0, 5_000).replace(/\s+/g, "").toLowerCase());
  }
}

/**
 * One pass over the page. Left out: comments, code, templates and elements hidden in the page itself (a common trap
 * for address collectors). Hidden menus still give their links, so contact pages are found.
 */
function readHtml(source: string): { text: string; apart: string; links: PageContent["links"]; mails: string[] } {
  const html = source.slice(0, MAX_HTML);
  const out: string[] = [];
  const links: PageContent["links"] = [];
  const mails = new Set<string>();
  /** Open elements, and for each name where they are on the stack. */
  const stack: { name: string; hidden: boolean; inert: boolean }[] = [];
  const where = new Map<string, number[]>();
  let hidden = 0;
  let inert = 0;
  let link: { href: string; from: number } | null = null;
  const add = (s: string) => void (hidden || out.push(s));
  const endLink = () => {
    if (!link) return;
    let label = "";
    for (let i = link.from; i < out.length && label.length < 100; i++) label += out[i]!.slice(0, 100);
    links.push({ href: link.href, label: decodeEntities(label).replaceAll(JOINT, "").replace(/\s+/g, " ").trim().slice(0, 100) });
    link = null;
  };
  const closeFrom = (index: number) => {
    while (stack.length > index) {
      const e = stack.pop()!;
      where.get(e.name)!.pop();
      if (e.hidden) hidden--;
      if (e.inert) inert--;
    }
  };
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    add(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[open + 1] ?? "")) {
      add("<");
      at = open + 1;
      continue;
    }
    const tag = readTag(html, open);
    // A tag that never ends hides the rest, as in a browser.
    if (!tag) {
      at = html.length;
      break;
    }
    at = tag.end;
    const { name } = tag;
    // <wbr> only says where a long word may break.
    if (name !== "wbr") add(INLINE.has(name) ? JOINT : LINE.has(name) ? "\n" : " ");
    if (tag.closing) {
      if (name === "a") endLink();
      const index = where.get(name)?.at(-1);
      if (index !== undefined) closeFrom(index);
      continue;
    }
    if (RAW.has(name)) {
      const close = new RegExp(`</${name}(?![a-z0-9])`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      const end = found ? html.indexOf(">", found.index) : -1;
      at = end < 0 ? html.length : end + 1;
      continue;
    }
    if (SELF_ENDING.has(name) && stack.at(-1)?.name === name) closeFrom(stack.length - 1);
    const unused = name === "template" || name === "noscript";
    // Pages that hide the whole body until a script ran are still read.
    const hides = unused || (tag.hidden && name !== "html" && name !== "body");
    if (name === "a") {
      endLink();
      const href = decodeEntities(tag.href).trim();
      if (href && !inert) {
        if (/^mailto:/i.test(href)) {
          let address = href.slice(7).split("?")[0]!;
          try {
            address = decodeURIComponent(address);
          } catch {
            /* as written */
          }
          if (!hidden && !hides && mails.size < 30 && address.length <= 320) mails.add(address.trim());
        } else if (links.length < MAX_LINKS) link = { href, from: out.length };
      }
    }
    if (!VOID.has(name)) {
      if (!where.has(name)) where.set(name, []);
      where.get(name)!.push(stack.length);
      stack.push({ name, hidden: hides, inert: unused });
      if (hides) hidden++;
      if (unused) inert++;
    }
  }
  add(html.slice(at));
  endLink();
  const read = (joint: string) => decodeEntities(out.join("")).replaceAll(JOINT, joint).replace(/\n{3,}/g, "\n\n").trim();
  return { text: read(""), apart: read(" "), links, mails: [...mails] };
}

export function readPage(url: string, type: "html" | "text", body: string): PageContent {
  if (type === "text") return { url, text: body.slice(0, 200_000), apart: body.slice(0, 200_000), links: [] };
  const { text, apart, links, mails } = readHtml(body);
  const top = mails.map((m) => `mailto:${m}\n`).join("");
  return { url, text: top + text.slice(0, 200_000), apart: top + apart.slice(0, 200_000), links };
}

const WANTED = [/contact|kontakt/i, /impress?um|imprint|legal[- ]notice/i, /team|people|staff|dentists|our[- ]doctors/i, /about|who[- ]we[- ]are|meet/i];

/** Links of the same website that look like contact, imprint, team or about pages, in that order. */
export function contactLinks(page: PageContent, site: string): string[] {
  const found: { url: string; rank: number; below: number }[] = [];
  const seen = new Set([page.url]);
  // For a company with its own page on a larger site, the pages below it come first.
  const own = `${new URL(page.url).pathname.replace(/\/+$/, "")}/`;
  for (const link of page.links) {
    let url: URL;
    try {
      url = new URL(link.href, page.url);
    } catch {
      continue;
    }
    url.hash = "";
    if (url.hostname.replace(/^www\./, "") !== site || seen.has(url.href)) continue;
    const rank = WANTED.findIndex((w) => w.test(url.pathname) || w.test(link.label));
    if (rank < 0) continue;
    seen.add(url.href);
    found.push({ url: url.href, rank, below: own !== "/" && url.pathname.startsWith(own) ? 0 : 1 });
  }
  return found.sort((a, b) => a.below - b.below || a.rank - b.rank).map((f) => f.url);
}

/** "name [at] domain (dot) com" written out as an address. */
function plainSpelling(text: string): string {
  return text
    .replace(/[ \t]{0,3}[[({][ \t]{0,3}at[ \t]{0,3}[\])}][ \t]{0,3}/gi, "@")
    .replace(/[ \t]{0,3}[[({][ \t]{0,3}dot[ \t]{0,3}[\])}][ \t]{0,3}/gi, ".");
}

/** Characters that don't show (soft hyphen, zero width) are taken out, so they can't cut a word in two. */
const flat = (s: string) =>
  s.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}+/gu, "").toLowerCase().replace(/\s+/g, " ");

/** Whether `wanted` stands in the text as a whole, not as part of a longer word or address. */
function standsIn(text: string, wanted: string, before: RegExp, after: RegExp): boolean {
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (!before.test(text.slice(Math.max(0, at - 2), at)) && !after.test(text.slice(at + wanted.length, at + wanted.length + 2))) return true;
  }
  return false;
}

/**
 * The address stands on the page (as written, as a mailto link, or in the "[at]" spelling). "<b>Email</b>anna@..." can
 * be read in two ways, so it must stand there in both: rather miss one than make one up.
 */
export function emailOnPage(page: PageContent, email: string): boolean {
  return addressIn(page.text, email) && (page.apart === page.text || addressIn(page.apart, email));
}

function addressIn(text: string, email: string): boolean {
  // Nothing an address may hold (RFC 5321) stands right before it, and it doesn't go on after it. A mark after it
  // ends the sentence unless more letters follow.
  return standsIn(
    flat(plainSpelling(text)),
    flat(email),
    /[\p{L}\p{N}.!#$%&'*+\-/=?^_`{|}~@]$/u,
    /^(?:[\p{L}\p{N}_\-@]|[.!#$%&'*+/=?^`{|}~][\p{L}\p{N}])/u,
  );
}

/** A name or role written on the page, word for word. */
export function phraseOnPage(page: PageContent, phrase: string): boolean {
  const wanted = flat(phrase).trim();
  return wanted.length > 1 && standsIn(flat(page.text), wanted, /[\p{L}\p{N}]$/u, /^[\p{L}\p{N}]/u);
}
