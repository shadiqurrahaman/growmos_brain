import { generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { checkedUrl, isPublicAddress } from "./address";
import { Fetcher, MAX_BYTES, MAX_PAGES, MAX_REQUESTS } from "./fetcher";
import { contactLinks, emailOnPage, phraseOnPage, readPage } from "./pageText";
import { allowedBy, parseRobots } from "./robots";
import { mailDomainOf, realTransport, type MxResolver, type WebResponse, type WebTransport } from "./transport";

const PUBLIC = "93.184.216.34";
const none = () => [];

type Reply = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array; hang?: boolean };

/** A web in memory that records what was asked for, and of which address. */
function fakeNet(pages: Record<string, Reply>, dns: Record<string, string[] | (() => string[])> = {}) {
  const asked: { url: string; address: string; headers: Record<string, string> }[] = [];
  let open = 0;
  let mostOpen = 0;
  const transport: WebTransport = {
    async resolve(host) {
      const found = dns[host] ?? [PUBLIC];
      return typeof found === "function" ? found() : found;
    },
    async get(url, address, headers) {
      asked.push({ url: url.href, address, headers });
      const reply = pages[url.href] ?? { status: 404 };
      if (reply.hang) return new Promise<WebResponse>(() => {});
      mostOpen = Math.max(mostOpen, ++open);
      // Not a timer: those take about 15 ms each on Windows.
      await new Promise((r) => setImmediate(r));
      open--;
      const body = Buffer.from(reply.body ?? "");
      return {
        status: reply.status ?? 200,
        headers: { "content-type": "text/html", ...reply.headers },
        body: (async function* () {
          yield body;
        })(),
      };
    },
    async mailDomain() {
      return true;
    },
  };
  return { transport, asked, pagesAsked: () => asked.filter((a) => !a.url.endsWith("/robots.txt")), mostOpen: () => mostOpen };
}

const fetcher = (transport: WebTransport, extra: Partial<ConstructorParameters<typeof Fetcher>[0]> = {}) =>
  new Fetcher({ transport, signal: new AbortController().signal, pauseMs: 0, interfaces: none, ...extra });

describe("addresses the fetcher may connect to", () => {
  it.each([
    "127.0.0.1", "127.9.9.9", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
    "100.100.100.200", "224.0.0.1", "255.255.255.255", "198.18.0.1", "168.63.129.16", "192.0.0.192",
    "::", "::1", "fe80::1", "fc00::1", "fd00:ec2::254", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:8.8.8.8",
    "::127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "2002:c0a8:101::1", "2001::1", "2001:db8::1", "fe80::1%eth0", "2a00:1450::1%3",
    "not-an-address", "",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address, none)).toBe(false);
  });

  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "2a00:1450:4001::200e", "2606:4700::1111"])("allows %s", (address) => {
    expect(isPublicAddress(address, none)).toBe(true);
  });

  it("refuses this PC's own address and its networks, also public ones", () => {
    const home = () => [
      { address: "2a02:8108:1:2:aaaa::5", cidr: "2a02:8108:1:2:aaaa::5/128" },
      { address: "81.2.69.10", cidr: "81.2.69.10/24" },
    ];
    expect(isPublicAddress("2a02:8108:1:2::1", home)).toBe(false);
    expect(isPublicAddress("81.2.69.200", home)).toBe(false);
    expect(isPublicAddress("2a02:8108:9::1", home)).toBe(true);
  });

  it("allows public addresses on a PC with the usual interfaces, and on this one", () => {
    const usual = () => [
      { address: "127.0.0.1", cidr: "127.0.0.1/8" },
      { address: "::1", cidr: "::1/128" },
      { address: "fe80::1c2a:1", cidr: "fe80::1c2a:1/64" },
      { address: "192.168.1.20", cidr: "192.168.1.20/24" },
    ];
    for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700::1111"]) {
      expect(isPublicAddress(address, usual)).toBe(true);
      expect(isPublicAddress(address)).toBe(true);
    }
  });

  it.each([
    "http://127.0.0.1/", "http://2130706433/", "http://0x7f.0.0.1/", "http://017700000001/", "http://127.1/", "http://[::1]/",
    "http://[::ffff:127.0.0.1]/", "http://93.184.216.34/", "http://localhost/", "http://localhost./", "http://printer/", "http://router.local/",
    "http://nas.lan/", "http://box.home.arpa/", "http://x.internal./", "https://example.test:8443/", "http://example.test:443/",
    "https://user:pw@example.test/", "file:///c:/windows/win.ini", "ftp://example.test/", "data:text/html,x", "javascript:alert(1)", "nonsense",
  ])("never asks for %s", (address) => {
    expect(checkedUrl(address)).toBeNull();
  });
});

