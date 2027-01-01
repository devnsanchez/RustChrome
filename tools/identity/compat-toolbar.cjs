'use strict';
// Stable browser toolbar on both pinned Chromium builds. The pinned compass
// is an ordinary extension action. The toolbar never needs to proxy its clicks.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');
const digest = data => createHash('sha256').update(data).digest('hex');
// Each row binds the application template, controls and their V8 caches
// to one known engine. Do not mix resources across the two engines.
const builds = [
  [
    '8c9168100260a23fdcbfbde86d713a958709434f23035792fdeec3696d5e6da6',
    '3223f87a0aa90e9d6f9dd228f557e3325ca3da9b7eae22c4b6e7ede6110b5ebb',
    '94081d7686a6fbac3138756b59da4880d13fed5e709ceb61b5ff7261a46346a7',
    '25d4c5c2d059c835952b07f45c251ab1c676a1de103288a15e9ae882af4f0460',
    '480b3eb14fad9529adabc352827232dc41ce65544627abf5e8e689b189c8e715', 'da7d60166e6d73d73b7f33ca72038909a7ba650291a1619d7d81c00b5f773b42'
  ],
  [
    '57c186eb92cd62654caebdde3d5af4c12b71bd599731124510e49a8b864c732f',
    '05433dd351d6f2beaeacbb85796c9e83833a5483243a1c4a53a98f9d3e2e5212',
    '47f013868af0d6e94b071d3b27d0b3037d257ba0cf29bd66ceeb4a12cdfd9e17',
    '704bbbbe13882b722a4b2dd45f58c07a40e4db20e569cb1546b98007f4768a88',
    '3d3cd80df68759a3dda8b52b85b05cf4da61c611976ce2b6be53938121af75a7', '2df9ffe9c11e7bc429de0106091fac328e02d5fda0a481aa6aeb1ff106326989'
  ]
];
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
  return source;
}

function removeMenu(source) {
  // Remove the control from the template, including its hit target, keyboard
  // stop and reserved width. Keep the toolbar's end inset even in RTL.
  const margin = "avatar-button:not([label-mode='no-text']):not(.overflow-display-none)~app-menu-button[has-label]{margin-inline-start:0}";
  source = once(source, margin, `:host{padding-inline-end:var(--toolbar-interior-margin-end,6px)}
#fjord-alert{
  display:flex;
  align-items:center;
  gap:4px;
  padding:3px 6px;
  border-radius:8px;
  background:var(--color-app-menu-highlight-default);
  color:var(--color-app-menu-expanded-foreground-default);
}
#fjord-alert svg{flex:none}
#fjord-alert span{max-width:16vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`);

  // A real engine warning must remain visible even without the extension.
  // Never turn it back into a clickable app menu. Alt+F is handled by Views.
  const menu = `\${this.isAppMenuButtonEnabled_?html\`
  <app-menu-button id="app-menu"
      .state="\${this.toolbarState_.appMenuControlState}">
  </app-menu-button>
\`:""}`;
  const status = `\${this.isAppMenuButtonEnabled_&&(
    alert.iconType!==AppMenuIconType.kNone||alert.severity!==AppMenuSeverity.kNone||alert.labelText
  )?html\`
    <span id="fjord-alert" role="status" title="\${alert.tooltip} · Alt + F"
        aria-label="\${alert.accessibilityText} · Alt + F">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none"
          stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <circle cx="10" cy="10" r="8"/><path d="M10 5.5v5M10 14v.1"/>
      </svg>
      <span>\${alert.labelText||alert.accessibilityText}</span>
    </span>
  \`:nothing}`;
  source = once(source, 'function getHtml(){return html`',
    'function getHtml(){const alert=this.toolbarState_.appMenuControlState;return html`');
  return once(source, menu, status);
}

module.exports = function applyToolbar(entries, verifyOnly) {
  const keys = [20321,20322,20270,20271];
  const hashes = keys.map(key=>digest(entries.get(key)));
  if (verifyOnly) {
    assert.ok(builds.some(row=>row[4]===hashes[0]&&row[5]===hashes[1]),'Unexpected Fjord resources');
    for (const key of keys.slice(2)) assert.equal(entries.get(key).length,0);
    return;
  }
  assert.ok(builds.some(row=>hashes.every((hash,i)=>hash===row[i])),'Unknown Chromium toolbar');
  for(const [index,patch] of [removeMenu,style].entries()){
    const source=gunzipSync(entries.get(keys[index])).toString('utf8');
    entries.set(keys[index],gzipSync(patch(source),{level:9}));
    // Let V8 compile the matching updated module, never reuse stale bytecode.
    entries.set(keys[index+2],Buffer.alloc(0));
  }
};
