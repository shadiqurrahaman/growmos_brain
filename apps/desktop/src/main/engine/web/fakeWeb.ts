import { existsSync, readFileSync } from "node:fs";
import type { WebTransport } from "./transport";

/**
 * A small web in memory for test runs (GROWMOS_FAKE_AI=1): invented companies on reserved names, no network.
 * Only the network is replaced: every rule of the fetcher applies to it like to the real one.
 */
export type FakeWebData = {
  /** Page address to HTML. */
  pages: Record<string, string>;
  /** Host name to its addresses. */
  dns: Record<string, string[]>;
  /** Domains that can receive email. */
  mx: string[];
};

/** A public address that is never connected to. */
const PUBLIC = "93.184.216.34";

const html = (body: string) => `<!doctype html><html><head><title>Fake</title></head><body>${body}</body></html>`;

function builtIn(): FakeWebData {
  const bright = "https://bright-smile.example.test";
  const oak = "https://oak-dental.example.test";
  const quiet = "https://quiet-dental.example.test";
  // For "Add with AI": a business website with several pages, and one that forbids reading.
  const studio = "https://acme-studio.example.test";
  const closed = "https://closed.example.test";
  return {
    pages: {
      [`${studio}/`]: html(
        '<h1>Acme Studio</h1><p>We build websites for small businesses in Bristol.</p><a href="/services">Services</a> <a href="/prices">Prices</a> <a href="/about">About us</a> <a href="/contact">Contact</a>',
      ),
      [`${studio}/services`]: html("<h1>Services</h1><p>Web design, online shops and monthly care.</p>"),
      [`${studio}/prices`]: html("<h1>Prices</h1><p>A website starts at 1,500 GBP. Monthly care is 90 GBP.</p>"),
      [`${studio}/about`]: html("<h1>About us</h1><p>Founded in 2019 by Sam Reed.</p>"),
      [`${studio}/contact`]: html("<h1>Contact</h1><p>hello@acme-studio.example.test, +44 117 496 0000</p>"),
      [`${closed}/robots.txt`]: "User-agent: *\nDisallow: /\n",
      [`${bright}/`]: html('<h1>Bright Smile Dental</h1><a href="/contact">Contact</a> <a href="/team">Our team</a>'),
      [`${bright}/contact`]: html('<p>Write to <a href="mailto:info@bright-smile.example.test">our front desk</a></p>'),
      [`${bright}/team`]: html("<p>Contact: Anna Berg, Owner</p><p>anna.berg@bright-smile.example.test</p>"),
      [`${oak}/`]: html('<h1>Oak Dental</h1><a href="/contact">Contact us</a>'),
      [`${oak}/contact`]: html("<p>Contact: Omar Reid, Practice Manager</p><p>omar [at] oak-dental.example.test</p>"),
      [`${quiet}/`]: html("<h1>Quiet Dental</h1><p>Please use the form.</p>"),
    },
    dns: Object.fromEntries([bright, oak, quiet, studio, closed].map((u) => [new URL(u).hostname, [PUBLIC]])),
    mx: ["bright-smile.example.test", "oak-dental.example.test"],
  };
}

export function fakeWeb(file?: string): WebTransport {
  const data = (): FakeWebData => {
    const base = builtIn();
    if (!file || !existsSync(file)) return base;
    const extra = JSON.parse(readFileSync(file, "utf8")) as Partial<FakeWebData>;
    return { pages: { ...base.pages, ...extra.pages }, dns: { ...base.dns, ...extra.dns }, mx: [...base.mx, ...(extra.mx ?? [])] };
  };
  return {
    async resolve(host) {
      const found = data().dns[host];
      if (!found) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      return found;
    },
    async get(url) {
      const page = data().pages[url.href];
      const body = Buffer.from(page ?? "");
      return {
        status: page === undefined ? 404 : 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: (async function* () {
          yield body;
        })(),
      };
    },
    async mailDomain(domain) {
      return data().mx.includes(domain);
    },
  };
}
