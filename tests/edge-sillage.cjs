// Windows, Node 22+. node tests/edge-sillage.cjs [nombre de paires, 4 par défaut]
// Reprend les scénarios de perf.cjs, indépendamment de ses résultats et profils.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const readline = require('node:readline');
const { spawn, execFileSync } = require('node:child_process');
const execFileAsync = require('node:util').promisify(require('node:child_process').execFile);
const {createHash}=require('node:crypto');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');

const pairs = Number(process.argv[2] || 4);
assert.ok(Number.isInteger(pairs) && pairs > 0 && pairs <= 20);
assert.equal(process.platform, 'win32');
const cache = path.resolve(__dirname, '../.cache');
fs.mkdirSync(cache, { recursive: true });
const resume=process.env.BENCH_RESUME;
if(resume) assert.match(resume,/^edge-sillage-\d+\.json$/);
const file = path.join(cache, resume || 'edge-sillage-' + Date.now() + '.json');
const base = require('./installed.cjs');
const ext = path.join(base,'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
const engine = {
  Edge: process.env.EDGE_EXE || path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),
  Sillage: path.join(base,'engine/Chrome-bin/RustChrome.exe')
};
const speedometer=process.argv.includes('--speedometer');
const probe=process.argv.find(a=>a.startsWith('--probe='))?.slice(8);
// --navigation uses two frozen Rust builds made with tests/light-build.ps1.
// Each speaks to its own native host. The registered user host is never edited.
const navigation=process.argv.includes('--navigation');
const trio=process.argv.includes('--trio') || navigation;
const labels={Avant:'r3base', Projet:process.argv.find(a=>a.startsWith('--candidate='))?.slice(12) || 'r3light'};
assert.match(labels.Projet,/^r3[a-z0-9]{1,18}$/);
assert.notEqual(labels.Projet,labels.Avant);
const bundles={
  Avant:[path.join(cache,'bench-reference/Sillage.exe'),path.join(cache,'bench-reference/extension')],
  Projet:[path.join(cache,'gnu/release/rustchrome.exe'),path.resolve(__dirname,'../extension')],
  Sillage:[path.join(base,'RustChrome.exe'),ext]
};
if(navigation)for(const [kind,label] of Object.entries(labels)){
  const dir=path.join(cache,'light-'+label);
  bundles[kind]=[path.join(dir,'RustChrome.exe'),path.join(dir,'extension')];
}
if(probe) assert.ok(['Edge',...Object.keys(bundles)].includes(probe) && !(navigation&&probe==='Sillage'));
const digest=files=>{
  const hash=createHash('sha256');
  for(const name of files) hash.update(fs.readFileSync(name));
  return hash.digest('hex');
};
function fingerprint(kind){
  if(kind==='Edge') return digest([engine.Edge]);
  const [bin,dir]=bundles[kind];
  const files=fs.readdirSync(dir,{recursive:true}).sort().map(f=>path.join(dir,f)).filter(f=>fs.statSync(f).isFile());
  return digest([bin,...files,engine.Sillage]);
}
const lineup=probe?[probe]:navigation?['Edge','Avant','Projet']:trio?['Avant','Projet','Edge']:['Sillage','Edge'];
const builds=Object.fromEntries(lineup.map(k=>[k,fingerprint(k)]));
const protocol=digest([__filename,...['edge-pilot.ps1','edge-memory.ps1'].map(f=>path.join(__dirname,f))]);
const edgeFlags=['--no-first-run','--no-default-browser-check','--lang=fr','--remote-debugging-port=0',
  '--disable-sync','--disable-features=msImplicitSignin'];
const ps = (command, env = {}) => execFileSync('powershell.exe',
  ['-NoProfile','-NonInteractive','-Command',command],
  { encoding:'utf8', windowsHide:true, timeout:20000, env:{...process.env,...env} }).trim();
const versions = () => JSON.parse(ps(`
  $ErrorActionPreference='Stop'
  @($env:EDGE_BIN,$env:SILLAGE_BIN,$env:LAUNCHER_BIN) | ForEach-Object {
    (Get-Item -LiteralPath $_).VersionInfo.ProductVersion
  } | ConvertTo-Json -Compress`, {EDGE_BIN:engine.Edge,SILLAGE_BIN:engine.Sillage,LAUNCHER_BIN:path.join(base,'RustChrome.exe')}));
