// Renders the two install icons (192 and 512 px) with no image library: a purple tile with a white "V". Run `node pwa/makeIcons.mjs`
// to rewrite pwa/icon-192.png and pwa/icon-512.png; the PNG files are committed so the server never renders anything.
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

export function png(size) {
  const bg = [0x7c, 0x3a, 0xed], fg = [255, 255, 255];
  // The V sits inside the middle 60%, so the icon also survives a circular or rounded mask.
  const s = size, top = s * 0.28, bottom = s * 0.72, left = s * 0.27, right = s * 0.73, mid = s * 0.5, half = s * 0.055;
  const dist = (px, py, x1, y1, x2, y2) => {
    const dx = x2 - x1, dy = y2 - y1;
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  };
  const rows = [];
  for (let y = 0; y < s; y++) {
    const row = Buffer.alloc(1 + s * 3);
    for (let x = 0; x < s; x++) {
      const d = Math.min(dist(x + 0.5, y + 0.5, left, top, mid, bottom), dist(x + 0.5, y + 0.5, right, top, mid, bottom));
      const a = Math.max(0, Math.min(1, half + 0.5 - d)); // one pixel of edge smoothing
      for (let c = 0; c < 3; c++) row[1 + x * 3 + c] = Math.round(bg[c] * (1 - a) + fg[c] * a);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(s, 0); ihdr.writeUInt32BE(s, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows), { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  for (const size of [192, 512]) fs.writeFileSync(path.join(dir, `icon-${size}.png`), png(size));
}
