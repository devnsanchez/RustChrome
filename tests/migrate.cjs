// node tests/migrate.cjs [dist/RustChrome]
// All documents below are generated in memory. Chromium creates a temporary
// profile, and the extension's native-file and space calls are local stubs.
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {chromium}=require('../.cache/node_modules/playwright-core');
const base=path.resolve(process.argv[2]||'.');
const transferDir=path.join(base,fs.existsSync(path.join(base,'transfer'))?'transfer':'Transfert-Chrome');
const html='<!DOCTYPE NETSCAPE-Bookmark-file-1>\n'+
  '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">'+
  '<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>'+
  '<script>window.injected=true</script><img src="https://invalid.example/tracker">'+
  '<iframe src="https://invalid.example/frame"></iframe>'+
  '<DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Barre de favoris</H3><DL><p>'+
  '<DT><H3>Onglets &amp; essais</H3><DL><p>'+
  '<DT><A HREF="https://one.example/path?a=1&amp;b=2">Un &amp; deux</A>'+
  '<DT><A HREF="https://one.example/path?a=1&amp;b=2">Doublon</A>'+
  '<DT><A HREF="https://two.example/">Deux</A>'+
  '<DT><A HREF="javascript:void(0)">Exclu</A>'+
  '<DT><A HREF="https://private.example/#redirect?access_token=invalid">Exclu</A>'+
  '<DT><A HREF="file:///C:/test">Exclu</A></DL><p>'+
  '<DT><H3>Vide</H3><DL><p></DL><p>'+
  '<DT><A HREF="https://two.example/">Autre dossier</A></DL><p></DL><p>';