const report = {started:new Date().toISOString(), pairs, builds, protocol, node:process.version, windows:os.release(),
  cpu:os.cpus()[0].model, logical:os.cpus().length, ramGiB:os.totalmem()/2**30,
  versions:versions(), extension:manifest.version, edgeFlags, speedometer, control:'Sillage via RustPilot ; Edge via CDP', tests:[]};
if(navigation){
  report.labels=labels;
  report.extension=JSON.parse(fs.readFileSync(path.join(bundles.Avant[1],'manifest.json'),'utf8')).version;
  if(!probe){
    const snapshot=dir=>fs.readdirSync(dir,{recursive:true}).sort().filter(f=>fs.statSync(path.join(dir,f)).isFile())
      .map(f=>[f,createHash('sha256').update(f==='worker.js'?fs.readFileSync(path.join(dir,f),'utf8')
        .replace(/fr\.sillage\.lighttest_r3[a-z0-9]+/g,'fr.sillage.browser'):fs.readFileSync(path.join(dir,f))).digest('hex')]);
    assert.deepEqual(snapshot(bundles.Avant[1]),snapshot(bundles.Projet[1]),'Les extensions de test diffèrent');
  }
}
const median = values => {
  const a = [...values].sort((a,b)=>a-b);
  return (a[(a.length-1)>>1]+a[a.length>>1])/2;
};
const round = x => Math.round(x*100)/100;
const system = () => os.cpus().reduce((x,{times:t})=>({
  idle:x.idle+t.idle, total:x.total+t.user+t.nice+t.sys+t.irq+t.idle
}),{idle:0,total:0});
const usage = (a,b) => round(100*(1-(b.idle-a.idle)/(b.total-a.total)));
async function until(probe, label, timeout=18000) {
  const end = performance.now()+timeout;
  do {
    const value = await probe();
    if (value) return value;
    await wait(25);
  } while (performance.now() < end);
  throw Error('Délai dépassé pour ' + label);
}
async function quiet(limit=45,timeout=600000) {
  const preferredUntil=performance.now()+15000;
  const end = performance.now()+timeout;
  do {
    const before = system();
    await wait(1200);
    const busy = usage(before,system());
    if (busy < limit || (navigation && performance.now()>preferredUntil && busy<70)) return busy;
    console.log('Attente CPU',busy,'%');
    await wait(2500);
  } while(performance.now()<end);
  throw Error('PC trop occupé pour des mesures comparables');
}

// Le contenu mesure sa propre navigation. Les commandes du pilote sont hors chronomètre.
const servers = [], loaded = new Map();
const page = `<!doctype html><html lang="fr"><meta charset="utf-8">
<title>Comparatif local · Lecture</title><link rel="icon" href="data:,">
<style>body{background:#f2f4f8;color:#182740;font:16px/1.5 system-ui;margin:28px auto;width:900px}
h1{font-size:24px}article{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
section{padding:14px;background:white;border-radius:8px}p{margin:4px 0}
progress{accent-color:#28755b}#list{width:860px}#list div{padding:4px 10px;border-bottom:1px solid #dae1ec}
#list div:nth-child(even){background:white}</style>
<h1>Comparatif local · Lecture</h1><main id="list"></main><article></article>
<script>
const entered=performance.now();
const cards = Array.from({length:120},(_,i)=>'<section><b>Article '+(i+1)+'</b><p>Une sélection de publications à lire ou à classer dans la bibliothèque.</p><progress value="'+((i*37)%101)+'" max="100"></progress></section>');
document.querySelector('article').innerHTML = cards.join('');
const built=performance.now();
addEventListener('load',()=>{
  if (document.querySelectorAll('section progress').length!==120) return;
  setTimeout(()=>{
    const nav=performance.getEntriesByType('navigation')[0];
    const action=location.pathname.endsWith('-action');
    const data={loadMs:nav.loadEventEnd,requestMs:nav.requestStart,firstByteMs:nav.responseStart,entered,built,
      domLoadingMs:performance.timing.domLoading-performance.timing.navigationStart,
      responseMs:nav.responseEnd,interactiveMs:nav.domInteractive,visible:document.visibilityState==='visible',focused:document.hasFocus(),
      adguard:!!document.querySelector('script[src*="local.adguard.org"]'),
      fcpMs:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
      screen:[innerWidth,innerHeight,devicePixelRatio],work:action?(${workload.toString()})():null};
    navigator.sendBeacon('/ready'+location.pathname,JSON.stringify(data));
  },location.pathname.endsWith('-warm')?3500:250);
});
</script></html>`;
async function site(n) {
  const host = '127.0.0.'+(n+1);
  const server = http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if (req.method==='POST' && req.url.startsWith('/ready/')) {
      const key = req.url.slice(6);
      let body='';
      req.on('data',part=>{if(body.length<16384)body+=part;});
      req.on('end',()=>{
        try { if(!loaded.has(key)) loaded.set(key,JSON.parse(body)); } catch {}
        res.writeHead(204); res.end();
      });
      return;
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(page);
  });
  servers.push(server);
  server.listen(0,host);
  await once(server,'listening');
  return 'http://'+host+':'+server.address().port;
}

