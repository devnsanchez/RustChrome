'use strict';
// node tests/identity-upgrade.cjs .cache/rc106-extracted .cache/rc107-extracted
// Also supports 1.0.4 -> 1.0.5, 1.0.3 -> 1.0.4, 1.0.2 -> 1.0.3, 1.0.1 -> 1.0.2 and 1.0.1 -> Fjord preview.
// --hibbiki-only is an explicit local check of a compatibility-only candidate.
// The Windows installer qualification always requires both engines.
// Only staged engines and a fresh, synthetic profile. No launcher, native
// messaging, desktop interaction, credentials or external network traffic.
const assert = require('node:assert/strict');
const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('../.cache/node_modules/playwright-core');
const repo = path.resolve(__dirname, '..');
const cache = path.join(repo, '.cache');
const origin = 'https://profile.invalid/';
const extensionId = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';
const baselineDll = 'cc2aacad787915236ddf0ee409cd5579b33790008244d926597948d5d54d673b';
const fjordDll = 'e3349d6e32ba938a08396407384a00263cc7baf98b9a6657bf523163e11836e3';
const upgrades = new Map([['1.0.1','1.0.2'], ['1.0.2','1.0.3'], ['1.0.3','1.0.4'], ['1.0.4','1.0.5'], ['1.0.5','1.0.6'], ['1.0.6','1.0.7']]);

async function stagedEngine(bin, expectedDll) {
  const engine = path.join(bin, 'RustChrome.exe');
  const dll = path.join(bin, '159.0.8154.113', 'chrome.dll');
  const resources = path.join(path.dirname(dll), 'resources.pak');
  for (const file of [engine, dll, resources]) assert.equal(fs.realpathSync.native(file), file);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(dll)) hash.update(chunk);
  const digest = hash.digest('hex');
  if (expectedDll) assert.equal(digest, expectedDll, 'Unexpected engine in ' + bin);
  else assert.notEqual(digest, baselineDll, 'Preview must use the separate Fjord engine');
  return engine;
}

