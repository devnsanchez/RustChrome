const path=require("node:path"),http=require('node:http'),assert=require('node:assert/strict'),fs=require("node:fs"),{chromium}=require("../.cache/node_modules/playwright-core");
const base=path.resolve(process.argv[2]||'.'),profile=path.resolve('.cache/qa-'+Date.now());
const server=http.createServer((req,res)=>{res.setHeader("Content-type","text/html; charset=UTF-8");res.end('<title>Page de test</title><p>RustChrome fonctionne sous Windows.</p>')});
const errors=[];
const launch=()=>chromium.launchPersistentContext(profile,{
 executablePath:path.join(base,'engine/Chrome-bin/RustChrome.exe'),headless:true,
 ignoreDefaultArgs:["--disable-extensions","--disable-default-apps","--disable-component-extensions-with-background-pages","--no-sandbox"],chromiumSandbox:true,
 args:["--load-extension="+path.join(base,"extension"),"--lang=fr","--no-first-run","--disable-background-mode","--process-per-site","--renderer-process-limit=4"],viewport:{width:1440,height:855},colorScheme:'light'
});
const getPage=async(b)=>{
 const p=b.pages()[0];p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(String(e)));p.on('console',m=>{if(['warning','error'].includes(m.type()))errors.push(m.text())});
 await p.goto("chrome://newtab/");await p.locator('.tile').first().waitFor();return p
};
const snap=async(p,name)=>{await p.waitForTimeout(300);await p.screenshot({path:'.cache/'+name+'.png'})}
async function run(){
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));let b,p;
 try{
 b=await launch();p=await getPage(b);
 await snap(p,"Accueil");console.log("Accueil",p.url());
 await p.goto('chrome://newtab/#about');
 await p.getByText('RustChrome 1.0.7 · Windows x64').waitFor();
 await p.getByText('Vérifier la version du moteur').click();
 await p.getByText(/Dernière version publiée/).waitFor({timeout:15000});
 console.log('Version du moteur vérifiée par Rust');await p.click('#close');
 await p.goto('chrome://newtab/#profiles');await p.locator("input[type=checkbox]").first().waitFor();
 assert.equal(await p.locator('#panel input[type=checkbox]').count(),8);
 assert.equal(await p.locator('#panel .box input[type=checkbox]:enabled').count(),7);
 await p.locator('#panel input[type=checkbox]').first().check();await snap(p,"Synchronisation");await p.locator('#content').evaluate(e=>e.scrollTop=0);await snap(p,"Profils");
 await p.getByRole('button',{name:'Coffre RustChrome'}).click();
 await p.getByRole('button',{name:'Ajouter un identifiant'}).click();
 await p.getByLabel('Titre',{exact:true}).fill('Essai local');
 await p.getByLabel('Site HTTPS').fill('https://example.com/chemin');
 await p.getByLabel('Identifiant ou e-mail').fill('user@example.com');
 await p.getByLabel('Mot de passe',{exact:true}).fill('fictif-pour-test');
 await p.locator('.vault-form button[type=submit]').click();
 await p.getByRole('button',{name:'Essai local'}).click();
 await p.getByRole('button',{name:'Afficher le mot de passe'}).click();
 await p.getByRole('button',{name:'Masquer le mot de passe'}).waitFor();
 assert.equal(await p.locator('.vault input:visible').first().inputValue(),'fictif-pour-test');
 await p.getByRole('button',{name:'Masquer le mot de passe'}).click();
 await p.locator('.vault .danger').click();await p.click('#ok');
 await p.getByText('Aucun identifiant enregistré.').waitFor();
 console.log("Coffre Rust, écriture/lecture protégée Windows et suppression vérifiées");
 await p.goto('chrome://newtab/#customize');await p.click('[data-value=nuit]');await snap(p,"Thème");
 await p.click('[data-value=fjord]');await p.click('#close');
 await p.click('#current-engine');await p.getByRole('button',{name:'Qwant'}).click();
 await p.click('button.add');await p.locator('#fields input').first().fill('Mon site');
 let address='http://127.0.0.1:'+server.address().port+'/';
 await p.locator('#fields input').last().fill(address);await p.click('#ok');await p.getByText('Mon site').waitFor();
 console.log("Raccourcis, moteurs, personnalisation et compte vérifiés");
 let target=await b.newPage();await target.goto(address);await p.bringToFront();
 await p.goto('chrome://newtab/#resources');await p.locator('#memory-card').waitFor();
 const counters=await p.locator('#memory-card b').allTextContents();
 console.log('Mesure Rust du profil de test (processus/Mio privés/veille)',counters);
 assert.ok(Number(counters[0])>=2&&Number(counters[1])>1);
 assert.equal(await p.getByLabel('Mode de lancement').inputValue(),'light');
 const timer=p.getByLabel('Veille des onglets',{exact:true});
 await timer.selectOption('30');await p.click('#ok');await p.waitForTimeout(220);
 assert.equal(await p.evaluate(async()=>!!await chrome.alarms.get('sillage-idle')),true);
 await timer.selectOption('0');await p.waitForTimeout(200);
 assert.equal(await p.evaluate(async()=>!!await chrome.alarms.get('sillage-idle')),false);
 await snap(p,'Performances');
 await p.getByRole('button',{name:'Mettre cet onglet en veille',exact:true}).click();
 await p.click('#ok');
 await p.waitForFunction(async()=> (await chrome.tabs.query({discarded:true})).length===1);
 await p.click('#close');
 await p.evaluate(async()=>{const [tab]=await chrome.tabs.query({discarded:true});await chrome.tabs.update(tab.id,{active:true});});
 for(let i=0;i<80;i++){
   const found=b.pages().find(t=>!t.isClosed()&&t.url()===address);
   if(found){target=found;break}
   await p.waitForTimeout(100);
 }
 await target.getByText('RustChrome fonctionne sous Windows.').waitFor({timeout:6000});
 await p.bringToFront();console.log('Veille demandée, rechargement et planification optionnelle validés.');

 await p.goto('chrome://newtab/#spaces');await p.getByText('Enregistrer ces onglets').click();await p.locator('#fields input').fill("Recherche");await p.click('#ok');
 await p.getByText('Ouvrir dans une fenêtre').first().waitFor();await snap(p,'Espaces');await p.click('#close');
 await target.close();await b.close();b=await launch();p=await getPage(b);
 await p.getByText('Mon site').waitFor();assert.match(await p.locator('#current-engine').getAttribute('title'),/Qwant/);
 await p.goto('chrome://newtab/#spaces');await p.getByText('Recherche',{exact:false}).first().waitFor();
 const promise=b.waitForEvent('page',{timeout:5000});await p.getByText('Ouvrir dans une fenêtre').first().click();const restored=await promise;
 await restored.waitForURL(address,{timeout:5000});assert.equal(await restored.title(),'Page de test');await restored.close();
 await p.click('[title="Modifier cet espace"]');await p.click('#fields .danger');await p.click('#ok');await p.locator('.box').waitFor({state:'detached'});
 await p.click('#close');
 console.log("Redémarrage persistant, chargement, restauration et suppression d’un espace Rust réussis");
 await p.goto('chrome://newtab/#profiles');await p.locator('#panel input[type=checkbox]').first().waitFor();assert.equal(await p.locator('#panel input[type=checkbox]').first().isChecked(),true);
 await p.locator('.oauth-settings summary').click();await p.getByText('Configurer Google',{exact:true}).click();
 await p.locator('#fields input').first().fill('123456789-test.apps.googleusercontent.com');
 await p.click('#ok');
 await p.locator('.oauth-settings button[title="Supprimer la configuration Google"]').waitFor({state:'attached'});
 await p.click('#close');
 await p.evaluate(()=>chrome.storage.local.set({preferredAccount:'google'}));
 // Exercise the real native port and localhost callback. The OAuth tab
 // goes directly to a refusal, without contacting any real Google server.
 const entry=JSON.parse(fs.readFileSync(path.join(base,'extension','manifest.json'),'utf8')).background.service_worker;
 const sw=b.serviceWorkers().find(w=>w.url()==='chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/'+entry);
 await sw.evaluate(()=>{
   const create=chrome.tabs.create.bind(chrome.tabs);
   chrome.tabs.create=async arg=>{
     const auth=new URL(arg.url),q=auth.searchParams;
     if(auth.origin!=='https://accounts.google.com'||q.get('client_id')!=='123456789-test.apps.googleusercontent.com')throw Error('Mauvais client');
     const back=new URL(q.get('redirect_uri'));
     if(back.protocol!=='http:'||back.hostname!=='127.0.0.1'||!back.port)throw Error('Mauvais retour');
     back.searchParams.set('error','access_denied');back.searchParams.set('state',q.get('state'));
     chrome.tabs.create=create;
     return create({...arg,url:back.href});
   };
 });
 await p.goto('chrome://newtab/#google');
 await p.getByRole('button',{name:'Se connecter avec Google',exact:true}).click();
 await p.getByText(/Connexion refusée/).waitFor();
 assert.equal(await p.locator('#signin').count(),0);
 console.log('Connexion dans le profil via le vrai service Rust et réponse de refus locale validées.');
 await p.goto('chrome://newtab/#profiles');
 await p.locator('.oauth-settings button[title="Supprimer la configuration Google"]').waitFor({state:'attached'});
 await p.locator('.oauth-settings summary').click();
 await p.getByText('Supprimer la configuration Google').click();await p.click('#ok');
 await p.locator('.oauth-settings button[title="Supprimer la configuration Google"]').waitFor({state:'detached'});
 await p.locator('#panel input[type=checkbox]').first().waitFor();
 assert.equal(await p.evaluate(async()=>(await (await import('./ui.js')).native('status',{provider:'google'})).customClient),false);
 await p.click('#close');console.log('Configuration distincte des clients de bureau protégée et retirée sans connexion.');
 await p.setViewportSize({width:540,height:720});await snap(p,'Compact');
 await p.setViewportSize({width:1366,height:660});await snap(p,'Portable');
 await p.fill("#query",address);await p.press('#query','Enter');await p.waitForURL(address);assert.equal(await p.title(),'Page de test');
 console.log("Navigation HTTP locale vérifiée");
 await p.goto('chrome://newtab/');
 const info=await p.evaluate(async()=>{
    const result={};
    for(const dest of ['bookmarks/','history/','downloads/','extensions/','settings/','settings/importData','password-manager/passwords','profile-picker/']){
        const t=await chrome.tabs.create({url:'chrome://'+dest,active:false});
        await new Promise(resolve=>setTimeout(resolve,300));
        const tab=await chrome.tabs.get(t.id);result[dest]=[tab.url,tab.title];await chrome.tabs.remove(t.id);
    }
    return result;
 });console.log(info);
 for(const [path,[url,title]] of Object.entries(info)){assert.equal(url,'chrome://'+path);assert.ok(title)}
 const result=await p.evaluate(async()=>{
   const {collect,apply}=await import('./categories.js');
   const id=await chrome.bookmarks.create({title:'Test local',url:'https://example.com/a'});
   const data=await collect(['bookmarks','tabs','extensions']);
   await chrome.bookmarks.remove(id.id);
   const retired=await apply(data,['bookmarks']);
   const absent=(await chrome.bookmarks.search({url:'https://example.com/a'})).length===0;
   data.bookmarks.push({...data.bookmarks[0],title:'Autre site',url:'https://example.com/b'});
   const first=await apply(data,['bookmarks']);
   const second=await apply(data,['bookmarks']);
   return [retired.added,absent,first.added,second.added]
 });assert.deepEqual(result,[0,true,1,0]);console.log("Retrait local conservé et import de nouveaux favoris sans doublons vérifiés");
 assert.deepEqual(errors,[]);
 }catch(e){if(p&&!p.isClosed())await snap(p,'erreur');console.error(errors);throw e}
 finally{if(b)await b.close();server.close()}
}
run().catch(e=>{console.error(e);process.exit(1)})
