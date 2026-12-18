// Packages the Blender add-on as an installable extension zip in build/.
// Uses Blender's own builder (which also checks the manifest) when Blender is installed; otherwise
// (on GitHub's build machines, say) zips the same files itself.
// Prints the zip's path on the last line.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { findBlender } from './blender.mjs';

const SRC = 'blender_addon/stained_glass_export';
const manifest = readFileSync(join(SRC, 'blender_manifest.toml'), 'utf8');
const field = (k) => manifest.match(new RegExp(`^${k}\\s*=\\s*"([^"]+)"`, 'm'))?.[1];
const out = join('build', `${field('id')}-${field('version')}.zip`);
mkdirSync('build', { recursive: true });

let blender = null;
try {
  blender = findBlender();
} catch {
  /* not installed */
}

if (blender && !process.env.NO_BLENDER) {
  const r = spawnSync(
    blender,
    ['--factory-startup', '--command', 'extension', 'build', '--source-dir', SRC, '--output-dir', 'build'],
    { stdio: 'inherit' },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
} else {
  writeFileSync(out, zip(files(SRC)));
  console.log("Packed without Blender (its manifest check skipped).");
}
console.log(out);

/** The add-on's files, as Blender would pack them: no __pycache__ or .pyc. */
function files(dir, prefix = '') {
  const list = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (name === '__pycache__' || name.endsWith('.pyc')) continue;
    if (statSync(path).isDirectory()) list.push(...files(path, `${prefix}${name}/`));
    else list.push({ name: prefix + name, data: readFileSync(path) });
  }
  return list;
}

/** A plain deflate zip. */
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt32LE(0x00210000, 10); // 1980-01-01, so builds are repeatable
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(0x00210000, 12);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);
    offset += head.length + nameBuf.length + packed.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}