async function run(){
  const context=await chromium.launchPersistentContext('',{
    executablePath:path.join(base,'engine/Chrome-bin/RustChrome.exe'),headless:true,chromiumSandbox:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
    args:['--load-extension='+[path.join(base,'extension'),transferDir].join(','),'--lang=fr','--no-first-run',
      '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
    viewport:{width:1200,height:840},locale:'fr-FR'
  });
  try{
    const page=context.pages()[0],network=[],errors=[],fixtures=new Map();
    page.setDefaultTimeout(7500);
    await context.route(/^https?:\/\//,route=>{
      const fixture=fixtures.get(route.request().url());
      if(fixture&&route.request().isNavigationRequest()){
        return route.fulfill({contentType:'text/html; charset=utf-8',body:'<title>'+fixture+'</title><link rel="icon" href="data:,">'});
      }
      network.push('tentative');return route.abort();
    });
    page.on('pageerror',error=>errors.push(error.name));
    await page.goto('chrome://newtab/');await page.locator('#query').waitFor();
    await page.evaluate(()=>{
      window.fake={spaces:[],picker:null,reads:0,folders:0};
      chrome.runtime.sendMessage=async({op,name,tabs})=>{
        if(op==='chromeBookmarks'){fake.reads++;return {data:fake.picker}}
        if(op==='transferFolder'){fake.folders++;return {data:true}}
        if(op==='spaces')return {data:fake.spaces};
        if(op==='saveSpace'){fake.spaces.push({name,tabs});return {data:fake.spaces}}
        return {error:'Opération imprévue'};
      };
    });
    const start=()=>page.evaluate(async()=>{
      const {migrate}=await import(chrome.runtime.getURL('migrate.js'));migrate();
    });
    const ui=page.locator('.migration');
    const button=name=>ui.getByRole('button',{name,exact:true});
    const items=ui.locator('.mi-item');
    const mode=ui.getByRole('combobox',{name:'Importer comme'});
    const load=async(name,value,valid=true)=>{
      await start();
      const buffer=Buffer.from(typeof value==='string'?value:JSON.stringify(value));
      await ui.locator('input[type=file]').setInputFiles({name,buffer,mimeType:'application/octet-stream'});
      if(valid)await mode.waitFor();
      else{
        await page.waitForFunction(()=>document.querySelector('.migration:not([inert]) [role=status]')?.textContent);
        assert.equal(await mode.count(),0);
      }
    };
    const confirm=button('Confirmer la sélection');
    const accept=async(expected='Import terminé')=>{
      await confirm.click();
      await page.locator('#ok').click();
      await ui.getByRole('heading',{name:expected}).waitFor();
    };
    const tree=()=>page.evaluate(async()=>{
      const [root]=await chrome.bookmarks.getTree();
      const importFolder=root.children.flatMap(n=>n.children||[]).find(n=>n.title==='Importés de Chrome');
      const record=n=>n.url?[n.title,n.url]:[n.title,n.children.map(record)];
      return importFolder?importFolder.children.map(record):[];
    });
    await start();
    await button('Importer des mots de passe').click();
    await page.locator('#panelTitle').filter({hasText:'Importer des mots de passe'}).waitFor();
    await start();
    assert.equal(await page.evaluate(()=>fake.reads),0);
    await button('Ouvrir le dossier de transfert').click();
    assert.equal(await page.evaluate(()=>fake.folders),1);
    await button('Choisir le fichier Bookmarks de Chrome').click();
    await page.waitForFunction(()=>fake.reads===1);
    assert.deepEqual(await tree(),[]);
    await load('favoris.html',html);
    assert.equal(await mode.inputValue(),'bookmarks');
    assert.equal(await items.count(),4);
    assert.equal(await page.evaluate(()=>!!window.injected),false);
    assert.equal(await ui.locator('a,img,script,iframe').count(),0);
    assert.deepEqual(await tree(),[]);
    await confirm.click();await page.click('#cancel');
    assert.deepEqual(await tree(),[]);
    await button('Tout désélectionner').click();
    assert.ok(await confirm.isDisabled());
    await button('Tout sélectionner').click();
    await accept();
    const expected=[['Barre de favoris',[
      ['Onglets & essais',[['Un & deux','https://one.example/path?a=1&b=2'],['Deux','https://two.example/']]],
      ['Vide',[]],['Autre dossier','https://two.example/']
    ]]];
    assert.deepEqual(await tree(),expected);
    await load('favoris.html',html);
    assert.ok(await confirm.isDisabled());
    assert.deepEqual(await tree(),expected);
    await mode.selectOption('tabs');
    const folder=ui.locator('[aria-label="Dossier à importer"]');
    await folder.selectOption({label:'Barre de favoris › Onglets & essais'});
    assert.equal(await items.count(),2);
    assert.equal(await ui.locator('input[type=text]').inputValue(),'Onglets & essais');
    await items.last().locator('input').uncheck();
    await accept();
    const spaces=()=>page.evaluate(()=>fake.spaces);
    const [space]=await spaces();
    assert.equal(space.name,'Onglets & essais');
    assert.equal(space.tabs.length,1);
    assert.equal(space.tabs[0].url,'https://one.example/path?a=1&b=2');
    assert.equal(space.tabs[0].group.title,space.name);
    assert.equal(space.tabs[0].active,true);
    assert.equal(context.pages().length,1);
    console.log('HTML, hiérarchie, dossiers vides, dédoublonnage, annulation et groupe Ctrl + Maj + D validés.');

    await load('Bookmarks',{roots:{bookmark_bar:{type:'folder',name:'Barre',children:[
      {name:'Dossier',type:'folder',children:[{name:'Lien JSON',type:'url',url:'https://three.example'}]}]}}});
    await accept();
    assert.deepEqual((await tree()).at(-1),['Barre',[['Dossier',[['Lien JSON','https://three.example/']]]]]);
    await page.evaluate(()=>{fake.picker={items:[{title:'Sélecteur',path:['Essai'],url:'https://picker.example'}]}});
    await start();await button('Choisir le fichier Bookmarks de Chrome').click();
    await mode.waitFor();assert.equal(await items.count(),1);
    await accept();
    assert.deepEqual((await tree()).at(-1),['Essai',[['Sélecteur','https://picker.example/']]]);
    await load('sessions.json',{'Open Tabs':[{tab:{current_navigation_index:1,navigation:[
      {virtual_url:'https://before.example'},{virtual_url:'https://current.example',title:'Maintenant'}]}},
      {tab:{navigation:[{virtual_url:'https://old.example'},{virtual_url:'https://unknown.example'}]}},
      {incognito:true,url:'https://excluded.example'}]});
    assert.equal(await items.count(),1);
    assert.match(await items.innerText(),/current\.example/);
    await accept();
    await load('onglets.csv','\ufefftitre;url\r\n"Texte ; ""citation""";https://four.example\r\n');
    assert.match(await items.innerText(),/Texte ; "citation"/);
    await load('liste.txt',['https://five.example','https://five.example/','chrome://bookmarks',
      'https://test:fake@example.test','https://reject.example/?api_key=invalid','data:text/html,test'].join('\n'));
    assert.equal(await items.count(),1);
    await load('secrets.csv','name,url,username,password\n',false);
    await load('history.json',{'Browser History':[{url:'https://ignored.example'}]},false);
    await load('invalide.json','{',false);
    await load('archive.zip','test',false);
    console.log('Sélecteur simulé, Bookmarks, navigation active, CSV, TXT et exclusions validés.');

    const transfer={format:'sillage-transfer-1',bookmarks:[],tabs:[{title:'Passage',url:'https://transfer.example/'}]};
    await load('transfert.json',transfer);
    assert.equal(await mode.inputValue(),'tabs');
    await accept();
    await load('transfert.json',transfer);await accept('Déjà importé');
    assert.equal((await spaces()).length,3);
    await load('transfert.json',{...transfer,tabs:[],bookmarks:[{path:['Chrome'],title:'Exemple',url:'https://transfer.example'}]});
    assert.equal(await mode.inputValue(),'bookmarks');
    await accept();
    assert.deepEqual((await tree()).at(-1),['Chrome',[['Exemple','https://transfer.example/']]]);
    await load('plusieurs.txt',Array.from({length:501},(_,i)=>'https://tabs.example/'+i).join('\n'));
    assert.equal(await items.count(),30);assert.ok(await confirm.isDisabled());
    await button('Suivants').click();await items.first().locator('input').uncheck();
    assert.ok(await confirm.isEnabled());
    for(const width of [320,390,1280]){
      await page.setViewportSize({width,height:800});
      assert.ok(await ui.evaluate(section=>section.scrollWidth<=section.clientWidth),'Débordement à '+width+' px');
    }
    assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
    assert.equal(context.pages().length,1);
    console.log('Transfert RustChrome, pagination, limite de 500 onglets et affichage compact validés sans accès réseau.');

    const descriptor=await page.evaluate(async()=>{
      const list=await chrome.management.getAll();
      return list.find(item=>item.name==='Transfert vers RustChrome');
    });
    assert.ok(descriptor,'Extension Transfert vers RustChrome absente');
    assert.deepEqual(descriptor.permissions.sort(),['bookmarks','tabs']);
    assert.deepEqual(descriptor.hostPermissions,[]);
    const popup=await context.newPage();
    popup.setDefaultTimeout(7500);popup.on('pageerror',error=>errors.push(error.name));
    const examples=[
      ['https://window.example/page','Page synthétique'],
      ['https://window.example/page','Doublon'],
      ['https://window.example/oauth2/authorize','Page exclue'],
      ['https://window.example/#a?access_token=invalid','Page exclue']
    ];
    for(const [url,title] of examples){
      fixtures.set(new URL(url).origin+new URL(url).pathname,title);
      const tab=await context.newPage();await tab.goto(url);
    }
    fixtures.clear();
    await page.evaluate(async()=>{
      const [root]=await chrome.bookmarks.getTree();
      const parentId=root.children[0].id;
      const group=await chrome.bookmarks.create({parentId,title:'Groupe local'});
      for(const url of ['https://selected.example/','https://selected.example/','https://invalid.example/?code=fake','https://login.live.com/']){
        await chrome.bookmarks.create({parentId:group.id,title:'Lien de test',url});
      }
    });
    await popup.goto('chrome-extension://'+descriptor.id+'/popup.html');
    const download=async kind=>{
      const [file]=await Promise.all([popup.waitForEvent('download'),popup.click('#'+kind)]);
      const stream=await file.createReadStream(),chunks=[];
      for await(const chunk of stream)chunks.push(chunk);
      const content=Buffer.concat(chunks).toString('utf8');
      const data=JSON.parse(content);
      assert.deepEqual(Object.keys(data),['format',kind]);
      assert.equal(data.format,'sillage-transfer-1');
      return data;
    };
    const pages=await download('tabs');
    assert.deepEqual(pages.tabs,[{title:'Page synthétique',url:'https://window.example/page'}]);
    await load('export-onglets.json',pages);await accept();
    assert.equal((await spaces()).at(-1).tabs[0].url,pages.tabs[0].url);
    const bookmarks=await download('bookmarks');
    const local=bookmarks.bookmarks.filter(item=>item.path.at(-1)==='Groupe local');
    assert.equal(local.length,1);assert.equal(local[0].url,'https://selected.example/');
    await load('export-favoris.json',bookmarks);
    await ui.locator('[aria-label="Dossier à importer"]').selectOption(JSON.stringify(local[0].path));
    await accept();
    assert.ok(JSON.stringify(await tree()).includes('https://selected.example/'));
    assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
    console.log('Deux téléchargements Blob de l’extension Chrome réimportés dans RustChrome. Aucun accès réseau.');
  }finally{await context.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1});
