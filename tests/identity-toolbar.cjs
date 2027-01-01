'use strict';
// node tests/identity-toolbar.cjs .cache/rc107-extracted
// Only the two extracted engines, disposable offline profiles and DOM reads.
// No launcher, desktop input, screen captures or native messaging.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {chromium} = require('../.cache/node_modules/playwright-core');
const cache = path.resolve(__dirname, '../.cache');
const extensionId = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';
const colors = ['#172436ff', '#080f1cff', '#a7f4ffff', '#8ba1bbff', '#c6d9ebff', '#172436ff'];

function staged(file) {
  assert.equal(fs.realpathSync.native(file), file);
  return file;
}

// Playwright pages exclude browser UI. Attach only to this fixture's toolbar
// over its private debugging pipe, never to an installed browser or TCP port.
async function toolbar(page) {
  const dev = await page.context().newCDPSession(page);
  let target;
  for (let n = 0; n < 80 && !target; n++) {
    const {targetInfos} = await dev.send('Target.getTargets');
    target = targetInfos.find(item => item.url === 'chrome://webui-toolbar.top-chrome/');
    if (!target) await delay(100);
  }
  assert.ok(target, 'WebUI toolbar missing');
  const {sessionId} = await dev.send('Target.attachToTarget', {targetId:target.targetId, flatten:false});
  let sequence = 0;
  return async expression => {
    const id = ++sequence;
    const message = JSON.stringify({id, method:'Runtime.evaluate',
      params:{expression, returnByValue:true, awaitPromise:true, includeCommandLineAPI:true}});
    return new Promise((resolve, reject) => {
      const event = 'Target.receivedMessageFromTarget';
      function receive(reply) {
        if (reply.sessionId !== sessionId) return;
        const response = JSON.parse(reply.message);
        if (response.id !== id) return;
        const failure = response.error?.message || response.result?.exceptionDetails?.exception?.description;
        finish(failure ? new Error(failure) : null, response.result?.result?.value);
      }
      function finish(error, value) {
        clearTimeout(timer);
        dev.off(event, receive);
        if (error) reject(error);
        else resolve(value);
      }
      const timer = setTimeout(() => finish(new Error('WebUI read timed out')), 5000);
      dev.on(event, receive);
      dev.send('Target.sendMessageToTarget', {sessionId, message}).catch(finish);
    });
  };
}

// Runs inside the isolated toolbar. Search all open shadow roots, including
// hidden controls, so merely hiding the old menu cannot satisfy this check.
function snapshot(id) {
  const app = document.querySelector('toolbar-app');
  if (!app?.isPageInitialized_ || !app.hasReceivedToolbarState_) return null;
  const root = app.shadowRoot;
  const bar = root.querySelector('#location-bar');
  const action = root.querySelector('#fjord-action');
  const menu = action || root.querySelector('#fjord-fallback');
  const quick = root.querySelector('#fjord-tools');
  const chip = action?.shadowRoot?.querySelector('#button');
  const hit = chip?.shadowRoot?.querySelector('button') || menu;
  const extension = root.querySelector('#extensions');
  const label = action?.shadowRoot?.querySelector('#text') || menu?.querySelector('span');
  function hasMenu(tree) {
    return !!tree.querySelector('#app-menu, app-menu-button, #fjord-menu, #avatar, avatar-button') ||
      Array.from(tree.querySelectorAll('*')).some(el => el.shadowRoot && hasMenu(el.shadowRoot));
  }
  const style = getComputedStyle(app);
  return {
    menu:hasMenu(root), width:innerWidth, toolbar:app.offsetWidth,
    aiMode:!!bar.$.pageActions.aiModePageAction() || bar.classList.contains('aim-last-page-action') ||
      bar.locationBarState.locationBarFlags.forceAimButtonFocusRing,
    bar:bar?.offsetWidth, height:bar?.offsetHeight, radius:bar && getComputedStyle(bar).borderRadius,
    compass:action?.offsetWidth || 0, fallback:!!root.querySelector('#fjord-fallback'),
    duplicate:!!extension?.shadowRoot?.querySelector('[data-key="' + id + '"]'),
    name:hit?.getAttribute('aria-label'), label:label?.offsetWidth ? label.textContent.trim() : '',
    native:!!action && action.state?.id.extensionId===id && !action.isDraggable(),
    right:menu?.offsetLeft+menu?.offsetWidth, left:menu?.offsetLeft,
    end:bar.offsetLeft+bar.offsetWidth,
    shortcuts:Array.from(quick?.querySelectorAll('button')||[],el=>el.title),
    quickWidth:quick?.offsetWidth || 0,
    alert:!!root.querySelector('#fjord-alert'),
    colors:['tab-background-active-frame-active','tab-background-inactive-frame-active',
      'tab-foreground-active-frame-active','tab-foreground-inactive-frame-active',
      'bookmark-bar-foreground','bookmark-bar-background'].map(key =>
        style.getPropertyValue('--color-' + key).trim())
  };
}

