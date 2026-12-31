'use strict';
// Local, uninstalled build only. A vendor archive must still pass Build.ps1.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {brandNativeBuild} = require('../engine-logos.cjs');

const [bundle, output] = process.argv.slice(2).map(p=>path.resolve(p));
assert.equal(path.dirname(bundle), path.resolve(__dirname, '../../.cache'));
assert.match(path.basename(bundle), /^bundle-[a-f0-9]{32}$/);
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
const worker = path.join(bundle, 'extension/worker.js');
const source = fs.readFileSync(worker, 'utf8');
assert.equal(source.split('fr.sillage.browser').length, 2);
const isolated = source.replace('fr.sillage.browser','fr.rustchrome.fjord');
assert.ok(isolated.includes("const nativeHost='fr.rustchrome.fjord'"));
fs.writeFileSync(worker, isolated);
brandNativeBuild(bundle, output);
