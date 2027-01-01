// DataPack v5. Preserve IDs and aliases when the length of a resource changes.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

// GRIT IDs in the pinned packs. The native favicon service uses separate
// resources from the product logo. Preserve the globe for unbranded web pages,
// crash indicators, management and other diagnostics.
function scaledLogos(size) {
  return {
    697: size,    // IDR_NTP_FAVICON
    13270: size,  // IDR_BOOKMARKS_FAVICON
    13273: size,  // IDR_DOWNLOADS_FAVICON
    13300: size,  // IDR_PASSWORD_MANAGER_FAVICON
    13303: size * 2, // IDR_PRODUCT_LOGO_32
    13305: size,  // IDR_PRODUCT_LOGO_16
    13434: size,  // IDR_SETTINGS_FAVICON
    39274: size,  // IDR_PRODUCT_FAVICON
    39276: size,  // IDR_HISTORY_FAVICON
    46034: size,  // IDR_EXTENSIONS_FAVICON
  };
}

const packs = [
  ['chrome_100_percent.pak', '6da4837e70d7c2379046f9a8eb3eb7cfdd9aef49cc3459e78e05cde4c33c4b60', scaledLogos(16)],
  ['chrome_200_percent.pak', '5b57368b48dd353dc3599774f8d5d1405b530dd3a2b6cea2c6daa61a8dcb1c52', scaledLogos(32)],
  ['resources.pak', '25c32feea6386141c16ba447b858b88455c16799ea76ef0156ba1e77a9ca7819',
    {13150:64, 13151:128, 13152:256, 13187:16, 13188:24}]
];

function parse(bytes) {
  assert.equal(bytes.readUInt32LE(0), 5);
  const count = bytes.readUInt16LE(8);
  const start = 12 + (count + 1) * 6 + bytes.readUInt16LE(10) * 4;
  assert.equal(bytes.readUInt32LE(14), start);
  assert.equal(bytes.readUInt32LE(14 + count * 6), bytes.length);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    const pos = 12 + i * 6;
    const id = bytes.readUInt16LE(pos);
    const from = bytes.readUInt32LE(pos + 2);
    const to = bytes.readUInt32LE(pos + 8);
    assert.ok(from <= to && !entries.has(id));
    entries.set(id, bytes.subarray(from, to));
  }
  return {header: Buffer.from(bytes.subarray(0, start)), entries};
}

function writePack(target, {header, entries}, verifyOnly) {
  if (!verifyOnly) {
    let offset = header.length;
    let pos = 14;
    for (const resource of entries.values()) {
      header.writeUInt32LE(offset, pos);
      offset += resource.length;
      pos += 6;
    }
    header.writeUInt32LE(offset, pos);
    fs.writeFileSync(target, Buffer.concat([header, ...entries.values()]));
  }
  const result = parse(fs.readFileSync(target));
  assert.deepEqual(result.header, header);
  for (const [id, resource] of entries) {
    assert.ok(result.entries.get(id).equals(resource), target + ' / ' + id);
  }
}

// These IDs are specific to the pinned engine. The third-party licence text
// is distributed unchanged in extension/licenses. Keep the two About links
// and their accessibility parameters, and never credit the engine to our app.
function label(locale, id, text) {
  const fr = locale === 'fr';
  const en = locale === 'en';
  if (id === 964) return 'RustChrome';
  if (fr || en) {
    if (id === 419) return fr ? 'Accueil RustChrome' : 'RustChrome home';
    if (id === 438) return fr ? 'Menu RustChrome' : 'RustChrome menu';
    if (id === 473) return fr ? 'Barre d’adresse de RustChrome' : 'RustChrome address bar';
    if (id === 440 || id === 9213) {
      // Keep the search provider parameter for accessibility and WebUI.
      assert.equal(text.match(/\$1/g)?.length, 1, 'Unexpected search placeholder');
      return fr ? 'RustChrome · Rechercher sur $1 ou saisir une adresse'
                : 'RustChrome · Search $1 or enter an address';
    }
  }
  if (id === 965) {
    if (fr) return '© {0,date,y} Les contributeurs du moteur libre. Tous droits réservés.';
    if (en) return '© {0,date,y} The open source engine contributors. All rights reserved.';
    return text; // Original translated copyright.
  }
  if (id === 2152) {
    if (fr) return 'RustChrome utilise un moteur et des logiciels <span class="preview-highlight-box"><span class="preview-highlight-text">libres</span></span>.';
    if (en) return 'RustChrome uses an <span class="preview-highlight-box"><span class="preview-highlight-text">open source</span></span> engine and other free software.';
    return text.replace(/(?<!Rust)Chrome/, 'RustChrome'); // Project attribution in the preview.
  }
  if (id === 33399) {
    if (fr) return 'RustChrome utilise un <a target="_blank" href="$1" aria-description="$3">moteur libre</a> et <a target="_blank" href="$2" aria-description="$3">d’autres logiciels libres</a>.';
    if (en) return 'RustChrome uses an <a target="_blank" href="$1" aria-description="$3">open source engine</a> and <a target="_blank" href="$2" aria-description="$3">other open source software</a>.';
    return text.replace(/Chromium(?!<\/a>)/g, 'RustChrome');
  }
  return text.replaceAll('Chromium', 'RustChrome');
}

