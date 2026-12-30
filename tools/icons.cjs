'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('../.cache/node_modules/@resvg/resvg-js');
const root = path.join(__dirname, '..');
const mark = fs.readFileSync(path.join(root, 'extension/mark.svg'), 'utf8');
const check = process.argv[2] === '--check';
assert.ok(process.argv.length === 2 || (check && process.argv.length === 3), 'Usage: node tools/icons.cjs [--check]');

function emit(file, bytes) {
  const target = path.join(root, file);
  if (check) {
    assert.ok(fs.readFileSync(target).equals(bytes), 'Regenerate ' + file);
  } else {
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, bytes);
  }
}

// The pinned engine's main resource groups both have exactly seven entries.
const sizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const parts = sizes.map((size, i) => {
  const bytes = new Resvg(mark, {fitTo: {mode: 'width', value: size}}).render().asPng();
  if ([16, 32, 48, 128].includes(size)) {
    // Keep distinct URLs from the old mark cached as /16.png, /32.png, etc.
    for (const dir of ['extension', 'transfer']) emit(dir + '/compass-' + size + '.png', bytes);
  }
  const pos = 6 + 16 * i;
  header[pos] = header[pos + 1] = size % 256;
  header.writeUInt16LE(1, pos + 4);
  header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(bytes.length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += bytes.length;
  return bytes;
});
emit('extension/RustChrome.ico', Buffer.concat([header, ...parts]));

// Keep the transparent insets of the pinned engine's two Windows tiles.
for (const [file, size, box] of [['Logo', 600, 248], ['SmallLogo', 176, 132]]) {
  const inset = (size - box) / 2;
  const inner = mark.replace(/<svg\b[^>]*>/, tag => tag
    .replace(/\s(?:width|height)="[^"]*"/g, '')
    .replace('<svg', `<svg x="${inset}" y="${inset}" width="${box}" height="${box}"`));
  const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${inner}</svg>`;
  emit('packaging/VisualElements/' + file + '.png', new Resvg(tile).render().asPng());
}
