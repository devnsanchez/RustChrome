// Manual diagnostic. Chromium can refuse tabs.back after API-only navigations.
// A failure is reported, not counted as confirmation of history restoration.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync,execFile } = require('node:child_process');
const execute = require('node:util').promisify(execFile);
const {setTimeout: wait} = require('node:timers/promises');
const {once} = require('node:events');
const cli=path.join(process.env.USERPROFILE,'.cargo/bin/rustpilot.exe');
const installed=require('./installed.cjs');
const cache=fs.realpathSync(path.resolve(__dirname,'../.cache'));
const options={windowsHide:true,encoding:'utf8',timeout:35000};
async function command(dir,...args) {
  const env=dir?{...process.env,LOCALAPPDATA:dir}:process.env;
  return JSON.parse((await execute(cli,args,{...options,env})).stdout);
}
async function run(){
  const initial=await command(null,'status','sillage');
  assert.ok(initial.installed && !initial.running && !initial.online);
  const catalog=await command(null,'list','sillage');
  for(const name of ['tabs.list','tabs.navigate','tabs.back','tabs.forward','tabs.close','performance.get'])
    assert.ok(catalog.some(a=>a.name===name));
  const root=fs.mkdtempSync(path.join(cache,'edge-bench-'));
  const dir=path.join(root,'Programs/Sillage');
  const status=()=>command(root,'status','sillage');
  const op=(action,args={})=>command(root,'sillage',action,JSON.stringify(args));
  const tabs=async()=>(await op('tabs.list')).items;
  const events=[];
  const server=http.createServer((req,res)=>{
    if(req.method==='POST' && req.url==='/event') {
      let body='';
      req.on('data',c=>{if(body.length<512)body+=c});
      req.on('end',()=>{try{events.push(JSON.parse(body))}catch{}res.writeHead(204);res.end()});
      return;
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Cache-Control','private,max-age=60');
    res.end(`<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
      <title>Historique local</title><p>Vérification de la navigation</p>
      <script>
      addEventListener('pageshow',e=>{
        navigator.sendBeacon('/event',JSON.stringify({page:location.pathname,cache:e.persisted,history:history.length}));
      });
      </script>`);
  });
  let first,pid;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const urls=['/a','/b','/c'].map(p=>origin+p);
  try{
    fs.mkdirSync(dir,{recursive:true});
    for(const entry of ['RustChrome.exe','extension','engine']) fs.cpSync(path.join(installed,entry),path.join(dir,entry),
      {recursive:true,filter:f=>{assert.ok(!fs.lstatSync(f).isSymbolicLink());return true}});
    await execute('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'edge-pilot.ps1'),root],{...options,timeout:60000});
    const ready=await status();
    assert.ok(ready.online);
    pid=ready.instance.pid;
    const start=await tabs();
    assert.ok(start.length===1 && start[0].url===null);
    first=start[0].id;
    const mode=await op('performance.get');
    assert.ok(mode.light && mode.processes>0 && mode.measured>0);
    for(const [operation,index] of [['navigate',0],['navigate',1],['navigate',2],['back',1],['back',0],['forward',1],['forward',2]]){
      const offset=events.length, url=urls[index];
      await op('tabs.'+operation,operation==='navigate'?{id:first,url}:{id:first});
      for(let n=0;n<250 && events.length===offset;n++)await wait(80);
      await wait(600);
      const current=await tabs();
      assert.equal(current.length,1);
      assert.equal(current[0].url,url);
      assert.equal(events.length,offset+1);
      const event=events[offset];
      console.log(operation,event);
      assert.equal(event.page,new URL(url).pathname);
      assert.ok(event.history>=3);
    }
  }finally{
    server.close();server.closeAllConnections();
    if(first && (await status()).instance?.pid===pid){
      const current=await tabs();
      assert.ok(current.length===1 && current[0].id===first && (current[0].url===null || urls.includes(current[0].url)));
      await op('tabs.close',{id:first,confirm:true}).catch(async e=>{await wait(1000);if((await status()).online)throw e});
    }
    const active=()=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      `Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe'" -Property CommandLine,ProcessId | Where-Object { $_.CommandLine -like ('*'+$env:TEST_NAME+'*') } | Select-Object -ExpandProperty ProcessId`],
      {...options,env:{...process.env,TEST_NAME:path.basename(root)}}).trim();
    for(let i=0;i<20 && active();i++)await wait(800);
    assert.ok(!active() && !(await status()).online);
    assert.ok(fs.realpathSync(root)===root && path.dirname(root)===cache && /^edge-bench-[\w-]+$/.test(path.basename(root)));
    fs.rmSync(root,{recursive:true,maxRetries:5,retryDelay:400});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
