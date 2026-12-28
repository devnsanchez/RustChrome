// node tests/password-import.cjs [dist/RustChrome]
// Real extension, no nativeMessaging permission. Only synthetic counts cross
// the mock transport. No credentials, account access, network or file dialog.
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {chromium} = require('../.cache/node_modules/playwright-core');

function transport() {
  globalThis.calls = [];
  chrome.runtime.sendNativeMessage = async (name,msg) => {
    if (name!=='fr.sillage.browser' || msg.op!=='passwordImport') return {ok:false,error:'Opération imprévue'};
    calls.push(Object.keys(msg).sort());
    if (calls.length===1) return {ok:true,data:{cancelled:true}};
    if (calls.length===2) return {ok:false,error:'Erreur simulée DÉTAIL_À_MASQUER'};
    if (calls.length===3) return {ok:true,data:{cancelled:false,imported:'DÉTAIL_À_MASQUER'}};
    return {ok:true,data:{cancelled:false,total:8,imported:3,duplicates:2,ignored:1,conflicts:2}};
  };
}

const base = path.resolve(process.argv[2]||path.join(__dirname,'..'));
const temp = fs.mkdtempSync(path.join(__dirname,'.password-import-'));
async function run(){
  const ext = path.join(temp,'extension');
  fs.cpSync(path.join(base,'extension'),ext,{recursive:true});
  const file = path.join(ext,'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file,'utf8'));
  manifest.permissions = manifest.permissions.filter(p=>p!=='nativeMessaging');
  fs.writeFileSync(file,JSON.stringify(manifest));
  fs.writeFileSync(path.join(ext,'fixture.js'),'('+transport.toString()+')();');
  const sw = path.join(ext,manifest.background.service_worker);
  fs.writeFileSync(sw,"import './fixture.js';\n"+fs.readFileSync(sw,'utf8'));
  const browser = await chromium.launchPersistentContext(path.join(temp,'browser'),{
    executablePath:path.join(base,'engine/Chrome-bin/RustChrome.exe'),headless:true,chromiumSandbox:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--load-extension='+ext,'--lang=fr','--no-first-run','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
    viewport:{width:1200,height:840}
  });
  try {
    const page=browser.pages()[0], errors=[], outbound=[];
    page.setDefaultTimeout(7500);
    page.on('pageerror',err=>errors.push(err.name));
    await browser.route(/^https?:\/\//,r=>{outbound.push('tentative');return r.abort()});
    await page.goto('chrome://newtab/');
    await page.locator('#query').waitFor();
    await page.evaluate(async()=>{
      window.links=[];
      chrome.tabs.create=async({url})=>{links.push(url)};
      const {migrate}=await import(chrome.runtime.getURL('migrate.js'));
      migrate();
    });
    const button = name=>page.getByRole('button',{name,exact:true});
    await button('Importer des mots de passe').click();
    const choose = button('Choisir mon fichier CSV');
    await choose.waitFor();
    const isWorker = w=>w.url().endsWith('/'+manifest.background.service_worker);
    const worker = browser.serviceWorkers().find(isWorker)||
      await browser.waitForEvent('serviceworker',{predicate:isWorker,timeout:6000});
    assert.equal(await page.locator('#content input').count(),0);
    assert.deepEqual(await worker.evaluate(()=>calls),[]);
    await button('Ouvrir le gestionnaire Google').click();
    await button('Aide Google pour l’export').click();
    assert.deepEqual(await page.evaluate(()=>links),[
      'https://passwords.google.com/options','https://support.google.com/chrome/answer/13068232?hl=fr'
    ]);
    await choose.click();
    await page.getByText('Import annulé.',{exact:false}).waitFor();
    for(let i=0;i<2;i++){
      await choose.click();
      await page.getByText('Import impossible.',{exact:false}).waitFor();
      assert.ok(!(await page.locator('#content').innerText()).includes('DÉTAIL_À_MASQUER'));
    }
    await choose.click();
    await page.getByText('Import terminé',{exact:true}).waitFor();
    assert.deepEqual(await page.locator('#content [role=status] strong').allTextContents(),['8','3','2','2','1']);
    await page.getByText('Vérifiez votre coffre',{exact:false}).waitFor();
    assert.deepEqual(await worker.evaluate(()=>calls),Array(4).fill(['op','profile']));
    await page.setViewportSize({width:400,height:700});
    assert.ok(await page.locator('#content').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    assert.deepEqual(outbound,[]);
    console.log('OK · Import CSV, annulation, erreurs masquées, compteurs, rappel de suppression et liens simulés.');
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  const resolved=fs.realpathSync(temp);
  if(path.dirname(resolved)===fs.realpathSync(__dirname)&&path.basename(resolved).startsWith('.password-import-')){
    fs.rmSync(resolved,{recursive:true,maxRetries:5,retryDelay:200});
  }
});
