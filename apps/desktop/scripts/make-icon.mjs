// Draws the GrowMos app icon (blue rounded square with a white "G") as a 256x256 PNG.
// Run: node scripts/make-icon.mjs  — writes resources/icon.png
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const S = 256;
const px = Buffer.alloc(S * S * 4);
const blue = [15, 108, 189];
const inRoundedSquare = (x, y) => {
  const r = 56, m = 8;
  const cx = Math.min(Math.max(x, m + r), S - m - r);
  const cy = Math.min(Math.max(y, m + r), S - m - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= m && x < S - m && y >= m && y < S - m;
};
const inG = (x, y) => {
  const cx = 128, cy = 128, dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
  const ring = d >= 52 && d <= 78;
  const angle = Math.atan2(dy, dx); // 0 = right, negative = up
  const gap = angle > -0.95 && angle < 0.05 && dx > 0; // opening on the upper right
  const bar = y >= 122 && y <= 142 && x >= 128 && x <= 206 - (y < 128 ? 0 : 0) && d <= 78;
  return (ring && !gap) || bar;
};
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  // 2x2 supersampling for smooth edges
  let sq = 0, g = 0;
  for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
    if (inRoundedSquare(x + ox, y + oy)) { sq++; if (inG(x + ox, y + oy)) g++; }
  }
  const i = (y * S + x) * 4;
  const a = sq / 4, w = sq ? g / sq : 0;
  px[i] = Math.round(blue[0] * (1 - w) + 255 * w);
  px[i + 1] = Math.round(blue[1] * (1 - w) + 255 * w);
  px[i + 2] = Math.round(blue[2] * (1 - w) + 255 * w);
  px[i + 3] = Math.round(a * 255);
}
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) { raw[y * (S * 4 + 1)] = 0; px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4); }
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
writeFileSync(new URL("../resources/icon.png", import.meta.url), png);
console.log("wrote resources/icon.png", png.length, "bytes");