// Playwright may itself disable AimEnabled. Read its feature list from the
// disposable browser so the control is genuinely eligible, and retain every
// unrelated switch when overriding the list for each launch.
async function disabledFeatures(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const command = await session.send('Browser.getBrowserCommandLine');
    return command.arguments.filter(arg => arg.startsWith('--disable-features='));
  } finally {
    await session.detach();
  }
}

async function checkEligibility(page, expected) {
  await page.goto('chrome://omnibox-internals/aim-eligibility');
  // Wait for the browser's real eligibility response, not the initial all-false
  // placeholder. Both cases must have Google selected and policy allowing it.
  await page.waitForFunction(() => {
    const state = document.querySelector('aim-eligibility-app')?.eligibilityState_;
    return state?.isEligibleByDse && state.isEligibleByPolicy;
  }, undefined, {timeout:8000});
  const result = await page.evaluate(() => {
    const state = document.querySelector('aim-eligibility-app').eligibilityState_;
    return {eligible:state.isEligible, server:state.isServerEligibilityEnabled};
  });
  assert.deepEqual(result, {eligible:expected, server:false});
  console.log('Offline Google AI Mode eligibility:', result.eligible);
}

// Supply a temporary view model only. No browser command, alert, or user
// gesture is generated. Inspect the listener list without activating anything.
async function notification(read, id) {
  const app = document.querySelector('toolbar-app');
  const original = app.toolbarState_;
  const label = 'Fixture Fjord';
  try {
    // Chromium 159 AppMenuIconType.kGlobalError and AppMenuSeverity.kHigh.
    app.toolbarState_ = {...original, appMenuControlState:{...original.appMenuControlState,
      iconType:2, severity:3, accessibilityText:label, labelText:label, tooltip:label}};
    await app.updateComplete;
    const alert = app.shadowRoot.querySelector('#fjord-alert');
    if (!alert) return null;
    return {
      state:read(id), tag:alert.localName, role:alert.getAttribute('role'),
      width:alert.offsetWidth, tabIndex:alert.tabIndex,
      interactive:!!alert.querySelector('a,button,input,[tabindex],[role="button"],[role="menu"]'),
      listeners:Object.keys(getEventListeners(alert)).filter(type => /click|pointer|mouse|key|touch/.test(type))
    };
  } finally {
    app.toolbarState_ = original;
    await app.updateComplete;
  }
}

