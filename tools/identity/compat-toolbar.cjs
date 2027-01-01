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
    '4aaf96543e119647bdac21a6b3b2e96ba975141a15ce4f6c0445e9a8f6b8e175', '61f5d279a9e311e15ce0322ad1990969f1a121adbb2f1489b459016d08ae4f94'
  ],
  [
    '57c186eb92cd62654caebdde3d5af4c12b71bd599731124510e49a8b864c732f',
    '05433dd351d6f2beaeacbb85796c9e83833a5483243a1c4a53a98f9d3e2e5212',
    '47f013868af0d6e94b071d3b27d0b3037d257ba0cf29bd66ceeb4a12cdfd9e17',
    '704bbbbe13882b722a4b2dd45f58c07a40e4db20e569cb1546b98007f4768a88',
    '9e4c7ea26d7708562b9d0669e3cf36dfedbb81fccab15cdf48e225e61d142b3e', '2b64c4e95f24dadddb067a149b51934873b5be2e0b959e16f44b775a34c65c6b'
  ]
];
const compass = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';

function once(source, match, replacement) {
  assert.equal(source.split(match).length, 2, 'Unexpected toolbar resource: ' + match.slice(0, 60));
  return source.replace(match, () => replacement);
}

function style(source) {
  // Retain Chromium's text insets, security indicators and focus/IME geometry.
  const bar = ':host{--border-radius:calc(var(--location-bar-height) / 2);';
  source = once(source, bar, `@media (forced-colors:none) and (prefers-contrast:no-preference){
  :host(#location-bar){border-radius:13px}
  :host(#location-bar:not(.input-in-progress):not(:focus-within)){
    outline-color:color-mix(in srgb,var(--color-omnibox-text) 18%,transparent);
    box-shadow:inset 0 1px 3px #01091522;
  }
  :host(#location-bar:hover:not(.input-in-progress):not(:focus-within)){
    outline-color:color-mix(in srgb,var(--color-omnibox-text) 32%,#399eb840);
  }
  :host(#location-bar:focus-within:not(.input-in-progress)){
    box-shadow:0 0 0 2px color-mix(in srgb,var(--color-omnibox-text) 24%,#35cee980);
  }
}
@media (prefers-reduced-motion:reduce){:host(#location-bar){transition:none}}
` + bar);

  // The actual extension action supplies the icon, popup anchor, native
  // permissions and keyboard semantics. It is fixed outside the draggable row.
  const chip = 'toolbar-chip-button:focus-within{position:relative;z-index:1}toolbar-chip-button[flat-edge]';
  source = once(source, chip, `
:host(#fjord-action){flex:none}
:host(#fjord-action) #button{
  --toolbar-chip-font-family:"Segoe UI Variable Text","Segoe UI",sans-serif;
  --toolbar-chip-font-size:13px;
  --toolbar-chip-font-weight:600;
  --toolbar-chip-icon-label-gap:7px;
  --toolbar-chip-padding-start:9px;
  --toolbar-chip-padding-end:11px;
  --toolbar-chip-label-side-spacing:0px;
  --toolbar-chip-border-radius:11px;
  --toolbar-chip-bg-color:transparent;
}
@media(max-width:759px){
  :host(#fjord-action) #text{display:none}
  :host(#fjord-action) #button{--toolbar-chip-padding-start:0;--toolbar-chip-padding-end:0;--toolbar-chip-icon-label-gap:0}
}
` + chip);
  return once(source, 'isDraggable(){return isExtensionAction(this.state.id)}',
    'isDraggable(){return this.id!=="fjord-action"&&isExtensionAction(this.state.id)}');
}

// Pinned and temporarily popped out actions keep native badges, progress,
// keyboard and drag behavior, replacing the equivalent quick access button.
const quick = [
  ['kSidePanelShowBookmarks', 'Favoris', 'M12 3 14.8 8.8 21.3 9.7 16.6 14.3 17.7 20.7 12 17.65 6.3 20.7 7.4 14.3 2.7 9.7 9.2 8.8Z'],
  ['kSidePanelShowReadingList', 'Liste de lecture', 'M12 6Q8 3 2.5 5V19Q8 17 12 20Q16 17 21.5 19V5Q16 3 12 6V20'],
  ['kSidePanelShowHistory', 'Historique', 'M3.3 10A9 9 0 1 1 4.2 16M3 4.5V10H8.5M12 7V12L15.5 14'],
  ['kShowDownloads', 'Téléchargements', 'M12 3V15M7 10L12 15 17 10M3.5 15V19Q3.5 21 5.5 21H18.5Q20.5 21 20.5 19V15']
];