async function stagedBundle(directory, fromVersion = null, single = false) {
  const baseline = fromVersion === null;
  const bundle = path.resolve(directory);
  const relative = path.relative(repo, bundle).split(path.sep).join('/');
  const preview = !baseline && /^dist\/RustChrome-Fjord-[0-9a-f]{8}$/.test(relative);
  assert.ok(preview || (!baseline && relative === 'dist/RustChrome') ||
    (relative.startsWith('.cache/') && !relative.includes('../')), 'Use a staged test bundle');
  const extension = path.join(bundle, 'extension');
  assert.equal(fs.realpathSync.native(extension), extension);
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
  const version = manifest.version_name;
  if (baseline) assert.ok(upgrades.has(version), 'Unexpected public version');
  else if (preview) {
    assert.equal(fromVersion, '1.0.1');
    assert.equal(version, '1.0.1');
  } else assert.equal(version, upgrades.get(fromVersion), 'Unsupported version pair');
  assert.equal(manifest.version, version + '.0');
  assert.equal(manifest.background.service_worker, 'worker-' + manifest.version + '.js');
  const worker = fs.readFileSync(path.join(extension, 'worker.js'), 'utf8');
  const host = preview ? 'fr.rustchrome.fjord' : 'fr.sillage.browser';
  assert.ok(worker.includes("const nativeHost='" + host + "'"));
  const main = await stagedEngine(path.join(bundle,'engine/Chrome-bin'), preview ? null : baselineDll);
  const engines = preview ? {fjord:main} : {hibbiki:main};
  if (single) {
    assert.ok(!preview && !fs.existsSync(path.join(bundle,'engine/Fjord')),
      'Use --hibbiki-only for a single-engine stable candidate only');
  } else if (version !== '1.0.1') {
    engines.fjord = await stagedEngine(path.join(bundle,'engine/Fjord/Chrome-bin'), fjordDll);
  }
  const theme = ['1.0.3','1.0.4','1.0.5','1.0.6','1.0.7'].includes(version) ? path.join(bundle, 'fjord-theme') : null;
  if (theme) {
    const file = path.join(theme, 'manifest.json');
    assert.equal(fs.realpathSync.native(file), file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(data.theme && data.name && data.version && !data.background, 'Invalid Fjord theme');
  }
  return {engines, extension, manifest, preview, theme};
}

function extensionArgs(extension, theme, engine, version) {
  // 1.0.3 styled only Hibbiki. From 1.0.4 both engines load the same UI.
  const toolbar = ['1.0.4','1.0.5','1.0.6','1.0.7'].includes(version) || (version === '1.0.3' && engine === 'hibbiki');
  const paths = toolbar ? [extension, theme] : [extension];
  assert.ok(paths.every(item => !item.includes(',')), 'Ambiguous extension path');
  const list = paths.join(',');
  return ['--disable-extensions-except='+list, '--load-extension='+list,
    ...(toolbar ? ['--enable-features=InitialWebUI,WebUIToolbar'+
      (version==='1.0.7'?',ByDateHistoryInSidePanel':'')] : []),
    ...(['1.0.6','1.0.7'].includes(version) ? ['--disable-features=AimEnabled'] : [])];
}

async function newTab(page, version) {
  await page.goto('chrome://newtab/');
  await page.locator('#current-engine svg').first().waitFor({state:'attached'});
  await page.waitForFunction(async () => !!(await chrome.tabs.getCurrent())?.favIconUrl);
  const tab = await page.evaluate(async () => {
    const current = await chrome.tabs.getCurrent();
    return {id:chrome.runtime.id, version:chrome.runtime.getManifest().version,
      url:current.url, title:current.title, icon:current.favIconUrl};
  });
  assert.equal(tab.id, extensionId);
  assert.equal(tab.version, version);
  assert.equal(tab.url, 'chrome://newtab/');
  assert.equal(tab.title, 'Nouvel onglet · RustChrome');
  const icon = new URL(tab.icon);
  assert.equal(icon.protocol, 'chrome-extension:');
  assert.equal(icon.hostname, extensionId);
  assert.match(icon.pathname, /^\/compass-(16|32)\.png$/);
}

async function phase(root, build, state, stage, engine) {
  // Every phase uses exactly the same extension path and user-data directory.
  const extension = path.join(root, 'Programs/Sillage/extension');
  const theme = build.theme && path.join(root, 'Programs/Sillage/fjord-theme');
  const profile = path.join(root, 'Sillage/Navigation');
  const manifest = build.manifest;
  const seed = stage === 'before';
  if (seed || stage === 'upgrade') {
    fs.cpSync(build.extension, extension, {recursive:true});
    if (theme) fs.cpSync(build.theme, theme, {recursive:true});
    const permissions = manifest.permissions.filter(name => name !== 'nativeMessaging');
    fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({...manifest, permissions}));
    fs.writeFileSync(path.join(extension, 'worker.js'),
      'chrome.runtime.onMessage.addListener((m,s,reply)=>{reply({ok:true})});');
  }
  const context = await chromium.launchPersistentContext(profile, {
    executablePath:build.engines[engine],
    headless:true, chromiumSandbox:true, offline:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps',
      '--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND',
      '--lang=fr', ...extensionArgs(extension, theme, engine, manifest.version_name),
      '--no-first-run','--disable-background-mode',
      ...(state.restore ? ['--restore-last-session'] : [])]
  });
  try {
    const page = context.pages()[0];
    page.setDefaultTimeout(20000);
    await newTab(page, manifest.version);
    if (seed) {
      state.bookmark = await page.evaluate(async ({storage, url}) => {
        await chrome.storage.local.set(storage);
        const folder = await chrome.bookmarks.create({title:'Fjord test'});
        const item = await chrome.bookmarks.create({parentId:folder.id, title:'Test page', url});
        return {id:item.id, parentId:item.parentId, title:item.title, url:item.url};
      }, {storage:state.storage, url:origin});
    } else {
      const restored = await page.evaluate(async ({keys, id}) => {
        const storage = await chrome.storage.local.get(keys);
        const [item] = await chrome.bookmarks.get(id);
        const [folder] = await chrome.bookmarks.get(item.parentId);
        return {storage, folder:folder.title,
          bookmark:{id:item.id, parentId:item.parentId, title:item.title, url:item.url}};
      }, {keys:Object.keys(state.storage), id:state.bookmark.id});
      assert.deepEqual(restored.storage, state.storage);
      assert.deepEqual(restored.bookmark, state.bookmark);
      assert.equal(restored.folder, 'Fjord test');
      await page.waitForFunction(() => document.querySelector('#current-engine').title.startsWith('Qwant'));
      assert.equal(await page.locator('#signin').isHidden(), true);
    }

    // The test origin is served entirely in memory. A persistent HTTP-only
    // cookie is a stand-in for a session, not a login to a real provider.
    await page.route(origin, route => route.fulfill({contentType:'text/html', body:'<!doctype html>'}));
    await page.goto(origin);
    if (seed) await page.evaluate(() => localStorage.setItem('fjord_fixture', 'saved'));
    assert.equal(await page.evaluate(() => localStorage.getItem('fjord_fixture')), 'saved');
    const name = seed ? 'fjord_fixture' : engine + '_added';
    if (!state.cookies.includes(name)) {
      await context.addCookies([{name, value:'saved', url:origin, httpOnly:true,
        secure:true, sameSite:'Lax', expires:Math.floor(Date.now()/1000)+86400}]);
      state.cookies.push(name);
    }
    if (state.restore && seed) {
      await context.addCookies([{name:'fjord_session', value:'temporary', url:origin,
        httpOnly:true, secure:true, sameSite:'Lax'}]);
    }
    const cookies = await context.cookies(origin);
    for (const name of state.cookies) {
      const cookie = cookies.find(c => c.name === name);
      assert.ok(cookie?.httpOnly && cookie.secure && cookie.value === 'saved' && cookie.expires > Date.now()/1000);
    }
    if (state.restore) {
      const session = cookies.find(c => c.name === 'fjord_session');
      assert.ok(session?.httpOnly && session.secure && session.value === 'temporary' && session.expires === -1,
        'Temporary cookie missing during ' + stage);
    }
    assert.equal(await page.evaluate(() => document.cookie), '');
    await page.goto('about:blank');
  } finally {
    await context.close();
  }
}