describe("the fetcher", () => {
  it("connects to the address it checked, with no cookies and nothing about the owner", async () => {
    let looked = 0;
    const net = fakeNet({ "https://a.example.test/": { body: "hi" } }, { "a.example.test": () => (looked++, [PUBLIC]) });
    expect((await fetcher(net.transport).page("https://a.example.test/"))?.body).toBe("hi");
    expect(net.asked.every((a) => a.address === PUBLIC)).toBe(true);
    expect(looked).toBe(net.asked.length);
    expect(Object.keys(net.asked[0]!.headers).sort()).toEqual(["accept", "accept-encoding", "user-agent"]);
    expect(net.asked[0]!.headers["user-agent"]).toBe("GrowMosBot/1.0");
  });

  it.each([[["127.0.0.1"]], [["192.168.1.1"]], [[PUBLIC, "10.0.0.1"]], [["::ffff:10.0.0.1"]], [[]]])(
    "asks nothing of a name that resolves to %j",
    async (addresses) => {
      const net = fakeNet({ "https://a.example.test/": { body: "x" } }, { "a.example.test": addresses });
      expect(await fetcher(net.transport).page("https://a.example.test/")).toBeNull();
      expect(net.asked).toEqual([]);
    },
  );

  it("checks a name again each time it is looked up", async () => {
    let n = 0;
    const net = fakeNet({ "https://a.example.test/": { body: "x" } }, { "a.example.test": () => (n++ === 0 ? [PUBLIC] : ["127.0.0.1"]) });
    expect(await fetcher(net.transport).page("https://a.example.test/")).toBeNull();
    expect(net.asked.map((a) => a.address)).toEqual([PUBLIC]);
  });

  it.each([
    "http://127.0.0.1/admin", "http://[::1]/", "http://2130706433/", "https://inside.example.test/", "http://router.local/",
    "https://a.example.test:8080/", "file:///etc/passwd",
  ])("does not follow a redirect to %s", async (target) => {
    const net = fakeNet(
      { "https://a.example.test/": { status: 302, headers: { location: target } }, [target]: { body: "secret" } },
      { "inside.example.test": ["192.168.0.10"] },
    );
    expect(await fetcher(net.transport).page("https://a.example.test/")).toBeNull();
    expect(net.pagesAsked().map((a) => a.url)).toEqual(["https://a.example.test/"]);
  });

  it("follows five redirects and no sixth, and stays on the site when told to", async () => {
    const chain = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`https://a.example.test/${i}`, { status: 301, headers: { location: `/${i + 1}` } }]));
    const five = fakeNet({ ...chain(5), "https://a.example.test/5": { body: "end" } });
    expect((await fetcher(five.transport).page("https://a.example.test/0"))?.url).toBe("https://a.example.test/5");
    const six = fakeNet({ ...chain(6), "https://a.example.test/6": { body: "end" } });
    expect(await fetcher(six.transport).page("https://a.example.test/0")).toBeNull();

    const away = fakeNet({ "https://a.example.test/c": { status: 302, headers: { location: "https://b.example.test/" } }, "https://b.example.test/": { body: "b" } });
    expect(await fetcher(away.transport).page("https://a.example.test/c", "a.example.test")).toBeNull();
    expect(away.asked.some((a) => a.url.startsWith("https://b."))).toBe(false);
  });

  it("limits the size after unpacking", async () => {
    const big = Buffer.alloc(MAX_BYTES + 1, "a");
    const net = fakeNet({
      "https://a.example.test/gzip": { body: gzipSync(big), headers: { "content-encoding": "gzip" } },
      "https://a.example.test/br": { body: brotliCompressSync(big), headers: { "content-encoding": "br" } },
      "https://a.example.test/plain": { body: big },
      "https://a.example.test/fits": { body: gzipSync(Buffer.alloc(MAX_BYTES, "a")), headers: { "content-encoding": "gzip" } },
      "https://a.example.test/odd": { body: "x", headers: { "content-encoding": "compress" } },
    });
    const f = fetcher(net.transport);
    for (const path of ["gzip", "br", "plain", "odd"]) expect(await f.page(`https://a.example.test/${path}`)).toBeNull();
    expect((await f.page("https://a.example.test/fits"))?.body.length).toBe(MAX_BYTES);
  });

  it("reads only web pages and plain text", async () => {
    const net = fakeNet({
      "https://a.example.test/pdf": { body: "x", headers: { "content-type": "application/pdf" } },
      "https://a.example.test/txt": { body: "x", headers: { "content-type": "text/plain; charset=utf-8" } },
    });
    const f = fetcher(net.transport);
    expect(await f.page("https://a.example.test/pdf")).toBeNull();
    expect((await f.page("https://a.example.test/txt"))?.type).toBe("text");
  });

  it("gives up on a site that doesn't answer", async () => {
    const net = fakeNet({ "https://a.example.test/robots.txt": { status: 404 }, "https://a.example.test/": { hang: true } });
    expect(await fetcher(net.transport, { timeoutMs: 20 }).page("https://a.example.test/")).toBeNull();
  });

  it("does what robots.txt says", async () => {
    const net = fakeNet({
      "https://a.example.test/robots.txt": { body: "User-agent: *\nDisallow: /private\n" },
      "https://a.example.test/private/x": { body: "no" },
      "https://a.example.test/open": { body: "yes" },
      "https://down.example.test/robots.txt": { status: 503 },
      "https://down.example.test/": { body: "no" },
      "https://r.example.test/": { status: 302, headers: { location: "https://a.example.test/private/x" } },
    });
    const f = fetcher(net.transport);
    expect(await f.page("https://a.example.test/private/x")).toBeNull();
    expect(await f.page("https://down.example.test/")).toBeNull();
    expect(await f.page("https://r.example.test/")).toBeNull();
    expect((await f.page("https://a.example.test/open"))?.body).toBe("yes");
    expect(net.pagesAsked().map((a) => a.url)).toEqual(["https://r.example.test/", "https://a.example.test/open"]);
  });

  it("reads robots.txt whatever it is called, and the first part of a very long one", async () => {
    const net = fakeNet({
      "https://a.example.test/robots.txt": { body: "User-agent: *\nDisallow: /p\n", headers: { "content-type": "application/octet-stream" } },
      "https://b.example.test/robots.txt": { body: "User-agent: *\nDisallow: /p\n" + "#".repeat(600 * 1024) },
      "https://c.example.test/robots.txt": {
        body: gzipSync("User-agent: *\nDisallow: /p\n" + "#".repeat(600 * 1024)),
        headers: { "content-encoding": "gzip" },
      },
      "https://a.example.test/p": { body: "no" },
      "https://b.example.test/p": { body: "no" },
      "https://c.example.test/p": { body: "no" },
      "https://b.example.test/open": { body: "yes" },
      "https://c.example.test/open": { body: "yes" },
    });
    const f = fetcher(net.transport);
    for (const site of ["a", "b", "c"]) expect(await f.page(`https://${site}.example.test/p`)).toBeNull();
    for (const site of ["b", "c"]) expect((await f.page(`https://${site}.example.test/open`))?.body).toBe("yes");
  });

  it("limits what is sent packed, also when it unpacks to nothing", async () => {
    const empty = gzipSync("");
    const net = fakeNet({
      "https://a.example.test/": {
        body: Buffer.concat(Array.from({ length: Math.ceil(MAX_BYTES / empty.length) + 10 }, () => empty)),
        headers: { "content-encoding": "gzip" },
      },
    });
    expect(await fetcher(net.transport).page("https://a.example.test/")).toBeNull();
  });

  it("asks a moved website where it is once, and says when it ran out", async () => {
    const moved = (path: string) => ({ status: 301, headers: { location: `https://www.a.example.test${path}` } });
    const net = fakeNet({
      "https://a.example.test/robots.txt": moved("/robots.txt"),
      "https://a.example.test/1": moved("/1"),
      "https://www.a.example.test/1": { body: "1" },
      "https://www.a.example.test/2": { body: "2" },
    });
    const f = fetcher(net.transport);
    expect((await f.page("https://a.example.test/1"))?.body).toBe("1");
    const before = net.asked.length;
    expect((await f.page("https://a.example.test/2"))?.url).toBe("https://www.a.example.test/2");
    expect(net.asked.length).toBe(before + 1);
    expect(f.limited).toBe(false);
    for (let i = 0; i < 80; i++) await f.page(`https://a.example.test/x${i}`);
    expect(f.limited).toBe(true);
  });

  it("tries the next address of a name when one can't be reached", async () => {
    const net = fakeNet({ "https://a.example.test/": { body: "x" } }, { "a.example.test": ["2606:4700::1111", PUBLIC] });
    const get = net.transport.get;
    net.transport.get = async (url, address, headers, signal) => {
      if (address.includes(":")) {
        if (url.pathname === "/robots.txt") throw new Error("unreachable");
        return new Promise(() => {});
      }
      return get(url, address, headers, signal);
    };
    expect((await fetcher(net.transport, { timeoutMs: 30 }).page("https://a.example.test/"))?.body).toBe("x");
    expect(net.asked.map((a) => a.address)).toEqual([PUBLIC, PUBLIC]);
  });

  it("reads the page's own charset", async () => {
    const latin = (s: string) => Buffer.from(s, "latin1");
    const net = fakeNet({
      "https://a.example.test/meta": { body: latin('<meta charset="windows-1252">Jos\u00e9') },
      "https://a.example.test/equiv": { body: latin('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">Jos\u00e9') },
      "https://a.example.test/header": { body: latin('<meta charset="utf-8">Jos\u00e9'), headers: { "content-type": "text/html; charset=windows-1252" } },
      "https://a.example.test/bom": { body: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<meta charset="windows-1252">Jos\u00e9')]) },
      "https://a.example.test/bom-wins": { body: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<meta charset="windows-1252">Jos\u00e9')]), headers: { "content-type": "text/html; charset=windows-1252" } },
    });
    const f = fetcher(net.transport);
    for (const path of ["meta", "equiv", "header", "bom", "bom-wins"]) expect((await f.page(`https://a.example.test/${path}`))?.body).toMatch(/Jos\u00e9$/);
  });

  it("never asks social networks", async () => {
    const net = fakeNet({ "https://www.linkedin.com/company/x": { body: "x" } });
    expect(await fetcher(net.transport).page("https://www.linkedin.com/company/x")).toBeNull();
    expect(net.asked).toEqual([]);
  });

  it("asks one site one thing at a time, with a pause", async () => {
    const net = fakeNet({ "https://a.example.test/1": { body: "1" }, "https://www.a.example.test/2": { body: "2" } });
    const f = fetcher(net.transport, { pauseMs: 30 });
    const started = Date.now();
    await Promise.all([f.page("https://a.example.test/1"), f.page("https://www.a.example.test/2")]);
    expect(net.mostOpen()).toBe(1);
    // Two pages and two robots.txt: three pauses.
    expect(Date.now() - started).toBeGreaterThanOrEqual(85);
  });

  it("stops at the page and request limits", async () => {
    const pages = fakeNet(Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`https://a.example.test/${i}`, { body: "x" }])));
    const f = fetcher(pages.transport);
    for (let i = 0; i < 80; i++) await f.page(`https://a.example.test/${i}`);
    expect(pages.pagesAsked().length).toBe(MAX_PAGES);

    // Redirects count as connections too.
    const hops = (i: number) =>
      [0, 1, 2, 3, 4].map((n) => [`https://a.example.test/${i}/${n}`, { status: 302, headers: { location: `/${i}/${n + 1}` } }]);
    const many = fakeNet(Object.fromEntries(Array.from({ length: 40 }, (_, i) => hops(i)).flat()));
    const g = fetcher(many.transport);
    for (let i = 0; i < 40; i++) await g.page(`https://a.example.test/${i}/0`);
    expect(many.asked.length).toBe(MAX_REQUESTS);
  });

  it("asks nothing after it is stopped", async () => {
    const net = fakeNet({ "https://a.example.test/": { body: "x" } });
    const controller = new AbortController();
    controller.abort();
    expect(await fetcher(net.transport, { signal: controller.signal }).page("https://a.example.test/")).toBeNull();
    expect(net.asked).toEqual([]);
  });
});

