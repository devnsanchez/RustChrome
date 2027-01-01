// node tests/profiles.cjs [dist/RustChrome]
// Extension et interface réelles, navigateur temporaire, sélecteur natif simulé.
// L'extension de test ne possède pas la permission nativeMessaging.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {chromium} = require('../.cache/node_modules/playwright-core');

const base = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.mkdtempSync(path.join(__dirname, '.profiles-fixture-'));
const ext = path.join(tmp, 'extension');

// Ce code s'exécute dans le service worker, avant son premier appel natif.
function fakeHost(directories) {
  const states = {
    google: {configured:false, connected:false},
    microsoft: {configured:false, connected:false},
    folder: {configured:true, connected:false},
    folder2: {configured:true, connected:false}
  };
  const syncs = [], disconnected = [];
  globalThis.fixture = {states, syncs, disconnected};
  chrome.runtime.sendNativeMessage = async (host, cmd) => {
    const {op, provider, profile} = cmd;
    if(op==='accounts' && host==='fr.sillage.browser' && profile)return {ok:true,data:structuredClone(states)};
    if (host !== 'fr.sillage.browser' || !profile || !states[provider]) throw Error('Appel natif inattendu');
    const status = states[provider];
    switch (op) {
      case 'status': break;
      case 'connect': {
        const needsKey = provider === 'folder2';
        Object.assign(status, directories[provider], {connected:true, needsKey, hasKey:!needsKey});
        break;
      }
      case 'restore':
        if (!status.needsKey || !cmd.key) throw Error('Import inattendu');
        Object.assign(status, {needsKey:false, hasKey:true});
        break;
      case 'sync':
        syncs.push(cmd);
        return {ok:true, data:{
          tabs:[{url:'https://example.com/' + provider, title:provider}],
          history:[{url:'https://example.com/ignored'}]
        }};
      case 'disconnect':
        disconnected.push(provider);
        states[provider] = {configured:true, connected:false};
        return {ok:true, data:{}};
      default: throw Error('Action inattendue ' + op);
    }
    return {ok:true, data:{...status}};
  };
  // Chromium masque normalement la navigation privée à cette extension.
  // Injecter explicitement un onglet privé éprouve aussi le filtre défensif.
  const query = chrome.tabs.query.bind(chrome.tabs);
  chrome.tabs.query = async options => {
    const list = await query(options);
    if (!Object.keys(options).length) list.push(
      {url:'https://example.com/private', incognito:true},
      {url:'https://example.com/return?code=fixture', incognito:false}
    );
    return list;
  };
}

