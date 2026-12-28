// Real browser action with a temporary profile. No permanent host permissions.
const {chromium}=require('../.cache/node_modules/playwright-core');
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]||'.'),profile=path.resolve('.cache/page-tools-'+Date.now());
const id='gdgfboeebmbhjbnalhbmfbnalfjmmojl',origin='chrome-extension://'+id+'/';
const start=()=>chromium.launchPersistentContext(profile,{
 executablePath:path.join(root,'engine/Chrome-bin/RustChrome.exe'),headless:true,
 ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],chromiumSandbox:true,
 args:['--load-extension='+path.join(root,'extension'),'--lang=fr','--no-first-run','--enable-unsafe-extension-debugging'],
 acceptDownloads:true,viewport:{width:1250,height:840}
});
async function run(){
 const server=http.createServer((req,res)=>{
   res.setHeader('content-type','text/html;charset=utf-8');
   res.end('<html lang="fr"><head><title>Le carnet du phare</title></head><body><main><article><h1>Le carnet du phare</h1><p>Le matin, les premières barques quittent le port au lever du jour. Sur le quai, on reconnaît chaque bateau à sa couleur, à ses voiles, à son allure.</p><h2>Un cap au nord</h2><p>Les pêcheurs connaissent la côte par cœur. Au-delà de la digue, la lumière change déjà. Les vagues se croisent, des nuages se forment au-dessus de la baie et la côte se dessine dans la brume.</p><p>Quand le soleil paraît, les contours des îles se précisent. La houle ralentit, puis se brise sur les rochers au pied du phare. Un petit voilier se dirige vers le large.</p><p>&lt;em&gt;Texte uniquement&lt;/em&gt;</p><textarea>NE-PAS-COPIER</textarea></article></main></body></html>');
 });
 let b;
 try{
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
   const url='http://127.0.0.1:'+server.address().port+'/';
   b=await start();b.setDefaultTimeout(4800);
   const p=b.pages()[0];await p.goto('chrome://newtab/');await p.locator('#query').waitFor();
   const site=await b.newPage();await site.goto(url);
   const tools=await b.browser().newBrowserCDPSession();
   const targetId=(await tools.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos.find(t=>t.url===url).targetId;
   const pageAction=async()=>{
      await site.bringToFront();
      await tools.send('Extensions.triggerAction',{id,targetId});
      await p.waitForFunction(()=>chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#shortcuts button'),null,{polling:100});
      const el=(kind,arg)=>{
        const evaluate=async op=>{
          await p.waitForFunction(({kind,arg})=>{
            const doc=chrome.extension.getViews({type:'popup'})[0]?.document;
            if(!doc)return false;
            return kind==='css'?!!doc.querySelector(arg):[...doc.querySelectorAll('button')].some(btn=>(kind==='title'?btn.title:btn.textContent.trim())===arg);
          },{kind,arg},{polling:100,timeout:6500});
          return p.evaluate(({op,kind,arg})=>{
          const doc=chrome.extension.getViews({type:'popup'})[0]?.document;
          if(!doc)throw Error('Outils indisponibles');
          const element=kind==='css'?doc.querySelector(arg):[...doc.querySelectorAll('button')].find(btn=>(kind==='title'?btn.title:btn.textContent.trim())===arg);
          if(!element)throw Error(arg+' absent de '+doc.body.innerText);
          if(op==='click')element.click();
          if(op==='qr')return element.width>160&&element.width===element.height;
          if(op==='text')return element.textContent;
        },{op,kind,arg});
        };
        return {click:async()=>{await evaluate('click');await site.waitForTimeout(140)},waitFor:()=>evaluate('exists'),textContent:()=>evaluate('text'),innerText:()=>evaluate('text'),qr:()=>evaluate('qr')};
      };
      return {getByText:t=>el('text',t),getByTitle:t=>el('title',t),locator:t=>el('css',t)};
   };
   const tool=await pageAction();
   await tool.getByText('Mode lecture').waitFor();
   await tool.getByText('Ajouter à la liste de lecture').click();
   await tool.getByText('Retirer de la liste de lecture').waitFor();
   await tool.getByTitle('Agrandir').click();await tool.getByText('110 %').waitFor();
   await tool.getByTitle('Zoom par défaut').click();await tool.getByText('100 %').waitFor();
   await tool.getByText('Créer un code QR').click();assert.equal(await tool.locator('#address').textContent(),url);
   assert.ok(await tool.locator('#qr').qr());
   await tool.locator('#back').click();
   console.log('Outils, zoom, liste de lecture et QR vérifiés');
   await tool.getByText('Mode lecture').click();
   await site.waitForTimeout(650);
   const reader=b.pages().find(t=>t.url().startsWith(origin+'reader.html'));
   if(!reader)throw Error('Pas de lecteur. '+(await tool.locator('body').innerText()));
   await reader.locator('#text p').first().waitFor();
   assert.match(await reader.locator('#text').innerText(),/les premières barques/);
   assert.doesNotMatch(await reader.locator('#text').innerText(),/NE-PAS-COPIER/);
   assert.equal(await reader.locator('#text em,#text textarea,#text script').count(),0);
   await reader.locator('#tone').selectOption('sepia');await reader.click('#larger');
   await reader.click('#keep');await reader.getByText('Hors ligne',{exact:true}).waitFor();
   await reader.screenshot({path:'.cache/Lecture.png'});
   console.log('Voix locales',await reader.evaluate(()=>speechSynthesis.getVoices().filter(v=>v.localService).length));
   await reader.click('#languages');await reader.click('#local');await reader.waitForTimeout(500);
   console.log('Traduction intégrée',await reader.locator('#status').textContent());
   const capture=await pageAction();await capture.getByText('Capturer la partie visible').click();
   await site.waitForTimeout(550);
   const shot=b.pages().find(t=>t.url().startsWith(origin+'capture.html'));
   if(!shot)throw Error('Pas de capture. '+(await capture.locator('body').innerText()));
   await shot.locator('#save:enabled').waitFor();
   const image=shot.locator('#image'),rect=await image.boundingBox();
   await shot.mouse.move(rect.x+3,rect.y+4);await shot.mouse.down();await shot.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2,{steps:10});await shot.mouse.up();
   await shot.click('#crop');assert.ok(await image.evaluate(c=>c.width>550&&c.width<640));
   const received=shot.waitForEvent('download');await shot.click('#save');const png=await received;
   assert.equal(fs.readFileSync(await png.path()).subarray(1,4).toString(),'PNG');
   await shot.click('#undo');assert.equal(await image.evaluate(c=>c.width),1250);
   console.log('Capture réelle, recadrage, export PNG et réinitialisation vérifiés');
   await p.bringToFront();
   const service='https://coffre.sillage.invalid';
   const fixture=await p.evaluate(async url=>{
     const {native}=await import('./ui.js'),{generate}=await import('./generate.js');
     const password=generate();if(password.length!==24)throw Error('Génération incorrecte');
     const [a]=await native('vaultSave',{kind:'passwords',entry:{title:'Essai QA',username:'fictif',url,password}});
     const [b]=await native('vaultSave',{kind:'autofill',entry:{title:'Adresse QA',city:'Bordeaux',postcode:'33000'}});
     return {a:a.id,b:b.id,password};
   },service);
   let submissions=0;
   await site.route('https://*.sillage.invalid/**',route=>{
     if(route.request().method()==='POST')submissions++;
     route.fulfill({contentType:'text/html',body:'<form method="post"><input autocomplete="username"><input type="password" autocomplete="current-password"></form><form method="post"><input autocomplete="address-level2"><input autocomplete="postal-code"><input style="display:none" autocomplete="street-address"></form>'});
   });
   await site.goto(service+'/essai?exemple=prive#fragment');
   const forms=await pageAction();
   await forms.getByText('Traduire la page').click();
   assert.match(await forms.locator('#options').innerText(),/coffre\.sillage\.invalid\/essai/);
   assert.doesNotMatch(await forms.locator('#options').innerText(),/prive|fragment/);
   await forms.locator('#leave').click();
   await forms.getByText('Remplir depuis le coffre').click();await site.waitForTimeout(220);
   await forms.getByText('Essai QA').click();
   assert.equal(await site.locator('[type=password]').inputValue(),'');
   await forms.getByText('Remplir ces champs').click();
   await p.waitForFunction(()=>chrome.extension.getViews({type:'popup'})[0]?.document.querySelector('#status').textContent?.includes('champ'),null,{polling:80});
   assert.match(await forms.locator('#status').innerText(),/2 champ/);
   assert.equal(await site.locator('[type=password]').inputValue(),fixture.password);
   await forms.locator('#leave').click();
   await forms.getByText('Remplir depuis le coffre').click();await site.waitForTimeout(180);
   await forms.getByText('Adresse QA').click();await forms.getByText('Remplir ces champs').click();await site.waitForFunction(()=>document.querySelector('[autocomplete=address-level2]').value==='Bordeaux');
   assert.equal(await site.locator('[autocomplete=address-level2]').inputValue(),'Bordeaux');
   assert.equal(submissions,0);
   await p.bringToFront();await site.waitForTimeout(250);await site.goto('https://autre.sillage.invalid/');await site.waitForTimeout(250);
   const unrelated=await pageAction();
   await unrelated.getByText('Remplir depuis le coffre').click();await unrelated.getByText('Adresse QA').waitFor();
   assert.doesNotMatch(await unrelated.locator('#vault').innerText(),/Essai QA/);
   assert.match(await unrelated.locator('#vault').innerText(),/Aucune fiche compatible/);
   await p.evaluate(async ({a,b})=>{
      const {native}=await import('./ui.js');
      await native('vaultDelete',{kind:'passwords',id:a});await native('vaultDelete',{kind:'autofill',id:b});
   },fixture);
   console.log('Coffre réel, génération et remplissage avec confirmation sans envoi et filtrage par site vérifiés');
   await reader.bringToFront();
   await reader.waitForFunction(()=>!/Préparation|Traduction ·/.test(document.querySelector('#status').textContent),null,{timeout:35000});
   console.log('Traduction intégrée finale',await reader.locator('#status').textContent());
   await b.close();server.close();b=await start();b.setDefaultTimeout(4800);
   const home=b.pages()[0];await home.goto('chrome://newtab/');await home.click('#library');
   await home.getByText('Hors ligne · 1').waitFor();
   await home.getByText('À lire dans RustChrome · 1').waitFor();
   const loaded=b.waitForEvent('page');await home.locator('.box .wide').first().click();const offline=await loaded;
   await offline.getByText('Un cap au nord').waitFor();
   assert.equal(await offline.locator('#tone').inputValue(),'sepia');
   assert.equal(await offline.locator('#text').evaluate(t=>getComputedStyle(t).fontSize),'22px');
   await offline.close();await home.getByTitle('Supprimer la copie').click();await home.click('#ok');
   await home.getByText('Hors ligne · 0').waitFor();
   await home.getByText('Marquer comme lu').click();await home.getByText('Marquer non lu').waitFor();
   await home.getByTitle('Retirer de la liste').click();await home.getByText('À lire dans RustChrome · 0').waitFor();
   console.log('Restauration sans serveur après fermeture, style préservé, suppression des deux copies vérifiés.');
 }finally{if(server.listening)server.close();if(b)await b.close()}
}
run().catch(e=>{console.error(e);process.exit(1)})