/** A certificate no one vouches for, made for the test run: DER by hand, so no key is kept in a file. */
function selfSigned() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
    return Buffer.concat([Buffer.from([tag, ...size]), body]);
  };
  const algorithm = der(0x30, Buffer.from("06082a8648ce3d040302", "hex"));
  const name = der(0x30, der(0x31, der(0x30, Buffer.from("0603550403", "hex"), der(0x0c, Buffer.from("nowhere.invalid")))));
  const validity = der(0x30, der(0x17, Buffer.from("200101000000Z")), der(0x17, Buffer.from("491231000000Z")));
  const tbs = der(0x30, der(0x02, Buffer.from([1])), algorithm, name, validity, name, publicKey.export({ type: "spki", format: "der" }));
  const signature = der(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey));
  const cert = `-----BEGIN CERTIFICATE-----\n${der(0x30, tbs, algorithm, signature).toString("base64")}\n-----END CERTIFICATE-----\n`;
  return { cert, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}

describe("the real connection", () => {
  let server: Server;
  afterEach(() => server?.close());

  it("goes to the given address and never looks the name up again", async () => {
    let host = "";
    server = createServer((req, res) => {
      host = req.headers.host ?? "";
      res.end("local");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    // A name that does not exist: only the given address can answer. (The port is only for this local test.)
    const url = new URL(`http://nowhere.invalid:${(server.address() as AddressInfo).port}/`);
    const out = await realTransport.get(url, "127.0.0.1", {}, AbortSignal.timeout(5_000));
    let body = "";
    for await (const chunk of out.body) body += chunk;
    expect(body).toBe("local");
    expect(host).toBe(url.host);
  });

  it("names the site in the handshake and refuses a certificate no one vouches for", async () => {
    const names: string[] = [];
    let requests = 0;
    const tls = createTlsServer(
      {
        ...selfSigned(),
        SNICallback: (name, done) => {
          names.push(name);
          done(null);
        },
      },
      (_req, res) => {
        requests++;
        res.end("x");
      },
    );
    server = tls;
    await new Promise<void>((r) => tls.listen(0, "127.0.0.1", r));
    const url = new URL(`https://nowhere.invalid:${(tls.address() as AddressInfo).port}/`);
    await expect(realTransport.get(url, "127.0.0.1", {}, AbortSignal.timeout(5_000))).rejects.toMatchObject({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    expect(names).toEqual(["nowhere.invalid"]);
    expect(requests).toBe(0);
  });
});

describe("robots.txt", () => {
  it("uses our own group, the longest rule, and wildcards", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: GrowMosBot\nDisallow: /a\nAllow: /a/b\nDisallow: /*.pdf$\n", "GrowMosBot");
    expect(allowedBy(rules, "/")).toBe(true);
    expect(allowedBy(rules, "/a/x")).toBe(false);
    expect(allowedBy(rules, "/a/b")).toBe(true);
    expect(allowedBy(rules, "/x.pdf")).toBe(false);
    expect(allowedBy(rules, "/x.pdfs")).toBe(true);
  });
});

describe("mail domains", () => {
  const fail = (code: string) => async () => {
    throw Object.assign(new Error(code), { code });
  };
  const dns = (over: Partial<MxResolver>): MxResolver => ({ resolveMx: fail("ENODATA"), resolve4: fail("ENODATA"), resolve6: fail("ENODATA"), ...over });

  it("takes MX, else an address, and believes a null MX", async () => {
    expect(await mailDomainOf(dns({ resolveMx: async () => [{ exchange: "mx.example.test" }] }), "d")).toBe(true);
    expect(await mailDomainOf(dns({ resolveMx: async () => [{ exchange: "" }], resolve4: async () => [PUBLIC] }), "d")).toBe(false);
    expect(await mailDomainOf(dns({ resolveMx: async () => [{ exchange: "." }], resolve4: async () => [PUBLIC] }), "d")).toBe(false);
    expect(await mailDomainOf(dns({ resolve4: async () => [PUBLIC] }), "d")).toBe(true);
    expect(await mailDomainOf(dns({}), "d")).toBe(false);
    expect(await mailDomainOf(dns({ resolveMx: fail("ETIMEOUT"), resolve4: async () => [PUBLIC] }), "d")).toBeNull();
  });
});

describe("what stands on a page", () => {
  const page = (body: string) => readPage("https://a.example.test/", "html", body);

  it("finds an address as written, as a mailto link or with [at]", () => {
    expect(emailOnPage(page("<p>anna@a.example.test.</p>"), "anna@a.example.test")).toBe(true);
    expect(emailOnPage(page('<a href="mailto:anna@a.example.test?subject=x">write</a>'), "anna@a.example.test")).toBe(true);
    expect(emailOnPage(page("<p>anna [at] a.example (dot) test</p>"), "anna@a.example.test")).toBe(true);
    expect(emailOnPage(page("<p>joanna@a.example.test</p>"), "anna@a.example.test")).toBe(false);
    expect(emailOnPage(page("<p>anna@a.example.test.evil.test</p>"), "anna@a.example.test")).toBe(false);
    expect(emailOnPage(page("<p>Anna, a.example.test</p>"), "anna@a.example.test")).toBe(false);
    expect(emailOnPage(page("<script>var e='anna@a.example.test'</script>"), "anna@a.example.test")).toBe(false);
  });

  it("keeps table cells and other elements apart", () => {
    for (const body of [
      "<table><tr><td>Email</td><td>anna@a.example.test</td></tr></table>",
      "<dl><dt>Email</dt><dd>anna@a.example.test</dd></dl>",
      "<span>Email</span><span>anna@a.example.test</span>",
      'Email<a href="/x">anna@a.example.test</a>',
      "<em>anna@a.example.test</em><button>Send</button>",
    ]) {
      expect(emailOnPage(page(body), "anna@a.example.test"), body).toBe(true);
      expect(emailOnPage(page(body), "emailanna@a.example.test"), body).toBe(false);
      expect(emailOnPage(page(body), "anna@a.example.testsend"), body).toBe(false);
    }
    expect(emailOnPage(page("<p>anna@a<wbr>.example.test</p>"), "anna@a.example.test")).toBe(true);
    expect(emailOnPage(page("<p>Email: <strong>anna@a.example.test</strong></p>"), "anna@a.example.test")).toBe(true);
    // A formatting tag may or may not join two words: neither reading may make an address up.
    for (const wrong of ["emailanna@a.example.test", "anna@a.example.test"]) {
      expect(emailOnPage(page("<strong>Email</strong>anna@a.example.test"), wrong)).toBe(false);
    }
    for (const wrong of ["joanna@a.example.test", "anna@a.example.test"]) {
      expect(emailOnPage(page("<p>jo<b>anna@a.example.test</b></p>"), wrong)).toBe(false);
    }
    expect(emailOnPage(page("<p>anna <span>[at]</span> a.example.test</p>"), "anna@a.example.test")).toBe(true);
  });

  it.each([
    "<!-- trap@a.example.test -->",
    "<script>var x = '<a href=\"mailto:trap@a.example.test\">';</script>",
    "<style>/* trap@a.example.test */</style>",
    '<template><p>trap@a.example.test</p><a href="mailto:trap@a.example.test">x</a></template>',
    "<noscript>trap@a.example.test</noscript>",
    '<div hidden><div>x</div>trap@a.example.test</div>',
    '<span aria-hidden="true">trap@a.example.test</span>',
    '<div style="color:red; display : none">trap@a.example.test</div>',
    '<p style="visibility:hidden">trap@a.example.test</p>',
    '<div hidden><a href="mailto:trap@a.example.test">write</a></div>',
    '<a hidden href="mailto:trap@a.example.test">write</a>',
    '<!-- <a href="mailto:trap@a.example.test">x</a> -->',
    '<div title="a>b" hidden>trap@a.example.test</div>',
  ])("does not count %s", (trap) => {
    const p = page(`<p>Hello</p>${trap}<p>anna@a.example.test</p>`);
    expect(emailOnPage(p, "trap@a.example.test")).toBe(false);
    expect(emailOnPage(p, "anna@a.example.test")).toBe(true);
  });

  it("still follows the links of a hidden menu, but none from code or comments", () => {
    const p = page('<nav style="display:none"><a href="/contact">Contact</a></nav><!--<a href="/team">Team</a>--><template><a href="/about">About</a></template>');
    expect(contactLinks(p, "a.example.test")).toEqual(["https://a.example.test/contact"]);
  });

  it.each(["x.", "x!", "x#", "x$", "x+", "x'", "x=", "x/", "x\u200b", "x\u00ad", "x\u2060"])("does not cut an address after %j", (before) => {
    expect(emailOnPage(page(`<p>${before}anna@a.example.test</p>`), "anna@a.example.test")).toBe(false);
    expect(emailOnPage(page(`<p>anna@a.example.test${before.slice(1)}x</p>`), "anna@a.example.test")).toBe(false);
  });

  it("finds an address with invisible characters in it, and at the end of a sentence", () => {
    expect(emailOnPage(page("<p>an\u00adna@a.example.test!</p>"), "anna@a.example.test")).toBe(true);
    expect(emailOnPage(page("<p>Is it anna@a.example.test?</p>"), "anna@a.example.test")).toBe(true);
  });

  it("finds a name only as whole words", () => {
    expect(phraseOnPage(page("<p>Anna  Berg, Owner</p>"), "Anna Berg")).toBe(true);
    expect(phraseOnPage(page("<p>Joanna Berger</p>"), "Anna Berg")).toBe(false);
  });

  it("follows contact pages of the same site only", () => {
    const p = page('<a href="/about">About</a><a href="https://other.example.test/contact">Contact</a><a href="/x">Kontakt</a><a href="/shop">Shop</a>');
    expect(contactLinks(p, "a.example.test")).toEqual(["https://a.example.test/x", "https://a.example.test/about"]);
  });

  it.each(["<a ", "<a href=", "[at", "a@", "<", "<script>", "  ( at", "mailto:", "<div>", "</div>", "<p hidden>", "<a href=x>", "<b a='", "<x ", "<div = ", "x.", "\u200b"])("reads a megabyte of %j quickly", (piece) => {
    const body = piece.repeat(Math.ceil(1_000_000 / piece.length));
    const started = Date.now();
    const p = page(body);
    emailOnPage(p, "anna@a.example.test");
    phraseOnPage(p, "Anna Berg");
    contactLinks(p, "a.example.test");
    parseRobots(body, "GrowMosBot");
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