async function connect(profile,child) {
  const portFile = path.join(profile,'DevToolsActivePort');
  const url = await until(()=>{
    assert.equal(child.exitCode,null,'Arrêt prématuré du navigateur');
    if (!fs.existsSync(portFile)) return;
    const [port,route] = fs.readFileSync(portFile,'utf8').trim().split(/\r?\n/);
    if (/^\d+$/.test(port) && /^\/devtools\/browser\/[a-f0-9-]+$/.test(route))
      return 'ws://127.0.0.1:'+port+route;
  },'connexion locale');
  const socket = new WebSocket(url);
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message',e=>{
    const packet=JSON.parse(e.data);
    if (packet.id) pending.get(packet.id)?.(packet);
  });
  socket.addEventListener('close',()=>{
    for (const reply of pending.values()) reply({error:{message:'CDP fermé'}});
  });
  await once(socket,'open',{signal:AbortSignal.timeout(7000)});
  return (method,params={},sessionId) => new Promise((resolve,reject)=>{
    const id=++sequence;
    const timeout=setTimeout(()=>{pending.delete(id);reject(Error('CDP sans réponse '+method))},18000);
    pending.set(id,packet=>{
      clearTimeout(timeout); pending.delete(id);
      if (packet.error) reject(Error(method+' '+packet.error.message));
      else resolve(packet.result);
    });
    socket.send(JSON.stringify({id,method,params,sessionId}));
  });
}
const pilotExe=path.join(process.env.USERPROFILE,'.cargo/bin/rustpilot.exe');
function pilot(profile,...args) {
  const env = profile ? {...process.env,LOCALAPPDATA:profile} : process.env;
  return JSON.parse(execFileSync(pilotExe,args,{encoding:'utf8',windowsHide:true,env,timeout:24000,stdio:['ignore','pipe','pipe']}));
}
const registry=(script,env={})=>ps("$ErrorActionPreference='Stop'; $key='HKCU:\\Software\\Chromium\\NativeMessagingHosts\\'+$env:HOST_NAME; "+script,env);
function isolatedRegistration(profile,kind){
  const name='fr.sillage.lighttest_'+labels[kind];
  const expected=path.join(profile,'Sillage/native.json');
  const value=host=>registry("if(Test-Path -LiteralPath $key){(Get-Item -LiteralPath $key).GetValue('')}",{HOST_NAME:host});
  const saved=value('fr.sillage.browser');
  assert.ok(saved && !value(name));
  assert.ok(fs.readFileSync(path.join(bundles[kind][1],'worker.js'),'utf8').includes("'"+name+"'"));
  return ()=>{
    if(value(name)){
      assert.equal(value(name),expected);
      registry(`$v=Get-Item -LiteralPath $key
        if($v.PSChildName -notmatch '^fr\\.sillage\\.lighttest_r3[a-z0-9]+$' -or
           $v.ValueCount -ne 1 -or $v.SubKeyCount -ne 0 -or $v.GetValue('') -ne $env:MANIFEST){throw 'Hôte de test modifié'}
        Remove-Item -LiteralPath $key`,{HOST_NAME:name,MANIFEST:expected});
    }
    assert.equal(value('fr.sillage.browser'),saved);
  };
}
function copySillage(profile,kind) {
  const dir=path.join(profile,'Programs/Sillage');
  fs.mkdirSync(dir,{recursive:true});
  // Application files only. No account, password or user configuration is copied.
  const [exe,extension]=bundles[kind];
  for(const [name,source] of [['RustChrome.exe',exe],['extension',extension],['engine',path.join(base,'engine')]]) {
    fs.cpSync(source,path.join(dir,name),{recursive:true,filter:f=>{
      assert.ok(!fs.lstatSync(f).isSymbolicLink());
      return true;
    }});
  }
}
function sillageRoot(profile) {
  const value=ps(`
    $root=@(Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe'" -Property ProcessId,ExecutablePath,CommandLine |
     Where-Object { $_.ExecutablePath -eq $env:BENCH_BIN -and $_.CommandLine -notmatch ' --type=' })
    if ($root.Count -eq 1) { $root[0].ProcessId }`,{BENCH_BIN:path.join(profile,'Programs/Sillage/engine/Chrome-bin/RustChrome.exe')});
  return Number(value);
}
async function sillage(profile,kind) {
  const status=()=>pilot(profile,'status','sillage');
  const op=(action,params={})=>pilot(profile,'sillage',action,JSON.stringify(params));
  const asyncOp=async(action,params)=>JSON.parse((await execFileAsync(pilotExe,['sillage',action,JSON.stringify(params)],
    {env:{...process.env,LOCALAPPDATA:profile},windowsHide:true,timeout:24000})).stdout);
  const get=()=>op('tabs.list').items;
  if(navigation){
    const state=status();
    assert.ok(state.installed && !state.online && !state.running);
    const catalog=pilot(profile,'list','sillage').map(x=>x.name);
    for (const action of ['state','tabs.list','tabs.open','tabs.close','tabs.navigate','performance.get'])assert.ok(catalog.includes(action));
    const instance=pilot(profile,'start','sillage').instance;
    assert.equal(instance.pid,status().instance.pid);
  }else execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',
    path.join(__dirname,'edge-pilot.ps1'),profile,'-Build',kind],{timeout:45000,stdio:'ignore'});
  const ready=status();
  assert.ok(ready.online && status().instance.pid===ready.instance.pid);
  const pid=sillageRoot(profile);
  assert.ok(pid>0 && fs.existsSync(path.join(profile,'Sillage/Navigation/Default')));
  const state=op('state');
  const mode=op('performance.get');
  const first=get();
  assert.ok(state.tabs===1 && first.length===1 && first[0].url===null && mode.light);
  const own=new Set([first[0].id]);
  const closeOne=id=>{
    assert.ok(own.has(id));
    op('tabs.close',{id,confirm:true});
    own.delete(id);
  };
  return {
    pid, nativePid:ready.instance.pid, product:'Sillage '+state.version, light:mode.light, list:get,
    go:(url,id=first[0].id)=>{assert.ok(own.has(id));return asyncOp('tabs.navigate',{id,url})},
    add:async url=>{
      const tab=await asyncOp('tabs.open',{url,active:false});
      own.add(tab.id);
      return tab.id;
    },
    closeOne,
    async finish(){
      if(!status().online) return;
      assert.equal(status().instance.pid,ready.instance.pid);
      const tabs=get();
      assert.ok(tabs.every(t=>own.has(t.id)), 'Un onglet étranger est ouvert');
      for(const {id} of tabs.reverse()){
        try { closeOne(id); }
        catch(e) {
          if (id!==first[0].id) throw e;
          await wait(500);
          if(status().online) throw e;
        }
      }
      await until(()=>!status().online && !sillageRoot(profile),'arrêt via RustPilot',75000);
    }
  };
}
async function edge(profile) {
  fs.mkdirSync(path.join(profile,'Default'));
  fs.writeFileSync(path.join(profile,'Default','Preferences'),JSON.stringify({
    signin:{allowed:false,allowed_on_next_startup:false},sync:{requested:false}
  }),{flag:'wx'});
  const child=spawn(engine.Edge,['--user-data-dir='+profile,...edgeFlags,'about:blank'],
    {stdio:'ignore',cwd:path.dirname(engine.Edge)});
  let cdp;
  const finish=async()=>{
    if(cdp) await cdp('Browser.close').catch(()=>{});
    const exited=()=>child.exitCode!==null || child.signalCode!==null;
    if(!exited()) await until(exited,'fin Edge',8500).catch(()=>child.kill());
    await until(exited,'arrêt du processus Edge de test');
  };
  try {
    cdp=await connect(profile,child);
    const list=async()=>(await cdp('Target.getTargets')).targetInfos
      .filter(x=>x.type==='page').map(x=>({id:x.targetId,url:x.url}));
    const first=await until(async()=>{
      const tabs=await list();
      return tabs.length===1 && tabs[0].url==='about:blank' && tabs[0].id;
    },'onglet Edge');
    return {
      pid:child.pid, product:(await cdp('Browser.getVersion')).product, list,
      go:async (url,targetId=first)=>{
        const {sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true});
        try { await cdp('Page.navigate',{url},sessionId); }
        finally { await cdp('Target.detachFromTarget',{sessionId}); }
      },
      add:async url=>(await cdp('Target.createTarget',{url,background:true})).targetId,
      closeOne:targetId=>cdp('Target.closeTarget',{targetId}),finish
    };
  } catch(e) { await finish(); throw e; }
}
async function verify(browser,urls) {
  const tabs=await browser.list();
  assert.ok(tabs.length===urls.length && urls.every(url=>tabs.some(t=>t.url===url)),
    'Onglets inattendus, '+tabs.length+' au lieu de '+urls.length);
  assert.ok(tabs.every(t=>!t.asleep));
}

