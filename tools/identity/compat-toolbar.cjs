'use strict';
// Presentation only for the existing Chromium WebUI toolbar. Use the actual
// extension action for Fjord, and keep the system menu, focus ring, warnings,
// keyboard commands, URL editing, origin indicators and click handlers intact.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');
const digest = data => createHash('sha256').update(data).digest('hex');
const controls = 20322;
const codeCache = 20271;
const original = '3223f87a0aa90e9d6f9dd228f557e3325ca3da9b7eae22c4b6e7ede6110b5ebb';
const originalCache = '25d4c5c2d059c835952b07f45c251ab1c676a1de103288a15e9ae882af4f0460';
const compass = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';

function once(source, match, replacement) {
  assert.equal(source.split(match).length, 2, 'Unexpected toolbar resource: ' + match.slice(0, 60));
  return source.replace(match, () => replacement);
}

function style(source) {
  // Keep the native radius variable for calculating the icon and text insets.
  const bar = ':host{--border-radius:calc(var(--location-bar-height) / 2);';
  const rim = `@media (forced-colors:none) and (prefers-contrast:no-preference){
:host(#location-bar){
  border-radius:11px;
  --fjord-edge:color-mix(in srgb,var(--color-omnibox-text) 32%,#438bff 35%);
}
:host(#location-bar:not(.input-in-progress):not(:focus-within)){
  outline-color:var(--fjord-edge);
  box-shadow:inset 3px 0 #53baf8;
}
:host(#location-bar:dir(rtl):not(.input-in-progress):not(:focus-within)){
  box-shadow:inset -3px 0 #53baf8;
}
}`;
  source = once(source, bar, rim + bar);
  const action = ':host(webui-toolbar-extensions) webui-toolbar-extension[extension-action]{position:relative}';
  source = once(source, action, action + `
@media (forced-colors:none) and (prefers-contrast:no-preference){
  :host(webui-toolbar-extensions) webui-toolbar-extension[data-key="${compass}"]{
    border-radius:10px;
    background:linear-gradient(145deg,#76d8ff29,#438bff19);
    box-shadow:inset 0 0 0 1px #76d8ff66;
  }
}`);
  // Settings has its own symbol. Leave the stock icon in place during any
  // alert, update, animation, or help prompt.
  const icon = '<cr-icon id="icon"\n      icon="${this.glowUpActive?this.getAnimatedIcon_():"webui-toolbar:more_vert"}"\n      slot="suffix-icon">\n  </cr-icon>';
  const normal = '!this.glowUpActive&&!this.hasHelpBubble&&!this.state.labelText&&this.state.iconType===AppMenuIconType.kNone&&this.state.severity===AppMenuSeverity.kNone';
  const settings = '<svg id="fjord-settings" aria-hidden="true" slot="suffix-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></svg>';
  return once(source, icon, '${' + normal + '?html`' + settings + '`:html`' + icon + '`}');
}

module.exports = function applyToolbar(entries, verifyOnly) {
  const source = gunzipSync(entries.get(controls)).toString('utf8');
  if (verifyOnly) {
    assert.equal(digest(source), '883598a0c4af11758901f2a54d65f3c33c1d9f62e1eeb2962965dede3e315316');
    assert.equal(entries.get(codeCache).length, 0);
    return;
  }
  assert.equal(digest(entries.get(controls)), original);
  assert.equal(digest(entries.get(codeCache)), originalCache);
  entries.set(controls, gzipSync(style(source), {level:9}));
  // Only the bundled V8 cache for lazy_load.rollup.js is now stale. Chromium
  // compiles this resource itself when the optional cache is empty.
  entries.set(codeCache, Buffer.alloc(0));
};
