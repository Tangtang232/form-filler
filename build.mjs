// Build script: bundles the extension into ./dist (load it in Edge as an unpacked extension).
//   node build.mjs          one-off build
//   node build.mjs --watch  rebuild on change
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const watch = process.argv.includes('--watch');
const out = 'dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/icons`, { recursive: true });

// static files
cpSync('static', out, { recursive: true });
cpSync('src/ui/style.css', `${out}/style.css`);
cpSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', `${out}/pdf.worker.min.mjs`);
for (const size of [16, 32, 48, 128]) writeFileSync(`${out}/icons/${size}.png`, makeIcon(size));

const common = {
  bundle: true,
  target: 'chrome120',
  platform: 'browser',
  legalComments: 'none',
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
};

const configs = [
  { ...common, entryPoints: { content: 'src/content/index.ts' }, format: 'iife', outdir: out },
  {
    ...common,
    entryPoints: { background: 'src/background/index.ts', popup: 'src/ui/popup.tsx', options: 'src/ui/options.tsx' },
    format: 'esm',
    outdir: out,
    jsx: 'automatic',
  },
];

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
  console.log('watching…');
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
}

// ---- tiny PNG icon generator (green rounded square with "form lines") ----
function makeIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const r = size * 0.22;
  const inRounded = (x, y) => {
    const cx = Math.min(Math.max(x, r), size - r);
    const cy = Math.min(Math.max(y, r), size - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const lines = [0.3, 0.5, 0.7].map((f) => [Math.round(size * f - size * 0.05), Math.round(size * f + size * 0.05)]);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (!inRounded(x + 0.5, y + 0.5)) continue;
      const g = 1 - y / size;
      let [R, G, B] = [22 + 20 * g, 140 + 40 * g, 60 + 20 * g];
      const left = size * 0.22, right = size * (0.78 - 0.0);
      for (const [y0, y1] of lines) {
        if (y >= y0 && y <= Math.max(y1, y0 + 1) && x >= left && x <= right) [R, G, B] = [255, 255, 255];
      }
      px.set([R, G, B, 255], i);
    }
  }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
