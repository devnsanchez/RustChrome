'use strict';
// node tests/identity-toolbar.cjs .cache/rc105-extracted
// Only the two extracted engines, disposable offline profiles and DOM reads.
// No launcher, desktop input, screen captures or native messaging.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {chromium} = require('../.cache/node_modules/playwright-core');
const cache = path.resolve(__dirname, '../.cache');
const extensionId = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';
const colors = ['#192e45ff', '#091526ff'];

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
  const action = root.querySelector('#extensions')?.shadowRoot?.querySelector('[data-key="' + id + '"]');
  function hasMenu(tree) {
    return !!tree.querySelector('#app-menu, app-menu-button, #fjord-menu') ||
      Array.from(tree.querySelectorAll('*')).some(el => el.shadowRoot && hasMenu(el.shadowRoot));
  }
  const style = getComputedStyle(app);
  return {
    menu:hasMenu(root), width:innerWidth, toolbar:app.offsetWidth,
    bar:bar?.offsetWidth, height:bar?.offsetHeight, radius:bar && getComputedStyle(bar).borderRadius,
    compass:action?.offsetWidth || 0,
    alert:!!root.querySelector('#fjord-alert'),
    colors:['active', 'inactive'].map(state =>
      style.getPropertyValue('--color-tab-background-' + state + '-frame-active').trim())
  };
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

async function check(engine, mode, root, extension, theme) {
  const profile = path.join(root, mode);
  const pinned = mode === 'pinned';
  const enabled = mode !== 'missing';
  const paths = enabled ? [extension, theme] : [theme];
  assert.ok(paths.every(item => !item.includes(',')));
  if (pinned) {
    const extensions = {pinned_extensions:[extensionId]};
    fs.mkdirSync(path.join(profile, 'Default'), {recursive:true});
    fs.writeFileSync(path.join(profile, 'Default/Preferences'),
      JSON.stringify({extensions, account_values:{extensions}}));
  }
  const context = await chromium.launchPersistentContext(profile, {
    executablePath:engine, headless:true, chromiumSandbox:true, offline:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps',
      '--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND',
      '--lang=fr','--no-first-run','--disable-background-mode',
      '--disable-extensions-except=' + paths.join(','), '--load-extension=' + paths.join(','),
      '--enable-features=InitialWebUI,WebUIToolbar']
  });
  try {
    const page = context.pages()[0];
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
      if (state?.bar > 0 && state.colors[0] === colors[0] && !!state.compass === pinned &&
          Math.abs(state.width - state.toolbar) <= 1) break;
      await delay(100);
    }
    assert.ok(state, 'Toolbar did not initialize');
    console.log(path.relative(cache, engine), mode, state);
    assert.equal(state.menu, false);
    assert.deepEqual(state.colors, colors);
    assert.equal(state.radius, '11px');
    assert.ok(state.bar > state.width / 2 && state.height > 0);
    assert.ok(Math.abs(state.width - state.toolbar) <= 1, 'Toolbar must fill the available width');
    assert.equal(!!state.compass, pinned);
    const alert = await evaluate('(' + notification + ')(' + snapshot + ',' + id + ')');
    assert.ok(alert && alert.width > 0, 'Missing status indicator');
    assert.equal(alert.tag, 'span');
    assert.equal(alert.role, 'status');
    assert.equal(alert.state.menu, false);
    assert.equal(alert.tabIndex, -1);
    assert.equal(alert.interactive, false);
    assert.deepEqual(alert.listeners, []);
    assert.equal((await evaluate(expression)).alert, state.alert);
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
    for (const mode of ['pinned', 'unpinned', 'missing']) {
      await check(engine, mode, path.join(root, build), extension, theme);
    }
  }
}

run().catch(error => { console.error(error.message.slice(0, 500)); process.exitCode = 1; });
