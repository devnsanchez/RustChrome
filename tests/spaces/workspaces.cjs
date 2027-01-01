// Isolated Chromium + real Rust executable. No system registration, no profile
// outside the fixture, and no contact with a live web service.
const path = require('node:path');
const fs = require('node:fs');
const {randomUUID,createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {chromium} = require('../../.cache/node_modules/playwright-core');

const root = path.resolve(__dirname,'../..');
const base = path.resolve(process.argv[2] || root);
const exe = process.argv[2] ? path.join(base,'RustChrome.exe') : path.join(base,'target/debug/rustchrome.exe');
const ext = path.join(base,'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(ext,'manifest.json'),'utf8'));
const id = createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)
  .replace(/./g,x=>String.fromCharCode(parseInt(x,16)+97));
const origin = 'chrome-extension://' + id + '/';
assert.ok(fs.existsSync(exe), 'Lancer cargo build --locked ou fournir le dossier du paquet');
assert.ok(fs.readFileSync(path.join(root,'src/main.rs'),'utf8').includes('"'+origin+'"'));
assert.ok(manifest.permissions.includes('tabGroups'));

const temp = fs.mkdtempSync(path.join(__dirname,'.fixture-'));
const profile = randomUUID();
function rust(cmd){
  const payload = Buffer.from(JSON.stringify({...cmd,profile}));
  const prefix=Buffer.alloc(4);
  prefix.writeUInt32LE(payload.length);
  const r=spawnSync(exe,[origin],{
    cwd:base,windowsHide:true,timeout:5000,
    env:{...process.env,LOCALAPPDATA:temp},input:Buffer.concat([prefix,payload])
  });
  assert.equal(r.status,0, String(r.error || r.stderr));
  assert.equal(r.stdout.readUInt32LE(),r.stdout.length-4);
  const reply=JSON.parse(r.stdout.subarray(4));
  return reply.ok?{data:reply.data}:{error:reply.error};
}

async function run(){
  const browser=await chromium.launchPersistentContext(path.join(temp,'Browser'),{
    executablePath:path.join(base,'engine/Chrome-bin/RustChrome.exe'),headless:true,
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages','--no-sandbox'],
    chromiumSandbox:true,viewport:{width:1250,height:840},
    args:['--load-extension='+ext,'--lang=fr','--no-first-run']
  });
  try {
    await browser.route('**/*',route=>{
      const url=route.request().url();
      if(url.startsWith('https://example.com/'))return route.fulfill({contentType:'text/html',body:'<title>Page '+new URL(url).pathname+'</title>'});
      if(/^https?:/.test(url))return route.abort();
      return route.continue();
    });
    const page=browser.pages()[0], errors=[];
    page.setDefaultTimeout(6000);
    page.on('pageerror', e=>errors.push(e.message));
    await page.goto(origin+'index.html');
    await page.exposeFunction('fixtureNative',rust);
    // Replace only the test transport to prevent access to HKCU and real profiles.
    await page.evaluate(async()=>{
      chrome.runtime.sendMessage=window.fixtureNative;
      if (chrome.runtime.sendMessage!==window.fixtureNative)throw Error('Transport non isolé');
      await chrome.storage.local.set({remoteTabs:[
        {title:'Documentation distante',url:'https://example.com/doc'},
        {title:'À exclure',url:'https://example.com/auth?access_token=test'}
      ]});
      const here=await chrome.windows.getCurrent();
      const open=async part=>chrome.tabs.create({windowId:here.id,url:'https://example.com/'+part,active:false});
      const pinned=await open('pin');
      await chrome.tabs.update(pinned.id,{pinned:true});
      const x=await open('x'), y=await open('y');
      const gid=await chrome.tabs.group({tabIds:[x.id,y.id],createProperties:{windowId:here.id}});
      await chrome.tabGroups.update(gid,{title:'Lecture',color:'pink',collapsed:true});
      await open('secret?token=excluded');
      const more=await chrome.windows.create({focused:false,url:['https://example.com/x','https://example.com/z']});
      await chrome.tabs.update(more.tabs[1].id,{active:true});
    });
    await page.bringToFront();
    await page.waitForFunction(async()=>!(await chrome.tabs.query({})).some(t=>t.pendingUrl));
    // Keep the temporary native transport attached to this document.
    await page.evaluate(()=>{location.hash='#spaces'});
    await page.getByLabel('Fenêtres à enregistrer').selectOption('all');
    await page.getByText('5 onglets · 2 fenêtres · 1 doublon',{exact:false}).waitFor();
    await page.getByText('Documentation distante',{exact:false}).waitFor();
    assert.equal(await page.getByText('À exclure').count(),0);
    await page.getByText('Enregistrer ces onglets').click();
    await page.locator('#fields input').fill('Lecture et veille');
    await page.click('#ok');
    const reopen=page.getByText('Rouvrir les 2 fenêtres');
    await reopen.waitFor();
    const [saved]=rust({op:'spaces'}).data;
    assert.equal(saved.tabs.length,5);
    assert.deepEqual(saved.tabs.map(t=>t.url.split('/').pop()),['pin','x','y','x','z']);
    assert.equal(saved.tabs[0].pinned,true);
    assert.equal(saved.tabs[1].group.title,'Lecture');
    assert.equal(saved.tabs[1].group.color,'pink');
    assert.equal(saved.tabs[1].group.collapsed,true);
    assert.equal(saved.tabs[4].active,true);
    await reopen.click();
    await page.waitForFunction(async()=>{
      const groups=await chrome.tabGroups.query({title:'Lecture'});
      return groups.length===2 && groups.every(g=>g.collapsed&&g.color==='pink');
    });
    const windows=await page.evaluate(async()=>(await chrome.windows.getAll({populate:true,windowTypes:['normal']}))
      .map(w=>w.tabs.map(t=>[new URL(t.pendingUrl||t.url).pathname,t.pinned,t.active,t.groupId>=0])));
    assert.equal(windows.length,4);
    assert.deepEqual(windows.find(w=>w.length===3),[['/pin',true,true,false],['/x',false,false,true],['/y',false,false,true]]);
    assert.equal(windows.filter(w=>w.length===2&&w[1][0]==='/z'&&w[1][2]).length,2);
    console.log('OK · Deux fenêtres, ordre, groupe rose replié, onglets épinglés et actifs, filtrage, onglets distants.');
    await page.getByText('Organiser',{exact:true}).click();
    await page.getByText('Retirer 1 doublon').click();
    await page.getByLabel('Couleur de Lecture').selectOption('orange');
    await page.getByRole('button',{name:'Enregistrer',exact:true}).click();
    await reopen.waitFor();
    const [updated]=rust({op:'spaces'}).data;
    assert.equal(updated.id,saved.id);
    assert.equal(updated.tabs.length,4);
    assert.equal(updated.tabs[1].group.color,'orange');
    await page.getByText('Organiser',{exact:true}).click();
    const last=page.locator('.sp-editor').last();
    await last.locator('summary').click();
    await last.getByLabel('Groupe de cet onglet').selectOption('new');
    await page.locator('#fields input').fill('Documents');
    await page.click('#ok');
    await page.getByLabel('Couleur de Documents').selectOption('green');
    await page.getByRole('button',{name:'Enregistrer',exact:true}).click();
    await reopen.waitFor();
    const [modified]=rust({op:'spaces'}).data;
    assert.equal(modified.tabs[3].group.title,'Documents');
    assert.equal(modified.tabs[3].group.color,'green');
    await page.click('[title="Modifier cet espace"]');
    await page.click('#fields .danger');await page.click('#ok');
    await page.locator('.sp-space').waitFor({state:'detached'});
    assert.deepEqual(rust({op:'spaces'}).data,[]);
    assert.deepEqual(errors,[]);
    console.log('OK · Édition, création de groupe, dédoublonnage sur demande, suppression et persistance chiffrée.');
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  const resolved=fs.realpathSync(temp);
  if(path.dirname(resolved)===fs.realpathSync(__dirname)&&path.basename(resolved).startsWith('.fixture-')){
    fs.rmSync(resolved,{recursive:true,maxRetries:5,retryDelay:200});
  }
});
