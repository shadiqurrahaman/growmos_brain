import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

/** Where our own fetcher may connect: public internet addresses only, never this PC or the network it is in. */

const v4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  // The cloud platform's own address (metadata) although it looks public.
  ["168.63.129.16", 32],
] as const) {
  v4.addSubnet(net, bits, "ipv4");
}

// IPv6 the other way round: only global unicast, less the parts of it that tunnel to IPv4 or are not for websites.
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const not6 = new BlockList();
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  not6.addSubnet(net, bits, "ipv6");
}

export type Interfaces = () => { address: string; cidr: string | null }[];

const ownInterfaces: Interfaces = () => Object.values(networkInterfaces()).flatMap((list) => list ?? []);

/**
 * This PC's own addresses and the networks it is in. A home network often has public IPv6 addresses, so "private
 * range" alone does not keep the fetcher away from the router or a printer.
 */
function ownNetworks(interfaces: Interfaces, wanted: 4 | 6): BlockList {
  // One list per kind: in a shared one an IPv6 network such as ::1's /64 also matches every IPv4 address.
  const own = new BlockList();
  for (const i of interfaces()) {
    const address = i.address.split("%")[0]!;
    const family = isIP(address);
    if (family !== wanted) continue;
    const type = family === 4 ? "ipv4" : "ipv6";
    own.addAddress(address, type);
    const bits = Number(i.cidr?.split("/")[1]);
    // IPv6: the whole /64 of the network, also when the interface only says its own address.
    const prefix = family === 6 ? Math.min(Number.isInteger(bits) && bits > 0 ? bits : 64, 64) : bits;
    if (Number.isInteger(prefix) && prefix >= 8) own.addSubnet(address, prefix, type);
  }
  return own;
}

export function isPublicAddress(address: string, interfaces: Interfaces = ownInterfaces): boolean {
  const family = isIP(address);
  // A zone ("%eth0") only exists for local addresses.
  if (!family || address.includes("%")) return false;
  const type = family === 4 ? "ipv4" : "ipv6";
  if (family === 4 ? v4.check(address, "ipv4") : !global6.check(address, "ipv6") || not6.check(address, "ipv6")) return false;
  return !ownNetworks(interfaces, family === 4 ? 4 : 6).check(address, type);
}

const LOCAL_NAMES = [".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa", ".intranet", ".corp"];

/**
 * The URL if the fetcher may ask for it at all: http or https on the usual port, a public-looking host name (no
 * address written as a number in any form, which the URL parser has already unified), no user name or password.
 */
export function checkedUrl(input: string): URL | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // The parser drops the default port; any other one is refused, also 443 for http.
  if (url.port !== "" || url.username || url.password) return null;
  const host = url.hostname.replace(/\.+$/, "");
  if (!host.includes(".") || host.startsWith("[") || isIP(host)) return null;
  if (LOCAL_NAMES.some((s) => host.endsWith(s))) return null;
  url.hostname = host;
  url.hash = "";
  return url;
}
