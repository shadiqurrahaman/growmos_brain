/** A throwaway certificate for 127.0.0.1, made at test time so no key is ever committed. */
import { generateKeyPairSync, sign } from "node:crypto";

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const hex = (value: string) => Buffer.from(value, "hex");

export function testCertificate(): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const algorithm = seq(hex("06082a8648ce3d040302"));
  const name = seq(der(0x31, seq(hex("0603550403"), der(0x0c, Buffer.from("GrowMos test")))));
  const time = (ms: number) =>
    der(0x17, Buffer.from(new Date(ms).toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
  const extension = (oid: string, value: Buffer) => seq(hex(oid), der(0x04, value));
  const tbs = seq(
    der(0xa0, hex("020102")),
    hex("020101"),
    algorithm,
    name,
    seq(time(Date.now() - 86_400_000), time(Date.now() + 86_400_000)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(
      0xa3,
      seq(
        extension("0603551d13", seq(hex("0101ff"))),
        extension("0603551d11", seq(der(0x87, Buffer.from([127, 0, 0, 1])))),
      ),
    ),
  );
  const certificate = seq(tbs, algorithm, der(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  const lines = certificate.toString("base64").match(/.{1,64}/g)!.join("\n");
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
  };
}