const toolbarCss = `:host{padding-inline-end:var(--toolbar-interior-margin-end,6px)}
#fjord-tools{display:flex;align-items:center;gap:var(--toolbar-icon-default-margin)}
#fjord-tools:empty{display:none}
#fjord-tools button,#fjord-fallback{
  position:relative;display:inline-flex;align-items:center;justify-content:center;
  height:var(--toolbar-button-height);min-width:var(--toolbar-button-height);
  border:0;padding:0;background:transparent;color:var(--color-toolbar-button-icon);
  border-radius:10px;cursor:default;
}
#fjord-tools button:hover{background:var(--color-toolbar-ink-drop-hover)}
#fjord-tools button:active{background:var(--color-toolbar-ink-drop-ripple)}
#fjord-tools button:focus-visible,#fjord-fallback:focus-visible{
  outline:2px solid currentColor;outline-offset:-2px;
}
#fjord-action,#fjord-fallback{
  flex:none;margin-inline-start:3px;border-radius:11px;
  color:var(--color-toolbar-button-icon);
}
#fjord-fallback{gap:7px;padding-inline:9px 11px;font:600 13px "Segoe UI Variable Text","Segoe UI",sans-serif}
@media (forced-colors:none) and (prefers-contrast:no-preference){
  #fjord-action,#fjord-fallback{
    --toolbar-chip-fg-color:color-mix(in srgb,var(--color-toolbar-button-icon) 77%,#40c9df);
    color:var(--toolbar-chip-fg-color);
    background:linear-gradient(115deg,#55d6e622,#4b96ee17);
    box-shadow:inset 0 0 0 1px #5acdff60;
  }
  #fjord-action:is(:hover,:focus-within),#fjord-fallback:hover{
    background-color:#5accec22;box-shadow:inset 0 0 0 1px #72dbfba1;
  }
}
@media (prefers-reduced-motion:no-preference){
  #fjord-tools button,#fjord-action,#fjord-fallback{transition:background-color .13s,box-shadow .13s}
}
@media(max-width:979px){#fjord-tools{display:none}}
@media(max-width:759px){#fjord-fallback span{display:none}#fjord-fallback{padding:0}}
#fjord-status{
  color:var(--color-toolbar-button-icon);font:600 12px "Segoe UI",sans-serif;
  max-width:15vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
@media(max-width:660px){#fjord-alert span{display:none}}
`;

function fjordTemplate(source) {
  const avatar = `\${this.isAvatarButtonEnabled_?html\`
  <avatar-button id="avatar" .state="\${this.toolbarState_.avatarControlState}">
  </avatar-button>
\`:""}`;
  const actions = quick.map(([name, label, path]) => `
    \${pinned.some(item=>item.action===FjordAction.${name})?nothing:html\`
      <button title="${label}" aria-label="${label}" data-command="${name}"
          @click="\${()=>this.browserProxy_.toolbarUIHandler.invokePinnedToolbarAction(FjordAction.${name})}">
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="${path}"/>
        </svg>
      </button>\`}`).join('');
  source = once(source, 'export{D as ContentSettingImageType,',
    'import{X as FjordAction}from"./shared.rollup.js";export{D as ContentSettingImageType,');
  source = once(source, 'function getHtml(){const alert=this.toolbarState_.appMenuControlState;return html`',
    `function getHtml(){
  const {appMenuControlState:alert,avatarControlState:profile,extensionsState:extensions,
         pinnedToolbarActionsState:pinned}=this.toolbarState_;
  const action=extensions.find(item=>item.id.extensionId==="${compass}");
  const restricted=profile.state===AvatarToolbarButtonState.kGuestSession||
    profile.state===AvatarToolbarButtonState.kIncognitoProfile||
    profile.state===AvatarToolbarButtonState.kEnterpriseIsolatedProfile;
  return html\``);
  source = once(source, '<webui-toolbar-extensions id="extensions"',
    `\${!restricted&&this.isPinnedToolbarActionsEnabled_?html\`
    <div id="fjord-tools" role="group" aria-label="Bibliothèque">${actions}
    </div>
  \`:nothing}
  <webui-toolbar-extensions id="extensions"`);
  source = once(source, '.states="${this.toolbarState_.extensionsState}"',
    '.states="${action?extensions.filter(item=>item!==action):extensions}"');
  // Never send an extension ID to the browser unless it came from this
  // window's action list. An unpinned action has no Mojo model in the UI.
  // Route the fixed local address through Chromium's text navigation service
  // for that explicit request. No synthetic event or permission grant.
  return once(source, avatar, `\${this.isAvatarButtonEnabled_&&(restricted||profile.state===AvatarToolbarButtonState.kManagement||
    (profile.state>=AvatarToolbarButtonState.kSigninPending&&profile.state<=AvatarToolbarButtonState.kPasskeysLockedError))
    ?html\`<span id="fjord-status" role="status" title="\${profile.tooltip}">\${profile.text||profile.accessibilityName}</span>\`:nothing}
\${this.isExtensionsContainerEnabled_&&action?html\`
  <webui-toolbar-extension id="fjord-action" data-key="${compass}"
      .state="\${{...action,text:'Menu Fjord',accessibleName:'Menu Fjord',tooltip:'Menu Fjord · Alt + Maj + S'}}">
  </webui-toolbar-extension>
\`:this.isExtensionsContainerEnabled_&&!restricted&&extensions.length?html\`
  <button id="fjord-fallback" aria-label="Menu Fjord dans cet onglet"
      title="Menu Fjord dans cet onglet · Alt + Maj + S pour le volet"
      @click="\${()=>this.browserProxy_.toolbarUIHandler.onToolbarDropText('chrome://newtab/#menu')}">
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 64 64" fill="currentColor">
      <path d="M53 15A28 28 0 1 1 40 5L34 16A16 16 0 1 0 48 30Z"/>
      <path fill-rule="evenodd" d="M58 4Q62 2 60 7L42 39 22 43 27 23ZM34 30 29 37 37 34Z"/>
    </svg>
    <span>Menu Fjord</span>
  </button>
\`:nothing}`);
}


function removeMenu(source) {
  // Remove the control from the template, including its hit target, keyboard
  // stop and reserved width. Keep the toolbar's end inset even in RTL.
  const margin = "avatar-button:not([label-mode='no-text']):not(.overflow-display-none)~app-menu-button[has-label]{margin-inline-start:0}";
  source = once(source, margin, toolbarCss + `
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
  return fjordTemplate(once(source, menu, status));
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