function applyLocales(dir, verifyOnly) {
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.pak'));
  for (const required of ['fr.pak', 'en-US.pak', 'en-GB.pak']) assert.ok(files.includes(required));
  const oldName = Buffer.from('Chromium');
  let locales = 0;
  for (const file of files) {
    const target = path.join(dir, file);
    const bytes = fs.readFileSync(target);
    assert.equal(bytes[4], 1, file + ': UTF-8 required');
    const pack = parse(bytes);
    const locale = file.split(/[._-]/)[0];
    let changed = false;
    for (const [id, resource] of pack.entries) {
      if (!resource.includes(oldName) && ![419, 438, 440, 473, 964, 965, 2152, 9213, 33399].includes(id)) continue;
      const current = resource.toString('utf8');
      const next = label(locale, id, current);
      if (current === next) continue;
      assert.ok(!verifyOnly, file + ' / ' + id + ': unexpected branding');
      pack.entries.set(id, Buffer.from(next));
      changed = true;
    }
    if (!file.includes('_')) {
      assert.equal(pack.entries.get(101)?.toString(), 'RustChrome', file);
      locales++;
    }
    if (changed) writePack(target, pack, false);
  }
  console.log('RustChrome labels verified in ' + files.length + ' packs (' + locales + ' locales).');
}

function applyTiles(dir, verifyOnly) {
  for (const [file, size, hash] of [
    ['Logo.png', 600, '6783262d7a61d1fde8ba2aee4499b567c2b1daabe644114a0eed5269585b2b49'],
    ['SmallLogo.png', 176, '2a0729eadf2d91a4a13b8ee3f5326663cb6b4254a3449f852fc8f0742f67b7e8']
  ]) {
    const target = path.join(dir, 'VisualElements', file);
    const tile = fs.readFileSync(path.join(__dirname, '../packaging/VisualElements', file));
    assert.equal(tile.readUInt32BE(16), size, file);
    assert.equal(tile.readUInt32BE(20), size, file);
    if (!verifyOnly) {
      const original = fs.readFileSync(target);
      assert.equal(createHash('sha256').update(original).digest('hex'), hash, file);
      fs.writeFileSync(target, tile);
    }
    assert.ok(fs.readFileSync(target).equals(tile), 'Unexpected Windows tile: ' + file);
  }
}

function apply(bundle, verifyOnly, nativeOutput, nativePin, compatToolbar = false) {
  const dir = path.join(bundle, 'engine/Chrome-bin/159.0.8154.113');
  const ico = fs.readFileSync(path.join(bundle, 'extension/RustChrome.ico'));
  const icons = new Map();
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const pos = 6 + i * 16;
    const start = ico.readUInt32LE(pos + 12);
    icons.set(ico[pos] || 256, ico.subarray(start, start + ico.readUInt32LE(pos + 8)));
  }
  for (const [file, hash, logos] of packs) {
    const target = path.join(dir, file);
    const original = fs.readFileSync(target);
    if (!verifyOnly) {
      if (nativeOutput) {
        assert.ok(original.equals(fs.readFileSync(path.join(nativeOutput, file))),
          'Archive and native build differ: ' + file);
      } else {
        const expected = nativePin ? nativePin.packs[file] : hash;
        assert.equal(createHash('sha256').update(original).digest('hex'), expected, file);
      }
    }
    const {header, entries} = parse(original);
    if (compatToolbar && file === 'resources.pak') {
      require('./identity/compat-toolbar.cjs')(entries, verifyOnly);
    }
    for (const [id, size] of Object.entries(logos)) {
      const image = entries.get(Number(id));
      assert.equal(image.readUInt32BE(16), size);
      assert.equal(image.readUInt32BE(20), size);
      entries.set(Number(id), icons.get(size));
    }
    writePack(target, {header, entries}, verifyOnly);
  }
  applyTiles(dir, verifyOnly);
  console.log('RustChrome logos verified in both Windows tiles and all three resource packs.');
  applyLocales(path.join(dir, 'Locales'), verifyOnly);
}

function assertStaging(bundle) {
  assert.equal(path.dirname(bundle), path.resolve(__dirname, '../.cache'));
  assert.match(path.basename(bundle), /^bundle-[a-f0-9]{32}$/);
}

exports.brandNativeBuild = function(bundle, nativeOutput) {
  assertStaging(bundle);
  assert.ok(path.isAbsolute(nativeOutput));
  apply(bundle, false, nativeOutput);
  apply(bundle, true);
};

if (require.main === module) {
  const bundle = path.resolve(process.argv[2]);
  const verifyOnly = process.argv[3] === '--verify';
  const pin = process.argv[3] === '--fjord' ? require('../engine-fjord.json') : null;
  if (!verifyOnly) assertStaging(bundle);
  const compat = Boolean(pin) || process.argv.includes('--compat');
  apply(bundle, verifyOnly, null, pin, compat);
  if (!verifyOnly) apply(bundle, true, null, null, compat);
}