async function check(engine, mode, root, extension, theme, defaults = []) {
  const profile = path.join(root, mode);
  const control = mode === 'control';
  const switches = defaults.flatMap(arg => arg.slice('--disable-features='.length).split(','))
    .filter(name => name !== 'AimEnabled' && name !== 'AimServerEligibilityEnabled');
  switches.push('AimServerEligibilityEnabled');
  if (!control) switches.push('AimEnabled');
  const disabled = '--disable-features=' + switches.join(',');
  const pinned = mode.startsWith('pinned');
  const enabled = mode !== 'missing';
  const paths = enabled ? [extension, theme] : [theme];
  assert.ok(paths.every(item => !item.includes(',')));
  const diagnostic = control || mode === 'unpinned';
  const width = mode==='pinned-small' ? 510 : mode==='pinned-medium' ? 880 : 1440;
  if (diagnostic) {
    // Enable chrome://omnibox-internals/ only inside these two fresh fixtures.
    fs.mkdirSync(profile, {recursive:true});
    fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({internal_only_uis_enabled:true}));
  }
  if (pinned) {
    const extensions = {pinned_extensions:[extensionId]};
    fs.mkdirSync(path.join(profile, 'Default'), {recursive:true});
    fs.writeFileSync(path.join(profile, 'Default/Preferences'),
      JSON.stringify({extensions, account_values:{extensions}}));
  }
  const context = await chromium.launchPersistentContext(profile, {
    executablePath:engine, headless:true, viewport:null, chromiumSandbox:true, offline:true,
    ignoreDefaultArgs:[...defaults, '--disable-extensions','--disable-default-apps',
      '--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--window-size='+width+',810','--enable-automation','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND',
      '--lang=fr','--no-first-run','--disable-background-mode',
      '--disable-extensions-except=' + paths.join(','), '--load-extension=' + paths.join(','),
      '--enable-features=InitialWebUI,WebUIToolbar,ByDateHistoryInSidePanel', ...(defaults.length ? [disabled] : [])]
  });
  try {
    const page = context.pages()[0];
    const current = await disabledFeatures(page);
    if (defaults.length) {
      assert.deepEqual(current, [disabled]);
      if (diagnostic) await checkEligibility(page, control);
      if (control) return;
    }
    if (enabled) {
      const origin = 'chrome-extension://' + extensionId + '/';
      await page.goto(origin + 'fixture.html');
      const status = await page.evaluate(async () => ({
        pinned:(await chrome.action.getUserSettings()).isOnToolbar,
        popup:await chrome.action.getPopup({})
      }));
      assert.deepEqual(status, {pinned, popup:origin + 'popup.html'});
    }
    const evaluate = await toolbar(page);
    const id = JSON.stringify(extensionId);
    const expression = '(' + snapshot + ')(' + id + ')';
    let state;
    for (let n = 0; n < 80; n++) {
      state = await evaluate(expression);
      if (state?.bar > 0 && state.colors[0] === colors[0] && !!state.compass === pinned && (state.compass>0 || state.fallback) === enabled &&
          Math.abs(state.width - state.toolbar) <= 1) break;
      await delay(100);
    }
    assert.ok(state, 'Toolbar did not initialize');
    console.log(path.relative(cache, engine), mode, state);
    assert.equal(state.menu, false);
    assert.equal(state.aiMode, false);
    assert.deepEqual(state.colors, colors);
    assert.equal(state.radius, '13px');
    assert.ok(state.bar > state.width / 2 && state.height > 0);
    assert.ok(Math.abs(state.width - state.toolbar) <= 1, 'Toolbar must fill the available width');
    assert.equal(!!state.compass, pinned);
    assert.equal(state.native,pinned);
    assert.equal(state.duplicate,false);
    assert.equal(state.fallback,enabled&&!pinned);
    assert.deepEqual(state.shortcuts,['Favoris','Liste de lecture','Historique','Téléchargements']);
    assert.equal(state.quickWidth>0,state.width>=980);
    if(enabled){
      assert.ok(state.left>=state.end && state.right<=state.width && state.right>=state.width-12);
      assert.equal(state.name,pinned?'Menu Fjord':'Menu Fjord dans cet onglet');
      assert.equal(state.label,state.width>=760?'Menu Fjord':'');
    }
    if(mode==='pinned-small')assert.ok(state.width<760);
    if(mode==='pinned-medium')assert.ok(state.width>=760&&state.width<980);
    const alert = await evaluate('(' + notification + ')(' + snapshot + ',' + id + ')');
    assert.ok(alert && alert.width > 0, 'Missing status indicator');
    assert.equal(alert.tag, 'span');
    assert.equal(alert.role, 'status');
    assert.equal(alert.state.menu, false);
    assert.equal(alert.tabIndex, -1);
    assert.equal(alert.interactive, false);
    assert.deepEqual(alert.listeners, []);
    assert.equal((await evaluate(expression)).alert, state.alert);
    return current;
  } finally {
    await context.close();
  }
}

async function run() {
  assert.equal(process.argv.length, 3, 'Pass the extracted installer directory');
  const bundle = path.resolve(process.argv[2]);
  assert.equal(path.dirname(bundle), cache);
  assert.match(path.basename(bundle), /^rc\d+-extracted$/);
  const root = fs.mkdtempSync(path.join(staged(cache), 'test-fjord-toolbar-'));
  const extension = path.join(root, 'extension');
  const theme = path.join(root, 'fjord-theme');
  for (const dest of [extension, theme]) {
    fs.cpSync(staged(path.join(bundle, path.basename(dest))), dest, {recursive:true});
  }
  const manifestPath = path.join(extension, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest.permissions = manifest.permissions.filter(name => name !== 'nativeMessaging');
  delete manifest.background;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.writeFileSync(path.join(extension, 'fixture.html'), '<!doctype html><title>Fixture</title>');
  for (const build of ['Chrome-bin', 'Fjord/Chrome-bin']) {
    const engine = staged(path.join(bundle, 'engine', build, 'RustChrome.exe'));
    const defaults = await check(engine, 'pinned', path.join(root, build), extension, theme);
    assert.ok(defaults.length, 'Expected Playwright feature flags');
    for (const mode of ['control', 'unpinned', 'missing', 'pinned-small', 'pinned-medium']) {
      await check(engine, mode, path.join(root, build), extension, theme, defaults);
    }
  }
}

run().catch(error => { console.error(error.stack.slice(0, 700)); process.exitCode = 1; });
