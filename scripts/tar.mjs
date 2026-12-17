// Minimal .tar.gz writer (ustar) for the Linux release: every entry is owned by root (uid/gid 0), so extracting
// as root on the server never hands the files to whatever user has this machine's uid. Shell scripts get 0755.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

/** ustar keeps names up to 100 bytes, plus a 155-byte prefix split at a "/". */
function splitName(full) {
  if (Buffer.byteLength(full) <= 100) return ['', full];
  for (let i = full.indexOf('/'); i !== -1; i = full.indexOf('/', i + 1)) {
    const prefix = full.slice(0, i);
    const name = full.slice(i + 1);
    if (name && Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return [prefix, name];
  }
  throw new Error(`path too long for tar: ${full}`);
}

function header(full, { size = 0, mode, type, mtime }) {
  const h = Buffer.alloc(512);
  const [prefix, name] = splitName(full);
  const put = (value, offset, length) => h.write(value, offset, length, 'utf8');
  const num = (n, offset, length) => put(`${n.toString(8).padStart(length - 1, '0')}\0`, offset, length);
  put(name, 0, 100);
  num(mode, 100, 8);
  num(0, 108, 8); // uid
  num(0, 116, 8); // gid
  num(size, 124, 12);
  num(mtime, 136, 12);
  h.fill(0x20, 148, 156); // checksum field counts as spaces
  put(type, 156, 1);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put('root', 265, 32);
  put('root', 297, 32);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return h;
}

/** Packs the directory `dir` (its own name becomes the top folder) into `outFile` as .tar.gz. */
export function writeTarGz(dir, outFile) {
  const mtime = Math.floor(Date.now() / 1000);
  const blocks = [];
  const walk = (abs, rel) => {
    blocks.push(header(`${rel}/`, { mode: 0o755, type: '5', mtime }));
    for (const name of readdirSync(abs).sort()) {
      const p = path.join(abs, name);
      const r = `${rel}/${name}`;
      if (statSync(p).isDirectory()) {
        walk(p, r);
        continue;
      }
      const body = readFileSync(p);
      blocks.push(header(r, { size: body.length, mode: name.endsWith('.sh') ? 0o755 : 0o644, type: '0', mtime }));
      blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
  };
  walk(dir, path.basename(dir));
  blocks.push(Buffer.alloc(1024));
  writeFileSync(outFile, gzipSync(Buffer.concat(blocks), { level: 9 }));
}
