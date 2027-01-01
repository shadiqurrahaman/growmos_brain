import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { pipeline, Readable } from "node:stream";
import { checkedUrl, isPublicAddress, type Interfaces } from "./address";
import { allowedBy, parseRobots } from "./robots";
import type { WebResponse, WebTransport } from "./transport";

/** Product name only: nothing about the owner goes to the sites. */
export const BOT_NAME = "GrowMosBot";
const HEADERS = {
  "user-agent": `${BOT_NAME}/1.0`,
  accept: "text/html,text/plain;q=0.9",
  "accept-encoding": "gzip, deflate, br",
};

export const MAX_BYTES = 2 * 1024 * 1024;
/** Unpack in large pieces: every piece waits for a free thread, so 128 small ones took seconds on a busy PC. */
const PIECES = { chunkSize: 256 * 1024 };
export const MAX_REDIRECTS = 5;
export const TIMEOUT_MS = 10_000;
/** Addresses of one name that are tried before the site counts as unreachable. */
const MAX_ADDRESSES = 3;
export const MAX_PAGES = 60;
/** Every connection of a search: pages, robots.txt and redirects. */
export const MAX_REQUESTS = 150;
const SITE_PAUSE_MS = 1_000;

/** Social networks and directories behind logins: never asked. */
const SKIPPED = [
  "linkedin.com", "facebook.com", "fb.com", "instagram.com", "threads.net", "twitter.com", "x.com", "tiktok.com", "youtube.com",
  "pinterest.com", "reddit.com", "snapchat.com", "whatsapp.com", "t.me", "xing.com", "glassdoor.com", "indeed.com", "yelp.com",
  "crunchbase.com", "zoominfo.com", "apollo.io", "rocketreach.co", "signalhire.com", "lusha.com", "trustpilot.com", "google.com",
];

export const isSkippedSite = (host: string) => SKIPPED.some((s) => host === s || host.endsWith(`.${s}`));

/** The same website with or without "www.". */
export const siteOf = (host: string) => host.replace(/^www\./, "");

export type Page = { url: string; type: "html" | "text"; body: string };
export type ReadProblem = "skipped" | "login" | "robots" | "type" | "missing" | "unreachable";

export type FetcherOptions = {
  transport: WebTransport;
  signal: AbortSignal;
  pauseMs?: number;
  timeoutMs?: number;
  interfaces?: Interfaces;
};

/**
 * Reads public web pages for one search. It resolves names itself, checks every address, connects to the checked one,
 * and does all of that again for each redirect. No cookies, no login, no scripts.
 */
export class Fetcher {
  pages = 0;
  requests = 0;
  /** Something wasn't read because the search used up its pages or connections. */
  limited = false;
  /** Why the last page that came back null wasn't read. */
  problem: ReadProblem = "unreachable";
  /** Origins that moved within their website ("a.test" to "www.a.test"), so the move isn't asked about each time. */
  private moved = new Map<string, string>();
  private robotsCache = new Map<string, ReturnType<typeof parseRobots> | null>();
  private lastAt = new Map<string, number>();
  /** One request at a time per site. */
  private queues = new Map<string, Promise<unknown>>();

  constructor(private options: FetcherOptions) {}