function sampler(pid) {
  const proc=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',
    path.join(__dirname,'edge-memory.ps1'),'-RootId',String(pid)],
    {windowsHide:true,stdio:['pipe','pipe','inherit']});
  const line=readline.createInterface({input:proc.stdout});
  return {
    async read() {
      const result=once(line,'line',{signal:AbortSignal.timeout(9000)});
      proc.stdin.write('measure\n');
      const {timeMs,rows}=JSON.parse((await result)[0]);
      assert.ok(rows.some(x=>x.pid===pid) && rows.length>=3 && rows.every(x=>x.ramBytes>0 && x.privateBytes>0));
      const sum=k=>rows.reduce((n,r)=>n+r[k],0);
      return {timeMs,ramMiB:round(sum('ramBytes')/2**20),commitMiB:round(sum('privateBytes')/2**20),
        resident:probe?Object.fromEntries(rows.map(r=>[r.pid,round(r.ramBytes/2**20)])):undefined,
        processes:rows.length,cpu:rows.map(r=>[r.pid,r.cpuMs])};
    },
    close() { if (proc.exitCode===null) proc.stdin.end('quit\n'); }
  };
}
async function measure(browser,meter,urls) {
  await wait(2500);
  await verify(browser,urls);
  const frames = [];
  for(let i=0;i<3;i++) {
    if(i) await wait(urls.length===1 ? 450 : 1000);
    frames.push(await meter.read());
  }
  const [a,,b]=frames;
  if(navigation)await verify(browser,urls);
  if(browser.nativePid) assert.ok(frames.every(f=>f.cpu.some(([pid])=>pid===browser.nativePid)),'Hôte Rust absent du comptage');
  if(probe){
    const types=JSON.parse(ps(`
      $rows=@(Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe' OR Name='msedge.exe'" -Property CommandLine,ProcessId,Name |
        Where-Object { $_.ProcessId -in @(${b.cpu.map(([id])=>id).join(',')}) } | ForEach-Object {
          $role=$_.Name
          if ($_.CommandLine -match '--type=([^ ]+)') { $role=$Matches[1] }
          if ($_.CommandLine -match '--utility-sub-type=([^ ]+)') { $role=$Matches[1] }
          if ($_.CommandLine -match '--extension-process') { $role='extension' }
          if ($_.CommandLine -match '--top-chrome-webui') { $role='interface' }
          @{id=$_.ProcessId; role=$role}
        }); ConvertTo-Json -Compress -InputObject $rows`));
    b.roles=types;
    console.log(urls.length, types.map(r=>[r.role,b.resident[r.id]]).sort((a,b)=>b[1]-a[1]));
  }
  const before = new Map(a.cpu);
  const stable = b.cpu.length===a.cpu.length && b.cpu.every(([pid])=>before.has(pid));
  const cpuMs = stable ? b.cpu.reduce((s,[id,ms])=>s+ms-before.get(id),0) : null;
  return {tabs:urls.length,
    ramMiB:median(frames.map(x=>x.ramMiB)),commitMiB:median(frames.map(x=>x.commitMiB)),
    processes:median(frames.map(x=>x.processes)),idleCpuPct:stable?round(100*cpuMs/(b.timeMs-a.timeMs)/report.logical):null,
    frames};
}

