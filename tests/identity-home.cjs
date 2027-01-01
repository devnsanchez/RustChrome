'use strict';
// DOM-only check against an extracted vendor engine or the isolated Fjord
// bundle. Never start the Rust launcher. No native messaging,
// network, installation, desktop events, screenshots or existing profiles.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('../.cache/node_modules/playwright-core');
const cache = path.resolve(__dirname, '../.cache');
const vendor = path.resolve(process.argv[2] || '');
const stable = ['--fjord','--compat'].includes(process.argv[3]);
const preview = !stable && path.dirname(vendor)===path.resolve(__dirname,'../dist');
if(stable){
  assert.ok(vendor===path.resolve(__dirname,'../dist/RustChrome') ||
    (path.dirname(vendor)===cache && /^rc\d+-extracted$/.test(path.basename(vendor))));
  const worker=fs.readFileSync(path.join(vendor,'extension/worker.js'),'utf8');
  assert.ok(worker.includes("const nativeHost='fr.sillage.browser'"));
  assert.ok(!worker.includes('fr.rustchrome.fjord'));
}else if(preview){
  assert.match(path.basename(vendor),/^RustChrome-Fjord-[a-f0-9]{8}$/);
  const worker=fs.readFileSync(path.join(vendor,'extension/worker.js'),'utf8');
  assert.ok(worker.includes("const nativeHost='fr.rustchrome.fjord'"));
  assert.ok(!worker.includes('fr.sillage.browser'));
}else{
  assert.equal(path.dirname(vendor),cache);
  assert.match(path.basename(vendor),/^bundle-[a-f0-9]{32}$/);
}
const engine = path.join(vendor,'engine',process.argv[3]==='--fjord'?'Fjord':'',
  'Chrome-bin',preview||stable?'RustChrome.exe':'chrome.exe');
assert.equal(fs.realpathSync.native(engine), engine);
const extId = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';

async function check(){
  const root = fs.mkdtempSync(path.join(cache, 'test-fjord-'));
  const ext = path.join(root,'extension');
  const source = preview||stable?path.join(vendor,'extension'):path.resolve(__dirname,'../extension');
  fs.cpSync(source,ext,{recursive:true});
  const manifest = JSON.parse(fs.readFileSync(path.join(ext,'manifest.json')));
  manifest.permissions = manifest.permissions.filter(x=>x!=='nativeMessaging');
  fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest));
  if(!stable)fs.writeFileSync(path.join(ext,'worker.js'),
    'chrome.runtime.onMessage.addListener((m,s,reply)=>{reply({ok:true})});');
  const context = await chromium.launchPersistentContext(path.join(root,'profile'),{
    executablePath:engine,
    headless:true, chromiumSandbox:true, offline:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps',
      '--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND',
      '--lang=fr','--disable-extensions-except='+ext,'--load-extension='+ext,
      '--no-first-run','--disable-background-mode']
  });
  try{
    const page = context.pages()[0], errors = [];
    if(stable){
      for (const type of ['video/mp4; codecs="avc1.42E01E"','audio/mp4; codecs="mp4a.40.2"']) {
        assert.ok(await page.evaluate(mime=>document.createElement('video').canPlayType(mime)
          && MediaSource.isTypeSupported(mime),type), type);
      }
    }
    page.setDefaultTimeout(20000);
    page.on('pageerror',err=>errors.push(err.message));
    const home = 'chrome-extension://'+extId+'/index.html';
    const routes = {menu:'Menu Fjord',customize:'Personnaliser RustChrome',reading:'Liste de lecture',spaces:'Mes espaces'};
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:800});
      await page.goto('chrome://newtab/');
      await page.locator('#current-engine svg').first().waitFor({state:'attached'});
      assert.equal(await page.title(),'Nouvel onglet · RustChrome');
      assert.equal(await page.locator('header, #signin, #profiles, #menu, #customize').count(),0);
      assert.deepEqual(await page.evaluate(async()=>{
        const links=Array.from(document.querySelectorAll('link[rel="icon"]'));
        return Promise.all(links.map(async link=>{
          const img=new Image();
          img.src=link.href;
          await img.decode();
          return [img.naturalWidth,img.naturalHeight];
        }));
      }),[[16,16],[32,32]]);
      assert.deepEqual(await page.locator('link[rel="icon"]').evaluateAll(
        links=>links.map(el=>el.getAttribute('href'))),['compass-16.png','compass-32.png']);
      for (const [hash,title] of Object.entries(routes)) {
        // Check a same-document hash change, then cold navigation for each other panel.
        if (hash!=='menu') await page.goto('about:blank');
        await page.goto((stable?'chrome://newtab/':home)+'#'+hash);
        await page.locator('#panel[open]').waitFor({state:'attached'});
        assert.equal(await page.locator('#panelTitle').innerText(),title);
        if(hash==='menu')assert.deepEqual(await page.locator('.menu-start button').allInnerTexts(),
          ['Mes espaces','Performances','Personnaliser RustChrome']);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        assert.deepEqual(errors,[]);
      }
      console.log('Home and four RustChrome menu destinations verified at '+width+'px');
    }
    if(stable){
      const predicate=w=>w.url()==='chrome-extension://'+extId+'/worker-'+manifest.version+'.js';
      const worker=context.serviceWorkers().find(predicate)||
        await context.waitForEvent('serviceworker',{predicate,timeout:20000});
      assert.deepEqual(await worker.evaluate(()=>[
        typeof chrome.runtime.connectNative,chrome.omnibox.onInputEntered.hasListeners()
      ]),['undefined',true]);
      await page.goto('chrome-extension://'+extId+'/popup.html');
      await page.locator('#navigate button:enabled').waitFor({state:'attached'});
      assert.equal(await page.locator('#profile #compass').isVisible(),true);
      assert.equal(await page.locator('#profile #initial').isHidden(),true);
      assert.deepEqual(await page.locator('#quick button').evaluateAll(buttons=>buttons.map(b=>b.title)),
        ['Favoris','Liste de lecture','Historique','Téléchargements','Extensions']);
      assert.deepEqual(await page.locator('#shortcuts button').allInnerTexts(),
        ['Mes espaces','Personnaliser RustChrome']);
      assert.equal(await page.locator('#browser button').count(),2);
      assert.equal(await page.locator('#windows button').count(),2);
      assert.deepEqual(await page.locator('#groups button').evaluateAll(buttons=>
        buttons.map(b=>document.getElementById(b.getAttribute('aria-controls'))?.hidden)),[true,true,true]);
      for(const width of [320,375,436]){
        await page.setViewportSize({width,height:600});
        const fit=await page.evaluate(()=>{
          const actions=document.getElementById('actions');
          return document.documentElement.scrollWidth<=innerWidth &&
            document.body.scrollHeight<=600 && actions.scrollHeight<=actions.clientHeight &&
            actions.scrollWidth<=actions.clientWidth;
        });
        assert.ok(fit,'Fjord menu overflow at '+width+'px');
      }
      assert.deepEqual(errors,[]);
      console.log('Fjord toolbar menu and omnibox listeners verified without native messaging');
    }
  }finally{
    await context.close();
  }
}
check().catch(error=>{console.error(error.message);process.exitCode=1});
