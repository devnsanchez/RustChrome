// Windows / Node 22+. Run tests/light-build.ps1 for each label first.
// Each run uses its own application, data root, pipe and native messaging name.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,execFile,execFileSync}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const {setTimeout:wait}=require('node:timers/promises');
const {once}=require('node:events');
const http=require('node:http'),assert=require('node:assert/strict');
const sha=file=>require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const cache=fs.realpathSync(path.resolve(__dirname,'../.cache'));
const cli=path.join(process.env.USERPROFILE,'.cargo/bin/rustpilot.exe');
const opts={windowsHide:true,timeout:30000,encoding:'utf8'};
const ps=(source,env={})=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',source],
  {...opts,env:{...process.env,...env}}).trim();
const med=v=>{const a=[...v].sort((a,b)=>a-b);return (a[a.length>>1]+a[(a.length-1)>>1])/2};
const r=x=>Math.round(x*100)/100;
const clock=()=>os.cpus().reduce(([idle,total],{times:t})=>[idle+t.idle,total+t.idle+t.user+t.sys+t.irq+t.nice],[0,0]);
const load=([i,t],[i2,t2]=clock())=>r(100*(1-(i2-i)/(t2-t)));
async function until(fn,ms=30000){
  const limit=Date.now()+ms;
  do {const value=await fn();if(value)return value;await wait(60);}while(Date.now()<limit);
  throw Error('Délai de contrôle dépassé');
}
async function quiet(){
  await until(async()=>{const t=clock();await wait(1300);const n=load(t);if(n<52)return true;console.log('Charge',n);await wait(1800);},240000);
}
const page=`<!doctype html><html lang="fr"><meta charset="utf-8"><title>Lecture locale</title>
<link rel="icon" href="data:,"><style>body{width:900px;margin:auto;font:16px/1.5 system-ui}
main{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}section{padding:14px;background:#eee;border-radius:8px}p{margin:4px}</style>
<h1>Essai local</h1><main></main><script>
const entered=performance.now();
document.querySelector('main').innerHTML=Array.from({length:120},(_,i)=>'<section><b>Article '+i+'</b><p>Un texte à lire et à classer dans la bibliothèque.</p><progress value="'+i%100+'" max="100"></progress></section>').join('');
const height=document.body.offsetHeight,built=performance.now();
addEventListener('load',()=>setTimeout(()=>{
  const n=performance.getEntriesByType('navigation')[0];
  const sample={load:n.loadEventEnd,visible:!document.hidden,request:n.requestStart,first:n.responseStart,response:n.responseEnd,entered,built,height,
    cards:document.querySelectorAll('progress').length,unload:n.unloadEventStart,paint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime};
  navigator.sendBeacon('/ok'+location.pathname,JSON.stringify(sample));
},100));
</script></html>`;
async function site(host,events){
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method==='POST' && req.url.startsWith('/ok/')){
      let body='';
      req.on('data',c=>{if(body.length<4096)body+=c});
      req.on('end',()=>{try{events.set(req.url.slice(4),JSON.parse(body))}catch{}res.writeHead(204);res.end()});
    }else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page)}
  });
  server.listen(0,host);await once(server,'listening');
  return {server,origin:'http://'+host+':'+server.address().port};
}
function meter(pid,host){
  const sampler=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'edge-memory.ps1'),'-RootId',String(pid)],
    {windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=require('node:readline').createInterface({input:sampler.stdout});
  return {async read(){
    const next=once(lines,'line',{signal:AbortSignal.timeout(20000)});
    sampler.stdin.write('measure\n');
    const {rows}=JSON.parse((await next)[0]);
    assert.ok(rows.some(t=>t.pid===pid)&&rows.some(t=>t.pid===host));
    const sum=k=>r(rows.reduce((a,t)=>a+t[k],0)/2**20);
    return {ram:sum('ramBytes'),commit:sum('privateBytes'),processes:rows.length};
  },close(){sampler.stdin.end('quit\n')}};
}
async function run(label){
  assert.match(label,/^[a-z][a-z0-9]{0,20}$/);
  const compiled=path.join(cache,'light-'+label);
  const native='fr.sillage.lighttest_'+label;
  const hostKey='HKCU:\\Software\\Chromium\\NativeMessagingHosts\\'+native;
  const registry=script=>ps("$ErrorActionPreference='Stop'; $key=$env:TEST_REG; "+script,{TEST_REG:hostKey});
  assert.equal(registry('Test-Path -LiteralPath $key'),'False');
  const personal=()=>ps("(Get-Item -LiteralPath 'HKCU:\\Software\\Chromium\\NativeMessagingHosts\\fr.sillage.browser').GetValue('')");
  const saved=personal();
  assert.ok(saved && fs.readFileSync(path.join(compiled,'extension/worker.js'),'utf8').includes("'"+native+"'"));
  const app=require('./installed.cjs');
  const trial={label,started:new Date().toISOString(),exe:sha(path.join(compiled,'RustChrome.exe')),bench:sha(__filename),engine:sha(path.join(app,'engine/Chrome-bin/RustChrome.exe'))};
  const profile=fs.mkdtempSync(path.join(cache,'sillage-run-'));
  const root=path.join(profile,'Programs/Sillage');
  fs.mkdirSync(root,{recursive:true});
  const sites=[],events=new Map(),owned=new Set();
  const env={...process.env,LOCALAPPDATA:profile};
  const command=async(...args)=>JSON.parse((await execute(cli,args,{...opts,env})).stdout);
  const status=()=>command('status','sillage');
  const op=(action,data={})=>command('sillage',action,JSON.stringify(data));
  const tabs=async()=>(await op('tabs.list')).items;
  const close=async id=>{assert.ok(owned.has(id));await op('tabs.close',{id,confirm:true});owned.delete(id)};
  const rootIds=()=>ps(`Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe'" -Property ExecutablePath,ProcessId,CommandLine | Where-Object { $_.ExecutablePath -like ($env:TEST_APP+'\\*') -and $_.CommandLine -notmatch ' --type=' } | ForEach-Object { $_.ProcessId }`,{TEST_APP:root});
  let first,pid,sampler;
  try{
    for(const entry of ['engine','extension','RustChrome.exe'])fs.cpSync(path.join(entry==='engine'?app:compiled,entry),path.join(root,entry),
      {recursive:true,filter:f=>{assert.ok(!fs.lstatSync(f).isSymbolicLink());return true}});
    assert.equal(sha(path.join(root,'RustChrome.exe')),trial.exe);
    for(let i=1;i<=11;i++)sites.push(await site('127.0.0.'+i,events));
    const initial=await status();
    assert.ok(initial.installed&&!initial.online&&!initial.running);
    const catalog=await command('list','sillage');
    for(const cmd of ['tabs.navigate','tabs.list','tabs.open','tabs.close','performance.get','tabs.duplicate','tabs.update'])assert.ok(catalog.some(a=>a.name===cmd));
    await quiet();
    console.log(label,'démarrage');
    const launch=performance.now();
    const started=await command('start','sillage');
    const ready=await status();
    assert.ok(ready.online&&ready.instance.pid===started.instance.pid);
    pid=ready.instance.pid;
    trial.pilotMs=r(performance.now()-launch);
    const originals=await tabs();
    assert.ok(originals.length===1 && originals[0].url===null);
    first=originals[0].id;owned.add(first);
    const rootPid=Number(ps(`Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe'" -Property ExecutablePath,ProcessId,CommandLine |
      Where-Object { $_.ExecutablePath -eq $env:TEST_BIN -and $_.CommandLine -notmatch ' --type=' } | ForEach-Object { $_.ProcessId }`,
      {TEST_BIN:path.join(root,'engine/Chrome-bin/RustChrome.exe')}));
    assert.ok(rootPid>0 && (await op('performance.get')).light);
    sampler=meter(rootPid,pid);
    const measure=async(key,count)=>{
      await wait(3000);
      const list=await tabs();
      assert.ok(list.length===count&&list.every(t=>owned.has(t.id)&&!t.asleep));
      const samples=[await sampler.read()];
      for(let i=0;i<2;i++){await wait(550);samples.push(await sampler.read())}
      const item={samples};
      for(const field of ['ram','commit','processes'])item[field]=med(samples.map(x=>x[field]));
      trial[key]=item;console.log(label,key,item.ram,item.processes);
    };
    await measure('home',1);
    const start=clock();
    const read=async n=>{
      const key='page-'+n;
      await op('tabs.navigate',{id:first,url:sites[0].origin+'/'+key});
      const data=await until(()=>events.get(key));
      assert.ok(data.cards===120&&data.height>0&&data.load>0);
      return data;
    };
    trial.warm=await read('warm');
    await wait(2200);
    trial.pages=[];
    const before=clock();
    for(let i=0;i<7;i++){trial.pages.push(await read(i));await wait(180)}
    trial.pageCpu=load(before);
    trial.pageMs=r(med(trial.pages.map(x=>x.load)));
    console.log(label,trial.pageMs,'ms',trial.pages.map(x=>Number(x.visible)).join(''));
    await measure('single',1);
    for(const key of ['same','multi']){
      const phase=clock(),ids=[];
      for(let i=0;i<10;i++){
        const url=sites[key==='same'?1:i+1].origin+'/'+key+i;
        const t=performance.now();
        const tab=await op('tabs.open',{url,active:false});
        owned.add(tab.id);ids.push(tab.id);
        await wait(Math.max(0,200-(performance.now()-t)));
      }
      const loads=await Promise.all(ids.map((_,i)=>until(()=>events.get(key+i))));
      assert.ok(loads.every(x=>x.cards===120&&x.load>0&&!x.visible));
      const cpu=load(phase);
      await measure(key,11);
      trial[key].cpu=cpu;trial[key].loads=loads;
      trial[key].pageMs=r(med(loads.map(x=>x.load)));
      for(const id of ids)await close(id);
      await until(async()=>(await tabs()).length===1);
    }
    trial.cpu=load(start);
  }finally{
    for(const {server} of sites){server.close();server.closeAllConnections()}
    sampler?.close();
    if(pid && (await status()).instance?.pid===pid){
      const list=await tabs();
      assert.ok(list.every(t=>owned.has(t.id)));
      for(const t of list.filter(t=>t.id!==first))await close(t.id);
      if(owned.has(first))await close(first).catch(async e=>{await wait(800);if((await status()).online)throw e});
    }
    await until(async()=>!(await status()).online&&!rootIds(),45000);
    assert.ok(fs.realpathSync(profile)===profile&&path.dirname(profile)===cache&&/^sillage-run-[\w-]+$/.test(path.basename(profile)));
    if(registry('Test-Path -LiteralPath $key')==='True'){
      const expected=path.join(profile,'Sillage/native.json');
      assert.equal(registry("(Get-Item -LiteralPath $key).GetValue('')"),expected);
      ps(`$ErrorActionPreference='Stop';$key=$env:TEST_REG; $v=Get-Item -LiteralPath $key
        if($v.PSChildName -notmatch '^fr\\.sillage\\.lighttest_[a-z0-9]+$' -or $v.ValueCount -ne 1 -or $v.SubKeyCount -ne 0 -or $v.GetValue('') -ne $env:TEST_MANIFEST){throw 'Unexpected registration'}
        Remove-Item -LiteralPath $key`,{TEST_REG:hostKey,TEST_MANIFEST:expected});
    }
    assert.equal(personal(),saved);
    fs.rmSync(profile,{recursive:true,maxRetries:5,retryDelay:300});
  }
  trial.finished=new Date().toISOString();
  const file=path.join(cache,'light-'+label+'-'+Date.now()+'.json');
  fs.writeFileSync(file,JSON.stringify(trial,null,2)+'\n');
  console.log(file,trial.cpu,trial.same.pageMs,trial.multi.pageMs);
}
(async()=>{for(const label of process.argv.slice(2))await run(label)})().catch(err=>{console.error(err);process.exitCode=1});