async function article(browser,origin,tag,work=false,target){
  const key='/'+tag+(work?'-action':'');
  const url=origin+key;
  await browser.go(url,target);
  const data=await until(()=>loaded.get(key),'réception des mesures de la page',60000);
  if(!navigation && tag.endsWith('-warm')) console.log('Préchauffage',data);
  assert.ok(data.loadMs>0, JSON.stringify(data));
  return {url,data};
}
async function batch(browser,meter,first,sites,tag) {
  const keys=Array.from({length:10},(_,i)=>'/'+tag+'-'+i);
  const links=keys.map((key,i)=>sites[i%sites.length]+key);
  const opened=[];
  // La durée des commandes natives n'entre dans aucune mesure de vitesse.
  for(const url of links) {
    const sent=performance.now();
    opened.push(await browser.add(url));
    if(trio) await wait(Math.max(0,200-(performance.now()-sent)));
  }
  await until(()=>keys.every(k=>loaded.has(k)),'chargement des dix documents');
  const result=await measure(browser,meter,[first,...links]);
  result.loads=keys.map(k=>loaded.get(k).loadMs);
  if(navigation){
    result.readings=keys.map(k=>loaded.get(k));
    assert.ok(result.readings.every(r=>r.visible===false));
  }
  assert.ok(result.loads.every(ms=>Number.isFinite(ms)&&ms>0));
  return {result,last:opened.at(-1),close:async()=>{
    for(const id of opened) await browser.closeOne(id);
    await until(async()=>(await browser.list()).length===1,'fermeture du lot');
    await wait(900);
  }};
}