async function run() {
  const single = process.argv[4] === '--hibbiki-only';
  assert.equal(process.argv.length, single ? 5 : 4, 'Pass the previous bundle, then the candidate bundle');
  const baseline = await stagedBundle(process.argv[2]);
  const fromVersion = baseline.manifest.version_name;
  const candidate = await stagedBundle(process.argv[3], fromVersion, single);
  // An isolated preview does not ship Hibbiki. Use 1.0.1 for that side
  // of the round trip, always with the same test extension and profile.
  if (candidate.preview) candidate.engines.hibbiki = baseline.engines.hibbiki;
  const sequences = single ? [['hibbiki','hibbiki']] :
    [['hibbiki','fjord','hibbiki'],['fjord','hibbiki','fjord']];
  for (const engines of sequences) {
    for (const restore of [false,true]) {
      const root = fs.mkdtempSync(path.join(cache, 'test-fjord-upgrade-'));
      const state = {restore, cookies:[], storage:{sillageId:randomUUID(), preferredAccount:'none',
        syncOptions:{automatic:false, selected:['bookmarks']}, preferences:{engine:'Qwant'}}};
      const previousEngine = baseline.engines[engines[0]] ? engines[0] : 'hibbiki';
      await phase(root, baseline, state, 'before', previousEngine);
      for (const [i, engine] of engines.entries()) {
        await phase(root, candidate, state, i === 0 ? 'upgrade' : 'restart', engine);
      }
      console.log(fromVersion + ' ' + previousEngine + ' to ' + (candidate.preview ? 'preview' : candidate.manifest.version_name) +
        ' (' + engines.join(' -> ') + ') OK: profile, bookmarks, extension, search, web storage, persistent cookies, compass' +
        (restore ? ', temporary cookie with session restore.' : '.'));
    }
  }
}
run().catch(error => { console.error(error.message.slice(0,500)); process.exitCode = 1; });
