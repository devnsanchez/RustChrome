// node tests/accounts.cjs [dist/RustChrome] [--offline]
// Two disposable Chromium profiles. Google setup stays in the profile. Microsoft website remains available.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('../.cache/node_modules/playwright-core');
const args=process.argv.slice(2);
const base=path.resolve(args.find(arg=>!arg.startsWith('--'))||'.');
const offline=args.includes('--offline');
const signIns=[
 ['Google','https://accounts.google.com/','input#identifierId, input[name="identifier"], input[type="email"]'],
 ['Microsoft','https://login.live.com/','input[name="loginfmt"], input[type="email"]']
];
const destinations=[
 ['Gmail','https://mail.google.com/'],['Drive','https://drive.google.com/'],['Agenda','https://calendar.google.com/'],
 ['Gérer mon compte Google','https://myaccount.google.com/'],
 ['Outlook','https://outlook.live.com/'],['OneDrive','https://onedrive.live.com/'],['Microsoft 365','https://www.microsoft365.com/'],
 ['Gérer mon compte Microsoft','https://account.microsoft.com/']
];

async function testProfile(index){
 const context=await chromium.launchPersistentContext('',{
   executablePath:path.join(base,'engine/Chrome-bin/RustChrome.exe'),headless:true,chromiumSandbox:true,
   ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
   args:['--load-extension='+path.join(base,'extension'),'--lang=fr','--no-first-run','--disable-background-networking',
     ...(offline?['--host-resolver-rules=MAP * ~NOTFOUND']:[])],
   viewport:{width:1280,height:850},locale:'fr-FR',colorScheme:index?'dark':'light'
 });
 try{
   const page=context.pages()[0],blocked=[];
   page.setDefaultTimeout(7500);
   let loginOrigin=null;
   await context.route(/^https?:\/\//,route=>{
     const request=route.request(),url=new URL(request.url());
     if(loginOrigin&&url.protocol==='https:'){
       if(!request.isNavigationRequest()||url.origin===loginOrigin)return route.continue();
       if(request.frame().parentFrame())return route.abort();
     }
     blocked.push(url.origin);return route.abort();
   });
   await page.goto('chrome://newtab/');await page.locator('#query').waitFor();
   // A chrome.tabs.create navigation can start before Playwright attaches to the
   // new tab. Intercept the API locally until the two exact login URLs are verified.
   const windowId=await page.evaluate(async()=>{
     window.testOpens=[];
     const original=chrome.tabs.create;
     chrome.tabs.create=async options=>{window.testOpens.push(options)};
     window.restoreTabs=()=>{chrome.tabs.create=original};
     // Keep the test independent of any installed Windows synchronization host.
     chrome.runtime.sendMessage=async msg=>msg.op==='status'?{data:{configured:false,connected:false}}:{error:'Liaison native désactivée pour ce test'};
     return (await chrome.tabs.getCurrent()).windowId;
   });
   assert.equal(await page.locator('#signin').count(),0);
   // Keep the mock transport in this document when following a Fjord route.
   const openProfiles=async()=>{
     await page.evaluate(()=>{location.hash=''});
     await page.evaluate(()=>{location.hash='#profiles'});
     await page.waitForFunction(()=>document.querySelector('.web-accounts select:enabled'));
   };
   await openProfiles();
   const accounts=page.getByRole('region',{name:'Comptes web'});
   const preference=accounts.getByRole('combobox',{name:'Raccourci du menu Fjord'});
   const button=name=>accounts.getByRole('button',{name,exact:true});
   const provider=()=>page.evaluate(async()=>(await import(chrome.runtime.getURL('accounts.js'))).preferredAccount());
   await page.waitForFunction(()=>document.querySelector('.web-accounts select:enabled')&&document.querySelector('#accounts-style')?.sheet);
   assert.equal(await provider(),'none','Le raccourci de compte est facultatif');
   assert.equal(await preference.inputValue(),'none');
   assert.equal(await accounts.locator('form,input,textarea,iframe').count(),0);
   assert.deepEqual(await accounts.locator('.account-login').allInnerTexts(),['Se connecter à Google','Se connecter à Microsoft']);
   assert.equal(await accounts.locator('.account-login.primary').count(),0);
   for(const width of [320,390,1280]){
     await page.setViewportSize({width,height:800});
     assert.ok(await accounts.evaluate(section=>section.scrollWidth<=section.clientWidth),'Débordement du panneau à '+width+' px');
   }
   await preference.selectOption('microsoft');
   await page.waitForFunction(()=>document.querySelector('.web-accounts select:enabled'));
   assert.equal(await provider(),'microsoft');
   await page.click('#close');
   assert.equal(await page.locator('#signin').count(),0);
   await openProfiles();
   assert.equal(await preference.inputValue(),'microsoft');
   assert.equal(await accounts.locator('.account-login.primary').innerText(),'Se connecter à Microsoft');
   assert.equal(await page.evaluate(async()=>{
     const {signIn}=await import(chrome.runtime.getURL('accounts.js'));
     try{await signIn('https://invalid.example/');return false}catch{return true}
   }),true);
   assert.deepEqual(blocked,[],'Aucune requête avant un choix explicite');
   assert.equal(await page.evaluate(()=>window.testOpens.length),0);
   assert.equal(context.pages().length,1,'Aucun onglet ouvert automatiquement');

   async function checkButton(control,url){
     await control.click();
     await page.waitForFunction(()=>window.testOpens.length);
     assert.deepEqual(await page.evaluate(()=>window.testOpens.splice(0)),[{url,active:true,windowId}]);
   }
   if(!index){
     for(const [name,url] of destinations)await checkButton(button(name),url);
     console.log('Huit boutons de services et de gestion validés sans accès aux comptes.');
   }
   const [providerName,url,selector]=signIns[index],label='Se connecter à '+providerName;
   if(!index){
    await button(label).click();
    await page.getByRole('button',{name:'Importer le fichier JSON Google'}).waitFor();
    assert.equal(await page.evaluate(()=>window.testOpens.length),0);
    assert.equal(context.pages().length,1);
   }else await checkButton(button(label),url);
   await page.click('#close');
   await openProfiles();
   await checkButton(button('Se connecter à Microsoft'),signIns[1][1]);
   if(!offline&&index){
     loginOrigin=new URL(url).origin;
     await page.evaluate(()=>window.restoreTabs());
     const [opened]=await Promise.all([context.waitForEvent('page',{timeout:10000}),button(label).click()]);
     try{
       await opened.waitForURL(u=>u.origin===loginOrigin,{waitUntil:'domcontentloaded',timeout:20000});
       await opened.locator(selector).first().waitFor({state:'visible',timeout:15000});
       assert.equal(new URL(opened.url()).origin,loginOrigin);
       console.log('Formulaire public visible sur '+loginOrigin+' · aucune saisie');
     }finally{await opened.close()}
   }
   assert.deepEqual(blocked,[],'Destination externe inattendue');
   assert.equal(await provider(),'microsoft','L’ouverture du site ne doit pas changer la préférence');
   assert.equal(context.pages().length,1);
 }finally{await context.close()}
}

(async()=>{
 for(let i=0;i<signIns.length;i++)await testProfile(i);
 console.log('Deux profils vides, préférence du menu Fjord, consentement et mise en page validés.'+(offline?' Ouverture des sites simulée hors ligne.':''));
})().catch(error=>{
 // Do not log session-bearing query strings or provider response bodies.
 console.error(error.name,String(error.message).split('\n')[0].replace(/\?\S+/g,' [paramètres omis]'));
 process.exitCode=1;
});