// Travail identique dans la page active, sans attendre les rafraîchissements
// de l'écran. Chaque itération rend un résultat contrôlable.
function workload() {
  const list=document.getElementById('list');
  const source=Array.from({length:6000},(_,i)=>({
    id:i, value:(i*971+143)%6271, name:'Publication '+(i+1)
  }));
  function js() {
    let check=0;
    for(let i=0;i<45;i++) {
      const rows=source.filter(x=>(x.id+i)%5!==0).sort((a,b)=>a.value-b.value);
      check+=rows[200+i].id+rows[4400-i].id;
    }
    return check;
  }
  function dom() {
    let check=0;
    for(let i=0;i<12;i++){
      const frag=document.createDocumentFragment();
      for (let k=0;k<450;k++){
        const row=source[(i*391+k*7)%source.length];
        const div=document.createElement('div');
        div.textContent=row.name+' — '+row.value;
        frag.appendChild(div);
      }
      list.replaceChildren(frag);
      check+=list.offsetHeight+list.lastElementChild.textContent.length;
    }
    return check;
  }
  const sample=fn=>{
    const checksum=fn(),times=[];
    for(let i=0;i<7;i++) {
      const start=performance.now(),value=fn();
      times.push(performance.now()-start);
      if (checksum!==value) throw Error('Travail variable');
    }
    return {checksum,times};
  };
  const visible=document.visibilityState;
  const result={js:sample(js),dom:sample(dom),visible,end:document.visibilityState};
  list.replaceChildren();
  return result;
}

