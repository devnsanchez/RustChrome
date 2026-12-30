'use strict';
// DOM-only check against an extracted test engine. No native messaging,
// network, installation, desktop events, screenshots or existing profiles.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('../.cache/node_modules/playwright-core');
const cache = path.resolve(__dirname, '../.cache');
const vendor = path.resolve(process.argv[2] || '');
assert.equal(path.dirname(vendor),cache);
assert.match(path.basename(vendor),/^bundle-[a-f0-9]{32}$/);
const extId = 'gdgfboeebmbhjbnalhbmfbnalfjmmojl';

async function check(){
  const root = fs.mkdtempSync(path.join(cache, 'test-fjord-'));
  const ext = path.join(root,'extension');
  fs.cpSync(path.resolve(__dirname, '../extension'),ext,{recursive:true});
  const manifest = JSON.parse(fs.readFileSync(path.join(ext,'manifest.json')));
  manifest.permissions = manifest.permissions.filter(x=>x!=='nativeMessaging');
  fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest));
  fs.writeFileSync(path.join(ext,'worker.js'),
    'chrome.runtime.onMessage.addListener((m,s,reply)=>{reply({ok:true})});');
  const context = await chromium.launchPersistentContext(path.join(root,'profile'),{
    executablePath:path.join(vendor,'engine/Chrome-bin/chrome.exe'),
    headless:true, chromiumSandbox:true, offline:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps',
      '--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND',
      '--lang=fr','--disable-extensions-except='+ext,'--load-extension='+ext,
      '--no-first-run','--disable-background-mode']
  });
  try{
    const page = context.pages()[0], errors = [];
    page.setDefaultTimeout(20000);
    page.on('pageerror',err=>errors.push(err.message));
    const home = 'chrome-extension://'+extId+'/index.html';
    const routes = {menu:'RustChrome',customize:'Personnaliser',reading:'Liste de lecture',spaces:'Mes espaces'};
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:800});
      await page.goto('chrome://newtab/');
      await page.locator('#current-engine svg').first().waitFor({state:'attached'});
      assert.equal(await page.title(),'Nouvel onglet · RustChrome');
      assert.equal(await page.locator('#signin').isHidden(),true);
      assert.deepEqual(await page.locator('link[rel="icon"]').evaluateAll(
        links=>links.map(el=>el.getAttribute('href'))),['compass-16.png','compass-32.png']);
      for (const [hash,title] of Object.entries(routes)) {
        // Check a same-document hash change, then cold navigation for each other panel.
        if (hash!=='menu') await page.goto('about:blank');
        await page.goto(home+'#'+hash);
        await page.locator('#panel[open]').waitFor({state:'attached'});
        assert.equal(await page.locator('#panelTitle').innerText(),title);
        if(hash==='menu')assert.deepEqual(await page.locator('.menu-start button').allInnerTexts(),
          ['Mes espaces','Liste de lecture','Personnaliser']);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        assert.deepEqual(errors,[]);
      }
      console.log('Home and four RustChrome menu destinations verified at '+width+'px');
    }
  }finally{
    await context.close();
  }
}
check().catch(error=>{console.error(error.message);process.exitCode=1});
