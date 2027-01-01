import type { Interfaces } from "./address";
import { lookup, Resolver } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

/** What the fetcher needs from the network. Tests replace only this, so every check stays in place. */
export type WebTransport = {
  /** Every address of a host name. */
  resolve(host: string): Promise<string[]>;
  /** One GET to exactly this address; the URL only gives the path and the name for the certificate and Host header. */
  get(url: URL, address: string, headers: Record<string, string>, signal: AbortSignal): Promise<WebResponse>;
  /** Whether the domain can receive email (MX, else an address; a "null MX" says no). null: couldn't be checked. */
  mailDomain(domain: string): Promise<boolean | null>;
};

export type WebResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array> & { destroy?: () => void };
};

const DNS_TIMEOUT_MS = 5_000;

export type MxResolver = {
  resolveMx(domain: string): Promise<{ exchange: string }[]>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
};

/** RFC 5321: MX first, else the address records; a single "." MX means the domain takes no mail. */
export async function mailDomainOf(dns: MxResolver, domain: string): Promise<boolean | null> {
  const none = (err: unknown) => ["ENODATA", "ENOTFOUND"].includes((err as { code?: string }).code ?? "");
  try {
    const records = await dns.resolveMx(domain);
    if (records.length) return records.some((r) => r.exchange !== "" && r.exchange !== ".");
  } catch (err) {
    if (!none(err)) return null;
  }
  for (const look of [() => dns.resolve4(domain), () => dns.resolve6(domain)]) {
    try {
      if ((await look()).length) return true;
    } catch (err) {
      if (!none(err)) return null;
    }
  }
  return false;
}

export const realTransport: WebTransport = {
  async resolve(host) {
    return (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  },

  get(url, address, headers, signal) {
    return new Promise((resolve, reject) => {
      const secure = url.protocol === "https:";
      const request = (secure ? httpsRequest : httpRequest)(
        {
          // The checked address itself, so nothing is looked up a second time.
          host: address,
          port: url.port || (secure ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: { ...headers, host: url.host },
          servername: secure ? url.hostname : undefined,
          // A new connection each time: none is shared, and no proxy or agent of the process is used.
          agent: false,
          signal,
        },
        (response: IncomingMessage) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response }),
      );
      request.on("error", reject);
      request.end();
    });
  },

  mailDomain(domain) {
    return mailDomainOf(new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 }), domain);
  },
};

/** How web pages are read: the transport, and for tests a shorter pause or other network interfaces. */
export type WebAccess = { web: WebTransport; pauseMs?: number; interfaces?: Interfaces };