  /**
   * A page, or null when it must not or can't be read. `site`: only answer from this website (redirects elsewhere
   * are not followed).
   */
  async page(address: string, site?: string): Promise<Page | null> {
    if (this.pages >= MAX_PAGES) {
      this.limited = true;
      return null;
    }
    let url = this.current(checkedUrl(address));
    this.problem = "unreachable";
    let counted = false;
    for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
      if (isSkippedSite(url.hostname) || (site && siteOf(url.hostname) !== site)) {
        this.problem = "skipped";
        return null;
      }
      if (!(await this.allowed(url))) {
        // No rules at all means the site didn't answer.
        this.problem = this.robotsCache.get(url.origin) ? "robots" : "unreachable";
        return null;
      }
      if (!counted) {
        this.pages++;
        counted = true;
      }
      const out = await this.one(url, MAX_BYTES);
      if (!out) return null;
      if (out.redirect) {
        if (out.redirect.pathname === url.pathname) this.learn(url, out.redirect);
        url = out.redirect;
        continue;
      }
      if (out.status !== 200 || !out.type) {
        this.problem = out.status === 401 || out.status === 403 ? "login" : out.status !== 200 ? "missing" : "type";
        return null;
      }
      return { url: url.href, type: out.type, body: out.body };
    }
    return null;
  }

  private learn(from: URL, to: URL) {
    if (from.origin !== to.origin && siteOf(from.hostname) === siteOf(to.hostname)) this.moved.set(from.origin, to.origin);
  }

  /** The same address where the website now answers. Every check applies to it as to any other. */
  private current(url: URL | null): URL | null {
    const origin = url && this.moved.get(url.origin);
    return url && origin ? checkedUrl(`${origin}${url.pathname}${url.search}`) : url;
  }

  private async allowed(url: URL): Promise<boolean> {
    const origin = url.origin;
    let rules = this.robotsCache.get(origin);
    if (rules === undefined) {
      rules = await this.robots(new URL("/robots.txt", origin));
      this.robotsCache.set(origin, rules);
    }
    return rules !== null && allowedBy(rules, `${url.pathname}${url.search}`);
  }

  /** null = the site can't say what is allowed (server error, no answer): then nothing is read. */
  private async robots(start: URL): Promise<ReturnType<typeof parseRobots> | null> {
    let url: URL | null = start;
    for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
      if (isSkippedSite(url.hostname)) return null;
      const out: Outcome | null = await this.one(url, 500 * 1024, true);
      if (!out) return null;
      if (out.redirect) {
        if (out.redirect.pathname === url.pathname) this.learn(url, out.redirect);
        url = out.redirect;
        continue;
      }
      if (out.status === 200) return parseRobots(out.body, BOT_NAME);
      // "There is none" allows everything.
      return out.status >= 400 && out.status < 500 ? [] : null;
    }
    return null;
  }

  private one(url: URL, maxBytes: number, robots = false): Promise<Outcome | null> {
    const host = siteOf(url.hostname);
    const run = (this.queues.get(host) ?? Promise.resolve()).then(() => this.request(url, maxBytes, robots));
    this.queues.set(host, run.catch(() => {}));
    return run;
  }

  /** One request to one site; the next address of the name is tried when one can't be reached. */
  private async request(url: URL, maxBytes: number, robots: boolean): Promise<Outcome | null> {
    const { transport, signal, timeoutMs } = this.options;
    const last = this.lastAt.get(siteOf(url.hostname));
    const wait = last === undefined ? 0 : last + (this.options.pauseMs ?? SITE_PAUSE_MS) - Date.now();
    if (wait > 0) await sleep(wait, signal);
    const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(timeoutMs ?? TIMEOUT_MS)]);
    let response: WebResponse | null = null;
    try {
      const addresses = await abortable(transport.resolve(url.hostname), deadline());
      // One bad address is enough: the name is not to be trusted.
      if (!addresses.length || !addresses.every((a) => isPublicAddress(a, this.options.interfaces))) return null;
      let attempt = deadline();
      for (const address of addresses.slice(0, MAX_ADDRESSES)) {
        if (signal.aborted) return null;
        if (this.requests >= MAX_REQUESTS) {
          this.limited = true;
          return null;
        }
        this.requests++;
        attempt = deadline();
        try {
          response = await abortable(transport.get(url, address, { ...HEADERS }, attempt), attempt);
          break;
        } catch {
          /* the next one */
        }
      }
      if (!response) return null;
      const header = (name: string) => [response!.headers[name]].flat()[0] ?? "";
      const status = response.status;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const next = header("location");
        return { status, type: null, body: "", redirect: next ? checkedUrl(absolute(next, url)) : null };
      }
      if (status !== 200) return { status, type: null, body: "" };
      const mime = header("content-type").split(";")[0]!.trim().toLowerCase();
      // robots.txt is read whatever the server calls it.
      const type = robots || mime === "text/plain" ? "text" : mime === "text/html" ? "html" : null;
      if (!type) return { status, type: null, body: "" };
      const encoding = header("content-encoding").trim().toLowerCase();
      const bytes = await abortable(read(response, encoding, maxBytes, robots, attempt), attempt);
      return bytes ? { status, type, body: decode(bytes, header("content-type")) } : null;
    } catch {
      // Unreachable, timed out, broken: nothing from page addresses or content is logged.
      return null;
    } finally {
      this.lastAt.set(siteOf(url.hostname), Date.now());
      response?.body.destroy?.();
    }
  }
}

type Outcome = { status: number; type: "html" | "text" | null; body: string; redirect?: URL | null };

function absolute(location: string, base: URL): string {
  try {
    return new URL(location, base).href;
  } catch {
    return "";
  }
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error("aborted"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

const sleep = (ms: number, signal: AbortSignal) => abortable(new Promise<void>((r) => setTimeout(r, ms)), signal).catch(() => {});

/**
 * The body, unpacked. Larger than allowed (packed or unpacked) or packed in an unknown way: null, or with
 * `firstPart` what came up to the limit.
 */
async function read(response: WebResponse, encoding: string, maxBytes: number, firstPart: boolean, signal: AbortSignal): Promise<Buffer | null> {
  const unpack =
    encoding === "" || encoding === "identity"
      ? null
      : encoding === "gzip" || encoding === "x-gzip"
        ? createGunzip(PIECES)
        : encoding === "deflate"
          ? createInflate(PIECES)
          : encoding === "br"
            ? createBrotliDecompress(PIECES)
            : undefined;
  if (unpack === undefined) return null;
  let packed = 0;
  let cut = false;
  const source = Readable.from(
    (async function* () {
      for await (const chunk of response.body) {
        if (signal.aborted) throw new Error("aborted");
        packed += chunk.length;
        if (packed > maxBytes) {
          cut = true;
          if (!unpack) yield chunk;
          return;
        }
        yield chunk;
      }
    })(),
  );
  const stream = unpack ? pipeline(source, unpack, () => {}) : source;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      size += chunk.length;
      chunks.push(chunk);
      if (size > maxBytes) {
        cut = true;
        break;
      }
    }
  } catch (err) {
    // Packed data that was cut off ends in an error.
    if (!cut) throw err;
  } finally {
    stream.destroy();
  }
  if (cut && !firstPart) return null;
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

/** The charset as a browser finds it: the byte order mark, then the header, then a meta tag near the start. */
function decode(bytes: Buffer, contentType: string): string {
  const named = (s: string) => /charset\s{0,5}=\s{0,5}["']?\s{0,5}([a-z0-9_-]{1,40})/i.exec(s)?.[1];
  const bom =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? "utf-8"
      : bytes[0] === 0xff && bytes[1] === 0xfe
        ? "utf-16le"
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? "utf-16be"
          : undefined;
  let meta: string | undefined;
  if (!bom && !named(contentType.slice(0, 200))) {
    const head = bytes.subarray(0, 1024).toString("latin1");
    meta = [...head.matchAll(/<meta\s[^<>]{0,300}>/gi)].map((m) => named(m[0])).find(Boolean);
    // A page that could be read this far isn't in a two-byte charset.
    if (meta && /^utf-16/i.test(meta)) meta = "utf-8";
  }
  try {
    return new TextDecoder(bom ?? named(contentType.slice(0, 200)) ?? meta ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}
