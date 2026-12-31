'use strict';
// Validate the local GRIT map before staging a preview or pinning a release.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {brandNativeBuild} = require('../engine-logos.cjs');

const pin = process.argv[2] === '--pin';
const output = path.resolve(process.argv[3]);
assert.equal(path.basename(path.resolve(output, '../../..')), 'RustChromeFjord');

function resources(file, expected) {
  const info = fs.readFileSync(path.join(output, file + '.pak.info'), 'utf8');
  for (const [id, key] of Object.entries(expected)) {
    assert.ok(info.split(/\r?\n/).some(line=>line.startsWith('ID' + key + ',' + id + ',')),
      'Unexpected GRIT identifier ' + file + ' / ' + key);
  }
}
for (const scale of [100, 200]) {
  resources('chrome_' + scale + '_percent', {
    697:'R_NTP_FAVICON', 13270:'R_BOOKMARKS_FAVICON', 13273:'R_DOWNLOADS_FAVICON',
    13300:'R_PASSWORD_MANAGER_FAVICON', 13303:'R_PRODUCT_LOGO_32', 13305:'R_PRODUCT_LOGO_16',
    13434:'R_SETTINGS_FAVICON', 39274:'R_PRODUCT_FAVICON', 39276:'R_HISTORY_FAVICON',
    46034:'R_EXTENSIONS_FAVICON'
  });
}
resources('resources', {
  13150:'R_PRODUCT_LOGO_64', 13151:'R_PRODUCT_LOGO_128', 13152:'R_PRODUCT_LOGO_256',
  13187:'R_PRODUCT_LOGO_16_SHORTCUTS', 13188:'R_PRODUCT_LOGO_24_SHORTCUTS'
});
for (const language of ['fr','en-US']) {
  resources('locales/' + language, {
    101:'S_PRODUCT_NAME', 419:'S_TOOLTIP_HOME', 438:'S_APPMENU_TOOLTIP',
    440:'S_OMNIBOX_PLACEHOLDER_TEXT', 473:'S_ACCNAME_LOCATION',
    964:'S_ABOUT_VERSION_COMPANY_NAME', 965:'S_ABOUT_VERSION_COPYRIGHT',
    2152:'S_SETTINGS_GLIC_INLINE_CUE_MENU_PREVIEW_TEXT',
    9213:'S_WEBUI_OMNIBOX_PLACEHOLDER_TEXT', 33399:'S_VERSION_UI_LICENSE'
  });
}
if (pin) {
  const {createHash} = require('node:crypto');
  const readArgs = f=>fs.readFileSync(path.join(f,'args.gn'),'utf8').replace(/\r/g,'').trim();
  assert.equal(readArgs(output),readArgs(__dirname),'Unexpected native build arguments');
  const packs = {};
  for (const file of ['chrome_100_percent.pak','chrome_200_percent.pak','resources.pak']) {
    packs[file] = createHash('sha256').update(fs.readFileSync(path.join(output,file))).digest('hex');
  }
  const hash = createHash('sha256');
  const archive = fs.createReadStream(process.argv[4]);
  archive.on('data',data=>hash.update(data));
  archive.on('end',()=>console.log(JSON.stringify({
    version:'159.0.8154.113', revision:'d5259508ce2741a8a95a777bc5322901f84ffbf2',
    sha256:hash.digest('hex'), packs
  },null,2)));
  return;
}
const bundle = path.resolve(process.argv[2]);
assert.equal(path.dirname(bundle), path.resolve(__dirname, '../../.cache'));
assert.match(path.basename(bundle), /^bundle-[a-f0-9]{32}$/);
const worker = path.join(bundle, 'extension/worker.js');
const source = fs.readFileSync(worker, 'utf8');
assert.equal(source.split('fr.sillage.browser').length, 2);
const isolated = source.replace('fr.sillage.browser','fr.rustchrome.fjord');
assert.ok(isolated.includes("const nativeHost='fr.rustchrome.fjord'"));
fs.writeFileSync(worker, isolated);
brandNativeBuild(bundle, output);
