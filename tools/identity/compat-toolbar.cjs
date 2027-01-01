'use strict';
// Stable browser toolbar on both pinned Chromium builds. Use the existing
// action model, including its popup, origin checks and activeTab semantics.
// Keep native alerts, Alt+F, and the original control if Fjord is unavailable.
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
    '0c6937c1e6a12432a86255a04fc325751f5e01590a3926e1908a0ed8ee5d78eb', '34d6896d5c97c41f1f61fd59316c79d34658b12ebad9d2c3b8734e25491d627b'
  ],
  [
    '57c186eb92cd62654caebdde3d5af4c12b71bd599731124510e49a8b864c732f',
    '05433dd351d6f2beaeacbb85796c9e83833a5483243a1c4a53a98f9d3e2e5212',
    '47f013868af0d6e94b071d3b27d0b3037d257ba0cf29bd66ceeb4a12cdfd9e17',
    '704bbbbe13882b722a4b2dd45f58c07a40e4db20e569cb1546b98007f4768a88',
    '4ffcdc1e185fad44de38d1122066d161d9378c8989dcd8cbd6dbac907f4a21dd', '06bdfd06bac2e46294740fd26e619dc43de924708ee3c2e3934a0fdbb1b47448'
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
  const icon = '<cr-icon id="icon"\n      icon="${this.glowUpActive?this.getAnimatedIcon_():"webui-toolbar:more_vert"}"\n      slot="suffix-icon">\n  </cr-icon>';
  const normal = '!this.glowUpActive&&!this.hasHelpBubble&&!this.state.labelText&&this.state.iconType===AppMenuIconType.kNone&&this.state.severity===AppMenuSeverity.kNone';
  const symbol = '<svg id="fjord-menu" aria-hidden="true" slot="suffix-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><path d="M3.5 6h17M3.5 12h17M9.5 18h11"/><path stroke="#64cbff" d="M3.5 18h1.5"/></svg>';
  source = once(source, icon, '${this.fjord_()?html`' + symbol + '`:html`' + icon + '`}');
  const css = ':host([glow-up-active]) toolbar-chip-button{--toolbar-chip-ink-drop-ripple-color:transparent}:host([collapsed]) #text{display:none}';
  source = once(source, css, css + `
@media (forced-colors:none) and (prefers-contrast:no-preference){
  #button:has(#fjord-menu){
    border-radius:10px;
    background:linear-gradient(145deg,#76d8ff2b,#438bff12);
    box-shadow:inset 0 0 0 1px #76d8ff61;
    color:var(--color-toolbar-button-icon);
  }
  #button:has(#fjord-menu):hover{background-color:#67baff29}
}`);
  const native = 'this.browserProxy_.toolbarUIHandler.showContextMenu(ContextMenuType.kAppMenu,getContextMenuPosition(this),getClickSourceType(e),null)';
  // Check again at activation. Never manufacture a Mojo id for an action
  // which may be unloaded, unpinned, or absent in a private window.
  source = once(source, 'handleMenuClick_(e){'+native+'}', `fjord_(){
    return ${normal}&&this.state.fjordAction
  }
  handleMenuClick_(e){
    const action=this.fjord_();
    if(action&&!e.shiftKey&&e.isTrusted){
      const live=this.getRootNode().host?.toolbarState_?.extensionsState?.find(item=>
        item.isVisible&&item.id?.extensionId===action.extensionId);
      if(live){
        this.browserProxy_.toolbarUIHandler.executeExtensionAction(live.id);
        return;
      }
    }
    ${native}
  }`);
  source = once(source, '.ariaLabel="${this.state.accessibilityText}"\n    .ariaHasPopup="${"menu"}"',
    '.ariaLabel="${this.fjord_()?"Menu Fjord · RustChrome":this.state.accessibilityText}"\n    .ariaHasPopup="${this.fjord_()?"dialog":"menu"}"');
  return once(source, 'getTooltip_(){return this.adjustTooltipForHelpBubble(this.state.tooltip)}getHighlightClass_()',
    'getTooltip_(){return this.fjord_()?"Menu Fjord · RustChrome (Alt + Maj + S)":this.adjustTooltipForHelpBubble(this.state.tooltip)}getHighlightClass_()');
}

function bindMenu(source) {
  return once(source, '.state="${this.toolbarState_.appMenuControlState}"',
    '.state="${{...this.toolbarState_.appMenuControlState,fjordAction:this.toolbarState_.extensionsState?.find(x=>x.isVisible&&x.id?.extensionId==="' + compass + '")?.id}}"');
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
  for(const [index,patch] of [bindMenu,style].entries()){
    const source=gunzipSync(entries.get(keys[index])).toString('utf8');
    entries.set(keys[index],gzipSync(patch(source),{level:9}));
    // Let V8 compile the matching updated module, never reuse stale bytecode.
    entries.set(keys[index+2],Buffer.alloc(0));
  }
};
