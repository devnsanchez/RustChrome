'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file));

test('Les deux extensions utilisent les mêmes PNG que le lanceur et la zone de notification', () => {
  const ico = read('extension/RustChrome.ico');
  const frames = new Map();
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const pos = 6 + 16 * i;
    const offset = ico.readUInt32LE(pos + 12);
    frames.set(ico[pos] || 256, ico.subarray(offset, offset + ico.readUInt32LE(pos + 8)));
  }
  assert.deepEqual([...frames.keys()], [16, 24, 32, 48, 64, 128, 256]);
  for (const dir of ['extension', 'transfer']) {
    const manifest = JSON.parse(read(dir + '/manifest.json'));
    assert.deepEqual(manifest.action.default_icon, manifest.icons);
    for (const size of [16, 32, 48, 128]) {
      const image = read(dir + '/' + manifest.icons[size]);
      assert.ok(image.equals(frames.get(size)), dir + ' / ' + size);
    }
    const popup = read(dir + '/' + manifest.action.default_popup).toString();
    assert.ok(popup.includes('rel="icon" href="' + manifest.icons[32] + '"'));
  }
});

test('Les vignettes Windows conservent les dimensions et la transparence du moteur', () => {
  for (const [file, size] of [['Logo', 600], ['SmallLogo', 176]]) {
    const png = read('packaging/VisualElements/' + file + '.png');
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert.equal(png[25], 6); // RGBA
  }
});
