// Opt-in smoke test for an installed Sillage with a registered Google desktop client.
// Launch a disposable, signed-out Chromium profile, invoke Sillage and stop at
// the provider's first page. Never sign in, store URLs, or take screenshots.
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('../.cache/node_modules/playwright-core');
const root=require('./installed.cjs');
let stage='démarrage isolé';
(async()=>{
 if(!process.argv.includes('--online'))throw Error();
 const ctx=await chromium.launchPersistentContext('',{
  executablePath:path.join(root,'engine/Chrome-bin/RustChrome.exe'),
  headless:true,chromiumSandbox:true,locale:'fr-FR',
  ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
  args:['--load-extension='+path.join(root,'extension'),'--lang=fr','--no-first-run','--disable-background-mode','--process-per-site','--renderer-process-limit=4']
 });
 try{
  const home=ctx.pages()[0];home.setDefaultTimeout(7500);
  await home.goto('chrome://newtab/');
  await home.evaluate(()=>chrome.storage.local.set({preferredAccount:'google'}));
  await home.goto('chrome://newtab/#google');
  const connect=home.getByRole('button',{name:'Se connecter avec Google',exact:true});
  await connect.waitFor();
  stage='liaison native et client de bureau';
  const status=async()=>home.evaluate(async()=>{
    const result=await chrome.runtime.sendMessage({op:'status',provider:'google'});
    const {configured,customClient,connected}=result.data;
    return {configured,customClient,connected};
  });
  assert.deepEqual(await status(),{configured:true,customClient:false,connected:false});
  console.log('Profil vierge et client de bureau commun reconnu.');
  stage='ouverture du fournisseur par le bouton de Sillage';
  async function checkPrompt(button){
    const [google]=await Promise.all([ctx.waitForEvent('page',{timeout:11000}),button.click()]);
    stage='vérification de la page de connexion Google';
    await google.waitForURL(u=>u.origin==='https://accounts.google.com',{timeout:16000,waitUntil:'domcontentloaded'});
    const field=google.locator('input#identifierId,input[type="email"],input[name="identifier"]').first();
    await field.waitFor({state:'visible',timeout:15000});
    assert.equal(new URL(google.url()).origin,'https://accounts.google.com');
    assert.equal(await field.inputValue(),'');
    if(process.argv.includes('--brand')){
      stage='contrôle du nom public Sillage';
      await google.getByText(/Sillage/i).first().waitFor({state:'visible',timeout:5000});
      console.log('La page de connexion Google affiche Sillage.');
    }
    console.log('Google affiche la saisie de l’adresse dans un nouvel onglet de Sillage. Aucune saisie.');
    stage='annulation sans connexion';
    await google.close();
    await home.getByText('Connexion annulée.',{exact:true}).waitFor();
  }
  await checkPrompt(connect);
  stage='nouvelle tentative dans le même profil';
  await home.getByRole('button',{name:'Réessayer',exact:true}).click();
  await checkPrompt(home.getByRole('button',{name:'Se connecter avec Google',exact:true}));
  // The host checks cancellation between short loopback waits.
  await home.waitForFunction(async()=>{
    const r=await chrome.runtime.sendMessage({op:'status',provider:'google'});
    return r?.data?.configured===true&&r.data.connected===false;
  },null,{timeout:3500});
  assert.equal((await status()).connected,false);
  console.log('Annulation et absence de connexion au compte confirmées.');
 }finally{await ctx.close()}
})().catch(()=>{console.error('Vérification interrompue pendant la phase de '+stage+'.');process.exitCode=1});