async function run() {
  const directories = {};
  for (const [provider, name] of [['folder','Personnel'], ['folder2','Travail']]) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    directories[provider] = {
      folderName:path.basename(dir), binding:createHash('sha256').update(fs.realpathSync(dir)).digest('hex')
    };
  }
  fs.cpSync(path.join(base, 'extension'), ext, {recursive:true});
  const manifestFile = path.join(ext, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.permissions = manifest.permissions.filter(p => p !== 'nativeMessaging');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(path.join(ext, 'fixture.js'), '(' + fakeHost.toString() + ')(' + JSON.stringify(directories) + ');');
  const workerFile = path.join(ext, manifest.background.service_worker);
  fs.writeFileSync(workerFile, "import './fixture.js';\n" + fs.readFileSync(workerFile, 'utf8'));
  const id = createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)
    .replace(/./g,x=>String.fromCharCode(parseInt(x,16)+97));
  const origin = 'chrome-extension://' + id + '/';
  const context = await chromium.launchPersistentContext(path.join(tmp,'Browser'), {
    executablePath:path.join(base,'engine/Chrome-bin/RustChrome.exe'), headless:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
    chromiumSandbox:true, viewport:{width:1250,height:840},
    args:['--load-extension='+ext,'--lang=fr','--no-first-run']
  });
  try {
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url === 'https://example.com/public') return route.fulfill({contentType:'text/html',body:'<title>Public</title>'});
      if (/^https?:/.test(url)) return route.abort();
      return route.continue();
    });
    const page = context.pages()[0], errors = [];
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.message));
    const isWorker = sw => sw.url().startsWith(origin);
    const worker = context.serviceWorkers().find(isWorker) || await context.waitForEvent('serviceworker',{predicate:isWorker,timeout:6000});
    await page.goto(origin+'index.html');
    const publicPage = await context.newPage();
    await publicPage.goto('https://example.com/public');
    await page.bringToFront();
    const button = (name, scope = page) => scope.getByRole('button',{name,exact:true});
    const check = name => page.getByRole('checkbox',{name,exact:true});
    const folder = n => page.locator('#content .box').filter({hasText:'Dossier '+n});
    const sync = button('Synchroniser maintenant');
    const auto = check('Synchronisation automatique');
    const pair = button('Associer mes profils');
    const read = key => page.evaluate(async k => (await chrome.storage.local.get(k))[k], key);
    const trySync = () => page.evaluate(() => chrome.runtime.sendMessage({op:'synchronize'}));
    const syncs = () => worker.evaluate(() => fixture.syncs);
    const confirm = async (control, action) => {
      await control.click();
      assert.equal(await page.locator('#ask[open] #ok').innerText(), action);
      await page.click('#ok');
    };
    const reset = async (primary, paired = false) => {
      await sync.waitFor();
      const bindings = {};
      for (const id of paired ? ['folder','folder2'] : primary ? [primary] : []) bindings[id] = directories[id].binding;
      assert.deepEqual(await read('syncOptions'), {primary,paired,bindings,selected:[],automatic:false});
      assert.equal(await page.locator('#content input:checked').count(),0);
      assert.ok(await sync.isDisabled() && await auto.isDisabled());
      assert.equal(await read('remoteTabs'), undefined);
    };

    await page.goto(origin+'index.html#profiles');
    await button('Choisir',folder(1)).click();
    await folder(1).getByText('Actif').waitFor();
    await reset('folder');
    await check('Historique').check();
    await confirm(auto,'Activer');
    await page.waitForFunction(async () => (await chrome.storage.local.get('syncOptions')).syncOptions.automatic);
    await button('Choisir',folder(2)).click();
    await folder(2).getByText('Clé requise').waitFor();
    await reset('folder2');
    assert.equal(await pair.count(),0);
    await check('Onglets ouverts').check();
    assert.ok(await sync.isDisabled() && await auto.isDisabled());
    assert.match((await trySync()).error, /clés/);
    assert.deepEqual(await syncs(),[]);
    await button('Importer une clé',folder(2)).click();
    await page.locator('#fields input').fill('simulation-sans-cle');
    await page.click('#ok');
    await pair.waitFor();
    await reset('folder2');
    console.log('OK · Deux dossiers, changement de source, blocage sans clé et import simulé.');

    await check('Favoris').check();
    await confirm(auto,'Activer');
    await page.waitForFunction(async () => (await chrome.storage.local.get('syncOptions')).syncOptions.automatic);
    await confirm(pair,'Associer');
    const unpair = button('Dissocier mes profils');
    await unpair.waitFor();
    await reset('folder2',true);
    await check('Onglets ouverts').check();
    await check('Paramètres').check();
    await confirm(auto,'Activer');
    await page.waitForFunction(async () => (await chrome.storage.local.get('syncOptions')).syncOptions.automatic);
    await worker.evaluate(() => {fixture.states.folder.binding = 'changed'});
    assert.match((await trySync()).error,/dossier a changé/);
    await worker.evaluate(binding => {fixture.states.folder.binding = binding},directories.folder.binding);
    await worker.evaluate(() => {fixture.states.folder.needsKey = true});
    assert.match((await trySync()).error,/clés/);
    await worker.evaluate(() => {fixture.states.folder.needsKey = false});
    assert.deepEqual(await syncs(), []);

    await sync.click();
    const summary = await page.locator('#ask[open] #context').innerText();
    for (const text of ['Personnel','Travail','Paramètres','Onglets ouverts']) assert.ok(summary.includes(text));
    assert.doesNotMatch(summary,/Historique|Favoris/);
    await page.click('#ok');
    await page.getByText('Synchronisation terminée.',{exact:true}).waitFor();
    const calls = await syncs();
    assert.deepEqual(calls.map(c => c.provider),['folder','folder2']);
    for (const call of calls) {
      assert.equal(call.binding,directories[call.provider].binding);
      assert.equal(call.profile,await read('sillageId'));
      assert.deepEqual(call.categories.sort(),['settings','tabs']);
      assert.deepEqual(Object.keys(call.data).sort(),['settings','tabs']);
      assert.deepEqual(call.data.tabs,[{title:'Public',url:'https://example.com/public'}]);
      assert.ok((await read('lastSync_' + call.provider)).when > 0);
    }
    assert.deepEqual((await read('remoteTabs')).map(tab => tab.title),['folder','folder2']);
    assert.deepEqual(await page.evaluate(() => chrome.history.search({text:'example.com/ignored'})),[]);
    console.log('OK · Association sélective, contrôle des deux dossiers, deux échanges, exclusion du privé et des URL de retour.');

    // Une clé manquante bloque le transfert sans empêcher de dissocier.
    await worker.evaluate(() => {fixture.states.folder.needsKey = true});
    await page.click('#close');
    await page.reload();
    await folder(1).getByText('Clé requise').waitFor();
    assert.ok(await sync.isDisabled() && await auto.isDisabled());
    await confirm(unpair,'Dissocier');
    await folder(2).getByText('Actif').waitFor();
    await reset('folder2');
    assert.equal(await pair.count(),0);
    // La suppression de la liaison inactive conserve le dossier actif,
    // mais oblige à choisir à nouveau les catégories et l'automatisation.
    await check('Historique').check();
    await confirm(auto,'Activer');
    await page.waitForFunction(async () => (await chrome.storage.local.get('syncOptions')).syncOptions.automatic);
    await confirm(button('Déconnecter',folder(1)),'Déconnecter');
    await button('Choisir',folder(1)).waitFor();
    await reset('folder2');
    await folder(2).getByText('Actif').waitFor();
    assert.equal(await read('lastSync_folder'),undefined);
    assert.ok(await read('lastSync_folder2'));
    await confirm(button('Déconnecter',folder(2)),'Déconnecter');
    await button('Choisir',folder(2)).waitFor();
    await reset('');
    assert.equal(await read('lastSync_folder2'),undefined);
    assert.deepEqual(await worker.evaluate(() => fixture.disconnected),['folder','folder2']);
    assert.equal((await syncs()).length,2);
    assert.deepEqual(errors,[]);
    console.log('OK · Dissociation sans clé, conservation du dossier actif, réinitialisation des choix et déconnexion.');
  } finally { await context.close() }
}
run().catch(e => {console.error(e);process.exitCode=1}).finally(() => {
  const resolved = fs.realpathSync(tmp);
  if (path.dirname(resolved) === fs.realpathSync(__dirname) && path.basename(resolved).startsWith('.profiles-fixture-')) {
    fs.rmSync(resolved,{recursive:true,maxRetries:5,retryDelay:200});
  }
});
