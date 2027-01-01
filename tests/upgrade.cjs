// An in-place update in an empty test directory, separate from the user's profiles.
const {chromium}=require('../.cache/node_modules/playwright-core');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const work=fs.mkdtempSync(path.resolve('.cache/upgrade-'));
const profile=path.join(work,'Profile'),ext=path.join(work,'extension');
const before=path.resolve(process.argv[2]),after=path.resolve(process.argv[3]||'dist/RustChrome');
const sample='https://example.com/upgrade-qa';
async function session(bundle,version,check){
 fs.cpSync(path.join(bundle,'extension'),ext,{recursive:true});
 // Both bundles use the same pinned Chromium version. Use the dev engine so
 // a downloaded dictionary cannot modify a verified installer payload.
 const b=await chromium.launchPersistentContext(profile,{
    executablePath:path.resolve('dist/RustChrome/engine/Chrome-bin/RustChrome.exe'),headless:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],chromiumSandbox:true,
    args:['--load-extension='+ext,'--lang=fr','--no-first-run']
 });
 try{
   const page=b.pages()[0];await page.goto('chrome://newtab/');await page.locator('#query').waitFor({timeout:5000});
   assert.equal(await page.evaluate(()=>chrome.runtime.getManifest().version_name),version);
   await check(page);
 } finally {await b.close()}
}
async function run(){
 const uuid=crypto.randomUUID();
 await session(before,'0.4.2',async p=>{
   await p.evaluate(async ({uuid,sample})=>{
     await chrome.bookmarks.create({url:sample,title:'Témoin'});
     await chrome.storage.local.set({sillageId:uuid,preferences:{engine:'Qwant',wallpaper:'nuit'},syncOptions:{automatic:false,selected:['tabs','bookmarks'],primary:'',paired:false}});
   },{uuid,sample});
 });
 await session(after,'1.0.7',async p=>{
   const state=await p.evaluate(async sample=>{
      const local=await chrome.storage.local.get(['sillageId','preferences','syncOptions']);
      const saved=await chrome.bookmarks.search({url:sample});
      return {...local,retained:saved[0].title,permissions:await chrome.permissions.contains({permissions:['activeTab','scripting','tabGroups','readingList','contextMenus']})}
   },sample);
   assert.equal(state.sillageId,uuid);
   assert.equal(state.preferences.engine,'Qwant');
   assert.equal(state.retained,'Témoin');assert.equal(state.permissions,true);
   assert.deepEqual(state.syncOptions.selected,['tabs','bookmarks']);assert.equal(state.syncOptions.automatic,false);
   await p.goto('chrome://newtab/#reading');await p.getByText('Hors ligne · 0').waitFor({timeout:4500});
 });
 console.log('Migration 0.4.2 vers 1.0.7 vérifiée sur un profil fictif. Identité, favoris, préférences, autorisations, sélection et nouvel outil OK.');
}
run().catch(e=>{console.error(e);process.exitCode=1});