async function trial(pair,kind,sites,profile) {
  if(kind!=='Edge') copySillage(profile,kind);
  const result={pair,kind};
  result.preLaunchCpuPct=await quiet(navigation?55:trio?38:45);
  const browser=kind==='Edge'?await edge(profile):await sillage(profile,kind);
  let meter;
  try {
    result.product=browser.product;
    result.modeLight=browser.light;
    const tag=path.basename(profile);
    console.log(kind,'contrôlé',browser.product);
    meter=sampler(browser.pid);
    const warm=await article(browser,sites[0],tag+'-warm');
    if(navigation){
      result.warm=warm.data;
      result.firstPage=await measure(browser,meter,[warm.url]);
      await wait(3000);
    }else await wait(6600);
    const sysBefore=system();
    await wait(1200);
    result.beforeCpuPct=usage(sysBefore,system());
    if(trio && result.beforeCpuPct>=55) result.afterWaitCpuPct=await quiet(navigation?55:45);
    const sys=system(),start=performance.now();
    let waitTotal=0,waitIdle=0;
    if(speedometer) {
      if(!(await article(browser,sites[0],tag+'-check')).data.visible)
        throw Error('Page masquée, test graphique exclu');
      const suite=await require('./edge-speedometer.cjs')();
      try {
        await browser.go(suite.url);
        const timeout=AbortSignal.timeout(240000);
        result.speedometer=await Promise.race([suite.result,once(timeout,'abort').then(()=>{throw Error('Speedometer hors délai')})]);
        assert.ok(result.speedometer.visible,'Speedometer masqué pendant le test');
        console.log('Speedometer', kind, result.speedometer);
      } finally { await suite.close(); }
    } else {
      const loads=[];
      let last;
      for(let i=0;i<7;i++){
        const {url,data}=await article(browser,sites[0],tag+'-read-'+i);
        loads.push(data);
        console.log('Navigation',i+1,round(data.loadMs),data.visible);
        if(i<6) await wait(220);
        else {
          if(navigation)result.readCpuPct=usage(sys,system());
          result.screen=data.screen;
          result.single=await measure(browser,meter,[url]);
          console.log('1 onglet',result.single.ramMiB);
          if(navigation){
            // Same visibility regardless of which window owns the foreground.
            const second=await browser.add(sites[1]+'/'+tag+'-second');
            await until(()=>loaded.has('/'+tag+'-second'),'second onglet');
            const bg=system();
            result.backgroundReadings=[];
            let current;
            for(let n=0;n<7;n++){
              current=await article(browser,sites[1],tag+'-bg-'+n,false,second);
              assert.equal(current.data.visible,false);
              result.backgroundReadings.push(current.data);
              if(n<6)await wait(220);
            }
            result.backgroundReadCpuPct=usage(bg,system());
            await verify(browser,[url,current.url]);
            await browser.closeOne(second);
            await until(async()=>(await browser.list()).length===1,'fin de lecture secondaire');
            await wait(900);
          }
          for(const mode of ['same','multi']) {
            const phase=system();
            const set=await batch(browser,meter,url,mode==='same'?[sites[1]]:sites.slice(1),tag+mode);
            if(navigation)set.result.cpuPct=usage(phase,system());
            last=set.last;
            result[mode]=set.result;
            console.log(mode,set.result.ramMiB);
            if(mode==='same') await set.close();
          }
        }
      }
      result.readings=loads;
      result.loadMs=round(median(loads.map(r=>r.loadMs)));
      result.fcpMs=loads.every(r=>r.fcpMs>0)?round(median(loads.map(r=>r.fcpMs))):null;
      if(trio) {
        const preWait=system();
        result.beforeWorkPct=await quiet(navigation?55:45);
        const postWait=system();
        waitTotal=postWait.total-preWait.total;
        waitIdle=postWait.idle-preWait.idle;
      }
      const workBefore=system();
      result.work=(await article(browser,sites[0],tag, true)).data.work;
      result.workCpuPct=usage(workBefore,system());
      console.log('Visibilité',loads.map(d=>d.visible),result.work.visible,result.work.end);
      for(const name of ['js','dom']) {
        const w=result.work[name];
        if(report.tests.length) assert.equal(w.checksum,report.tests[0].work[name].checksum);
        result[name+'Ms']=round(median(w.times));
      }
      if(trio) {
        // A separate repeat with visibility fixed by the native background-tab
        // API. Preserve the active tab and the same eleven origins.
        await browser.closeOne(last);
        await until(async()=>(await browser.list()).length===10,'remplacement du dernier onglet');
        const key='/'+tag+'-secondary-action';
        const before=system();
        await browser.add(sites[10]+key);
        const secondary=await until(()=>loaded.get(key),'répétition en arrière-plan',45000);
        assert.equal((await browser.list()).length,11);
        assert.equal(secondary.work.visible,'hidden');
        assert.equal(secondary.work.end,'hidden');
        result.background={work:secondary.work,cpuPct:usage(before,system())};
        for(const name of ['js','dom']){
          assert.equal(secondary.work[name].checksum,result.work[name].checksum);
          result.background[name+'Ms']=round(median(secondary.work[name].times));
        }
      }
      console.log(pair,kind,result.screen, 'lecture / FCP',result.loadMs,result.fcpMs,
        'MiB',result.single.ramMiB,result.same.ramMiB,result.multi.ramMiB,'JS / DOM',result.jsMs,result.domMs);
    }
    const end=system();
    result.systemWithWaitPct=usage(sys,end);
    result.systemCpuPct=usage(sys,{total:end.total-waitTotal,idle:end.idle-waitIdle});
    result.seconds=round((performance.now()-start)/1000);
    console.log('CPU PC',result.systemCpuPct,'%, durée',result.seconds,'s');
    return result;
  } catch(e) {
    console.error('Échec de mesure',kind,e);
    throw e;
  } finally {
    meter?.close();
    await browser.finish();
    const marker=path.basename(profile);
    assert.match(marker,/^edge-bench-[a-zA-Z0-9_-]+$/);
    await until(()=>!ps(`Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe' OR Name='msedge.exe'" -Property CommandLine,ProcessId | Where-Object { $_.CommandLine -like ('*'+$env:BENCH_MARK+'*') } | Select-Object -ExpandProperty ProcessId`,{BENCH_MARK:marker}),'fin des processus isolés',75000);
    result.closed=true;
  }
}
async function run(){
  console.log(file,report.versions,manifest.version);
  const status=pilot(null,'status','sillage');
  assert.ok(status.installed && (navigation || (!status.online && !status.running)),'Session Sillage existante');
  const actions=pilot(null,'list','sillage').map(x=>x.name);
  for(const cmd of ['tabs.list','tabs.navigate','tabs.open','tabs.close','performance.get','state']) assert.ok(actions.includes(cmd));
  const sites=await Promise.all(Array.from({length:11},(_,i)=>site(i)));
  if(resume){
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    for (const key of ['versions','extension','windows','cpu','node','speedometer','pairs','builds','protocol','edgeFlags','labels'])
      assert.deepEqual(saved[key],report[key]);
    assert.ok(!saved.finished && saved.tests.every(t=>t.closed));
    report.started=saved.started;
    report.tests=saved.tests;
  }
  for(let pair=1;pair<=pairs;pair++){
    const offset=(pair-1)%lineup.length;
    for(const kind of [...lineup.slice(offset),...lineup.slice(0,offset)]) {
      if(report.tests.some(t=>t.pair===pair && t.kind===kind)) continue;
      assert.deepEqual(versions(),report.versions,'Une installation a changé pendant les mesures');
      assert.equal(fingerprint(kind),builds[kind],'Build changé pendant les mesures');
      const profile=fs.mkdtempSync(path.join(cache,'edge-bench-'));
      const release=navigation&&kind!=='Edge'?isolatedRegistration(profile,kind):null;
      try {
        console.log(new Date().toISOString(),pair,kind,'préparation');
        report.tests.push(await trial(pair,kind,sites,profile));
        fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
      } finally {
        const resolved=fs.realpathSync(profile);
        assert.ok(path.dirname(resolved)===fs.realpathSync(cache) && /^edge-bench-[\w-]+$/.test(path.basename(resolved)));
        const active=ps(`Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe' OR Name='msedge.exe'" -Property CommandLine,ProcessId | Where-Object { $_.CommandLine -like ('*'+$env:BENCH_MARK+'*') } | Select-Object -ExpandProperty ProcessId`,{BENCH_MARK:path.basename(profile)});
        if (!active) {
          release?.();
          fs.rmSync(resolved,{recursive:true,maxRetries:6,retryDelay:300});
        }
        else console.error('Profil de test encore actif, conservé',resolved);
      }
    }
  }
  report.finished=new Date().toISOString();
  fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  for(const server of servers){
    server.close();
    server.closeAllConnections();
  }
});

