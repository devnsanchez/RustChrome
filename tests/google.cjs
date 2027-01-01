// Isolated Chromium. The native port and OAuth issuer are simulated, and
// the temporary copy has neither nativeMessaging permission nor network access.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../.cache/node_modules/playwright-core');
const bundle=path.resolve(process.argv[2]||'.');
function fixture(){
 const state={google:{connected:false,configured:false},microsoft:{},folder:{},folder2:{}};
 const log=[];
 const mock=globalThis.fixture={state,log,mode:'normal'};
 chrome.runtime.sendNativeMessage=async(_,cmd)=>{
  log.push(cmd);
  const g=state.google;
  switch(cmd.op){
   case 'accounts':return {ok:true,data:structuredClone(state)};
   case 'importGoogleClient':g.configured=true;break;
   case 'status':break;
   case 'disconnect':state.google={configured:true,connected:false};break;
   case 'sync':return {ok:true,data:{bookmarks:[{path:[],title:'Essai',url:'https://example.org/bookmark'}],tabs:[{url:'https://example.org/tab',title:'Un test'}]}};
   default:throw Error('Commande inattendue '+cmd.op);
  }
  return {ok:true,data:{...state.google}};
 };
 chrome.tabs.create=async arg=>{mock.launch=arg;return {id:999999}};
 chrome.runtime.connectNative=host=>{
   let listen;
   return {
    disconnect(){},onDisconnect:{addListener(){}},
    onMessage:{addListener(f){listen=f}},
    async postMessage(cmd){
     log.push(cmd);
     if(cmd.op==='cancel')return;
     const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
     if(mock.mode==='wrong')url.hostname='untrusted.invalid';
     url.searchParams.set('redirect_uri','http://127.0.0.1:12345/');
     url.searchParams.set('code_challenge_method','S256');
     await listen({event:'openOAuth',url:url.href});
     if(mock.mode!=='normal')return;
     Object.assign(state.google,{connected:true,email:'camille@example.invalid',emailVerified:true,binding:'subject-1',hasKey:true});
     await listen({ok:true,data:{...state.google}});
    }
   };
 };
}
(async()=>{
 const tmp=fs.mkdtempSync(path.resolve('.cache/qa-google-')),ext=path.join(tmp,'extension');
 fs.cpSync(path.join(bundle,'extension'),ext,{recursive:true});
 const manifest=path.join(ext,'manifest.json'),m=JSON.parse(fs.readFileSync(manifest));
 m.permissions=m.permissions.filter(p=>p!=='nativeMessaging');fs.writeFileSync(manifest,JSON.stringify(m));
 fs.writeFileSync(path.join(ext,'test.js'),'('+fixture.toString()+')();');
 const worker=path.join(ext,m.background.service_worker);
 fs.writeFileSync(worker,"import './test.js';\n"+fs.readFileSync(worker,'utf8'));
 const ctx=await chromium.launchPersistentContext('',{executablePath:path.join(bundle,'engine/Chrome-bin/RustChrome.exe'),
  headless:true,chromiumSandbox:true,viewport:{width:1366,height:840},colorScheme:'light',
  ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
  args:['--load-extension='+ext,'--lang=fr','--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']});
 try{
  await ctx.route(/^https?:/,r=>r.abort());
  const p=ctx.pages()[0],errors=[];
  p.setDefaultTimeout(5200);p.on('pageerror',e=>errors.push(e.message));
  const check=w=>w.url()==='chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/'+m.background.service_worker;
  const sw=ctx.serviceWorkers().find(check)||await ctx.waitForEvent('serviceworker',{predicate:check,timeout:5000});
  await p.goto('chrome://newtab/');
  await p.evaluate(()=>chrome.storage.local.set({preferredAccount:'google'}));
  const btn=name=>p.getByRole('button',{name,exact:true});
  const read=k=>p.evaluate(async k=>(await chrome.storage.local.get(k))[k],k);
  await p.goto('chrome://newtab/#google');
  await btn('Importer le fichier JSON Google').waitFor();
  await p.waitForTimeout(300);await p.screenshot({path:'.cache/Google.png'});
  await btn('Importer le fichier JSON Google').click();
  await sw.evaluate(()=>fixture.mode='wrong');await btn('Se connecter avec Google').click();
  await p.getByText('Impossible d’ouvrir l’autorisation officielle dans ce profil.').waitFor();
  assert.equal(await sw.evaluate(()=>fixture.launch),undefined);
  await btn('Réessayer').click();await sw.evaluate(()=>fixture.mode='cancel');
  await btn('Se connecter avec Google').click();await btn('Annuler').click();
  await p.getByText('Connexion annulée.').waitFor();
  await btn('Réessayer').click();await sw.evaluate(()=>fixture.mode='normal');
  await btn('Se connecter avec Google').click();
  await p.locator('.verified-email').waitFor();
  assert.equal(await p.locator('.verified-email').textContent(),'camille@example.invalid');
  assert.equal(await p.locator('#signin').count(),0);
  assert.equal(await p.evaluate(async()=>(await chrome.storage.session.get('googleEmail')).googleEmail),'camille@example.invalid');
  assert.ok(await sw.evaluate(()=>fixture.launch.active&&fixture.launch.windowId>0&&fixture.launch.openerTabId>0));
  assert.deepEqual(await read('syncOptions'),{primary:'google',paired:false,automatic:false,selected:[],bindings:{google:'subject-1'}});
  assert.equal((await p.evaluate(async()=>JSON.stringify(await chrome.storage.local.get(null)))).includes('camille@'),false);
  await p.waitForTimeout(260);await p.screenshot({path:'.cache/Google-test.png'});
  await btn('Choisir les données à synchroniser').click();
  for(const name of ['Favoris','Mots de passe','Onglets ouverts'])await p.getByRole('checkbox',{name,exact:true}).check();
  await btn('Synchroniser maintenant').click();
  assert.match(await p.locator('#context').textContent(),/camille@example.invalid/);
  await p.click('#ok');await p.getByText('Synchronisation terminée.').waitFor();
  const cmd=await sw.evaluate(()=>fixture.log.find(v=>v.op==='sync'));
  assert.equal(cmd.binding,'subject-1');assert.deepEqual(cmd.categories.sort(),['bookmarks','passwords','tabs']);
  assert.ok(!('passwords' in cmd.data));
  assert.equal((await read('remoteTabs'))[0].url,'https://example.org/tab');
  assert.ok(await p.evaluate(async()=> (await chrome.bookmarks.search({url:'https://example.org/bookmark'})).length));
  await sw.evaluate(()=>fixture.state.google.binding='other');
  const stale=await p.evaluate(()=>chrome.runtime.sendMessage({op:'synchronize'}));assert.match(stale.error,/compte Google a changé/);
  await sw.evaluate(()=>fixture.state.google.binding='subject-1');
  await p.goto('chrome://newtab/');await p.goto('chrome://newtab/#google');await btn('Déconnecter Google').click();await p.click('#ok');
  await btn('Se connecter avec Google').waitFor();
  assert.equal(await read('remoteTabs'),undefined);assert.equal((await read('syncOptions')).primary,'');
  assert.equal(await p.evaluate(async()=>(await chrome.storage.session.get('googleEmail')).googleEmail),'');
  assert.deepEqual(errors,[]);
  console.log('Google simulé · configuration, refus de domaine, annulation, identité, 3 catégories, changement de compte, déconnexion validés.');
 }finally{await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
