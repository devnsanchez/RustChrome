// Windows, Node 22+. node tests/perf.cjs [.|dist/RustChrome] [--flags du candidat]
// SILLAGE_PERF_PAIRS=3, SILLAGE_PERF_MULTI=1 ajoute dix sites de bouclage distincts.
// SILLAGE_PERF_WARM=1 relance le profil après préchauffage et écrit perf-warm.json.
// SILLAGE_PERF_RESUME=1 conserve les paires terminées d'une série interrompue.
// Le lanceur Rust n'est jamais exécuté. Aucun profil permanent, aucun réglage HKCU.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const {createHash} = require('node:crypto');

const base = path.resolve(process.argv[2] || '.');
const engine = path.join(base,'engine/Chrome-bin/RustChrome.exe');
const ext = path.join(base,'extension');
const cache = path.resolve(__dirname,'../.cache');
const warm = process.env.SILLAGE_PERF_WARM === '1';
const file = path.join(cache,warm?'perf-warm.json':'perf.json');
const pairs = Number(process.env.SILLAGE_PERF_PAIRS || 3);
const multi = process.env.SILLAGE_PERF_MULTI === '1';
const flags = process.argv.length > 3 ? process.argv.slice(3) :
  ['--process-per-site','--disable-background-mode','--renderer-process-limit=4'];
const common = ['--no-first-run','--no-default-browser-check','--lang=fr','--class=RustChrome'];
const manifest = JSON.parse(fs.readFileSync(path.join(ext,'manifest.json'),'utf8'));
const id = createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32)
  .replace(/./g,x=>String.fromCharCode(parseInt(x,16)+97));
const extension = 'chrome-extension://' + id + '/';
const median = values => {
  const v = [...values].sort((a,b)=>a-b);
  return (v[Math.floor(v.length/2)] + v[Math.floor((v.length-1)/2)])/2;
};
const rounded = n => Math.round(n*10)/10;
const mib = n => rounded(n/1024/1024);
const servers = [];
const report = {
  bundle:path.relative(path.join(__dirname,'..'),base) || '.', extensionVersion:manifest.version,
  windows:os.release(), node:process.version, date:new Date().toISOString(),
  methodology:{
    stages:'home = un nouvel onglet. same = accueil + dix onglets du même site. multi = accueil + dix origines sur des IP de bouclage distinctes.',
    loadMs:'Création du processus jusqu’au titre RustChrome, puis ouverture simultanée et contrôle du chargement des dix documents par CDP.',
    memory:'Somme Get-Process sur les descendants Windows, racine comprise. Le working set cumulé peut compter plusieurs fois la mémoire partagée.',
    aggregation:'Profils indépendants, ordre alterné. Médiane de trois relevés après une pause de 2,4 s, puis médiane des essais par configuration.'
  },
  common, flags, pairs, multi, warm, tests:[], summary:{}
};
assert.equal(process.platform,'win32');
assert.ok(Number.isInteger(pairs) && pairs>0 && pairs<=50);
assert.ok(fs.existsSync(engine));
for (const flag of flags) {
  assert.match(flag,/^--[a-z][a-z0-9-]*(?:=[a-zA-Z0-9_.,:-]+)?$/);
  assert.doesNotMatch(flag,/^--(?:user-data-dir|profile-directory|load-extension|remote-debugging|no-sandbox|disable-web-security|headless)/);
}

async function until(fn, description, ms=20000) {
  const deadline=performance.now()+ms;
  do {
    const value = await fn();
    if (value) return value;
    await delay(50);
  } while (performance.now()<deadline);
  throw Error('Délai dépassé, '+description);
}

// CDP brut, sans les options de lancement ou les scripts injectés de Playwright.
async function connect(profile,child) {
  const portFile = path.join(profile,'DevToolsActivePort');
  const endpoint = await until(()=>{
    assert.equal(child.exitCode,null,'Arrêt prématuré du moteur');
    if (!fs.existsSync(portFile)) return false;
    const [port,route] = fs.readFileSync(portFile,'utf8').trim().split(/\r?\n/);
    if (/^\d+$/.test(port) && /^\/devtools\/browser\/[\da-f-]+$/.test(route))
      return 'ws://127.0.0.1:'+port+route;
  },'démarrage CDP');
  const socket = new WebSocket(endpoint);
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message',e=>{
    const packet=JSON.parse(e.data);
    if (packet.id) pending.get(packet.id)?.(packet);
  });
  socket.addEventListener('close',()=>{for(const respond of pending.values()) respond({error:{message:'CDP fermé'}})});
  await Promise.race([once(socket,'open',{signal:AbortSignal.timeout(7000)}),once(socket,'error').then(()=>{throw Error('Connexion CDP refusée')})]);
  return (method,params={},sessionId) => new Promise((resolve,reject)=>{
    const id=++sequence;
    const timeout=setTimeout(()=>{pending.delete(id);reject(Error('CDP sans réponse '+method))},12000);
    pending.set(id,packet=>{
      clearTimeout(timeout);
      pending.delete(id);
      if (packet.error) reject(Error(method+' '+packet.error.message));
      else resolve(packet.result);
    });
    socket.send(JSON.stringify({id,method,params,sessionId}));
  });
}

async function localSite(index) {
  const host='127.0.0.'+(index+1);
  const text='<p>Le navigateur affiche ce texte de mesure dans un onglet local. Une page identique est servie à chaque essai, sans ressource externe.</p>'.repeat(100);
  const server=http.createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    res.setHeader('cache-control','no-store');
    res.end('<!doctype html><meta charset="utf-8"><title>RustChrome local</title><article>'+text+'</article>');
  });
  servers.push(server);
  server.listen(0,host);
  await once(server,'listening');
  return 'http://'+host+':'+server.address().port+'/';
}

// Construire l'arbre par parenté Windows, sans inspecter les profils voisins.
// SystemInfo.getProcessInfo donne les types CDP des PID de cette instance.
function processes(root, samples=1, observed=[], profileMarker='') {
  assert.ok(Number.isSafeInteger(root) && root>0);
  assert.ok(observed.every(key=>/^\d+-\d+$/.test(key)));
  if(profileMarker) assert.match(profileMarker,/^perf-profile-[a-zA-Z0-9_-]+$/);
  const ps = String.raw`
$ErrorActionPreference='Stop'
$rootId=ROOT_ID
$profileMarker='PROFILE_MARKER'
$frames=foreach($step in 1..SAMPLES){
  $nodes=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate
  $identity=@{}; $birth=@{}; $family=@{}
  foreach($node in $nodes){
    if($node.CreationDate){
      $birth[[int]$node.ProcessId]=$node.CreationDate.Ticks
      $identity[[int]$node.ProcessId]=[string]$node.ProcessId+'-'+[string]$node.CreationDate.Ticks
    }
  }
  if($profileMarker){
    # Un PID seul peut déjà avoir été réattribué à un autre programme.
    $previousIds=@(PREVIOUS_IDS)
    foreach($key in $identity.Keys){if($previousIds -contains $identity[$key]){$family[$key]=$true}}
    Get-CimInstance Win32_Process -Filter "Name='RustChrome.exe' AND CommandLine LIKE '%$profileMarker%'" -Property ProcessId | ForEach-Object {$family[[int]$_.ProcessId]=$true}
  }else{$family[$rootId]=$true}
  do {
    $previous=$family.Count
    foreach($node in $nodes){
      $parent=[int]$node.ParentProcessId
      # Windows conserve l'ancien ParentProcessId même après réattribution du numéro.
      if($family.ContainsKey($parent) -and $birth[[int]$node.ProcessId] -ge $birth[$parent]){
        $family[[int]$node.ProcessId]=$true
      }
    }
  } while($family.Count -gt $previous)
  $rows=@(if($family.Count){Get-Process -Id ([int[]]$family.Keys) -ErrorAction SilentlyContinue | ForEach-Object {
    [PSCustomObject]@{pid=$_.Id;identity=$identity[$_.Id];privateBytes=$_.PrivateMemorySize64;workingSetBytes=$_.WorkingSet64}
  }})
  [PSCustomObject]@{rows=$rows}
  if($step -lt SAMPLES){Start-Sleep -Milliseconds 350}
}
ConvertTo-Json -InputObject @($frames) -Compress -Depth 4
`.replaceAll('ROOT_ID',String(root)).replaceAll('SAMPLES',String(samples))
  .replace('PROFILE_MARKER',profileMarker).replace('PREVIOUS_IDS',observed.map(key=>"'"+key+"'").join(','));
  return JSON.parse(execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',ps],
    {windowsHide:true,encoding:'utf8',timeout:20000}).trim());
}

async function measure(cdp,root,tabs,loadMs) {
  await delay(2400);
  const get = async () => (await cdp('SystemInfo.getProcessInfo')).processInfo;
  const before = await get();
  const frames = processes(root,3);
  const after = await get();
  const types = new Map([...before,...after].map(p=>[p.id,p.type.toLowerCase()]));
  assert.equal(types.get(root),'browser');
  const samples = frames.map(({rows})=>{
    const sum = key => rows.reduce((n,row)=>n+row[key],0);
    for(const row of rows) row.type=types.get(row.pid)||'other';
    assert.ok(rows.some(row=>row.pid===root));
    assert.ok(rows.some(row=>row.type==='renderer'));
    const privateBytesFor = type => rows.filter(row=>row.type===type).reduce((n,row)=>n+row.privateBytes,0);
    return {processes:rows.length,renderers:rows.filter(r=>r.type==='renderer').length,
      rendererPrivateBytes:privateBytesFor('renderer'),gpuPrivateBytes:privateBytesFor('gpu'),
      privateBytes:sum('privateBytes'),workingSetBytes:sum('workingSetBytes'),rows};
  });
  const result={tabs,loadMs:rounded(loadMs),samples};
  for (const key of metrics) result[key]=median(samples.map(s=>s[key]));
  return result;
}

async function openTabs(cdp,sites) {
  const start = performance.now();
  const ids = await Promise.all(Array.from({length:10},async (_,i)=>{
    const url = sites[i%sites.length]+'onglet-'+i;
    const {targetId} = await cdp('Target.createTarget',{url,background:true});
    const {sessionId} = await cdp('Target.attachToTarget',{targetId,flatten:true});
    try {
      await until(async()=>{
        const {result} = await cdp('Runtime.evaluate',{expression:"document.readyState === 'complete' && document.querySelectorAll('article p').length === 100"},sessionId);
        return result.value;
      },'chargement des paragraphes');
    } finally { await cdp('Target.detachFromTarget',{sessionId}) }
    return targetId;
  }));
  const loadMs = performance.now()-start;
  assert.equal((await cdp('Target.getTargets')).targetInfos.filter(t=>t.type==='page').length,11);
  return {ids,loadMs};
}
const metrics = ['privateBytes','workingSetBytes','rendererPrivateBytes','gpuPrivateBytes','renderers','processes'];
const display = result => ({
  privateMiB:mib(result.privateBytes), workingSetMiB:mib(result.workingSetBytes),
  rendererPrivateMiB:mib(result.rendererPrivateBytes), gpuPrivateMiB:mib(result.gpuPrivateBytes),
  renderers:result.renderers, processes:result.processes, loadMs:rounded(result.loadMs)
});

async function launch(pair,kind,sites,profile,prepare) {
  // Ne jamais réutiliser l'adresse CDP du lancement de préchauffage.
  fs.rmSync(path.join(profile,'DevToolsActivePort'),{force:true});
  const args=['--user-data-dir='+profile,'--load-extension='+ext,...common,'--remote-debugging-port=0'];
  if (kind==='candidate') args.push(...flags);
  const start=performance.now();
  const child=spawn(engine,args,{cwd:base,windowsHide:true,stdio:'ignore'});
  const result={pair,kind,pid:child.pid};
  let cdp;
  try {
    cdp = await connect(profile,child);
    const home = await until(async()=>{
      const pages=(await cdp('Target.getTargets')).targetInfos.filter(t=>t.type==='page');
      return pages.length===1 && pages[0].title.includes('RustChrome') && pages[0].url.startsWith(extension);
    },'nouvel onglet RustChrome');
    assert.ok(home);
    const startup=performance.now()-start;
    report.chromium=(await cdp('Browser.getVersion')).product;
    if (prepare) {
      await delay(12000);
      let quiet=0;
      await until(async()=>{
        await delay(750);
        const {processInfo}=await cdp('SystemInfo.getProcessInfo');
        quiet=processInfo.some(p=>/unzip|quarantine/i.test(p.type))?0:quiet+1;
        return quiet>=3;
      },'stabilisation du profil',40000);
      result.preparationMs=rounded(performance.now()-start);
      console.log(pair,kind,'préchauffage terminé',result.preparationMs,'ms');
      return result;
    }
    result.home=await measure(cdp,child.pid,1,startup);
    console.log(pair,kind,'accueil',display(result.home));
    const same=await openTabs(cdp,[sites[0]]);
    result.same=await measure(cdp,child.pid,11,same.loadMs);
    console.log(pair,kind,'même site',display(result.same));
    if (multi) {
      await Promise.all(same.ids.map(targetId=>cdp('Target.closeTarget',{targetId})));
      await until(async()=> (await cdp('Target.getTargets')).targetInfos.filter(t=>t.type==='page').length===1,'fermeture des dix onglets');
      const mixed=await openTabs(cdp,sites);
      result.multi=await measure(cdp,child.pid,11,mixed.loadMs);
      console.log(pair,kind,'dix sites',display(result.multi));
    }
    return result;
  } finally {
    if (cdp) await cdp('Browser.close').catch(()=>{});
    const exited=()=>child.exitCode!==null || child.signalCode!==null;
    if(!exited()) await until(exited,'fermeture du navigateur',7000).catch(()=>child.kill());
    await until(exited,'arrêt du processus de test');
    // Vérifier également les petits-enfants dont le parent intermédiaire a déjà quitté.
    const observed = new Set([result.home,result.same,result.multi].filter(Boolean)
      .flatMap(stage=>stage.samples.flatMap(frame=>frame.rows.map(row=>row.identity))).filter(Boolean));
    await until(()=>{
      result.residualPids=processes(child.pid,1,[...observed],path.basename(profile))[0].rows.map(r=>r.pid);
      return result.residualPids.length===0;
    },'processus résiduels du test',20000);
  }
}

async function trial(pair,kind,sites) {
  const profile=fs.mkdtempSync(path.join(cache,'perf-profile-'));
  try {
    const preparation=warm ? await launch(pair,kind,sites,profile,true) : undefined;
    const result=await launch(pair,kind,sites,profile,false);
    if(preparation) result.preparation=preparation;
    return result;
  } finally {
    const resolved=fs.realpathSync(profile);
    assert.ok(path.dirname(resolved)===fs.realpathSync(cache) && path.basename(resolved).startsWith('perf-profile-'));
    fs.rmSync(resolved,{recursive:true,maxRetries:5,retryDelay:200});
  }
}

function summarize() {
  for (const scenario of multi?['home','same','multi']:['home','same']) {
    const summary={};
    for (const kind of ['base','candidate']) {
      const trials=report.tests.filter(t=>t.kind===kind);
      if (!trials.length) continue;
      const stats={};
      for (const key of [...metrics,'loadMs'])
        stats[key]=median(trials.map(t=>t[scenario][key]));
      summary[kind]=display(stats);
    }
    if (summary.candidate) {
      summary.privateChangePercent=rounded(100*(summary.candidate.privateMiB/summary.base.privateMiB-1));
      summary.workingSetChangePercent=rounded(100*(summary.candidate.workingSetMiB/summary.base.workingSetMiB-1));
    }
    report.summary[scenario]=summary;
  }
  fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
}
async function run(){
  fs.mkdirSync(cache,{recursive:true});
  try {
    let completed=0;
    if(process.env.SILLAGE_PERF_RESUME==='1'){
      const previous=JSON.parse(fs.readFileSync(file,'utf8'));
      for(const field of ['bundle','extensionVersion','windows','node','common','flags','pairs','multi','warm'])
        assert.deepEqual(previous[field],report[field]);
      assert.ok(Date.now()-Date.parse(previous.date)<1800000,'Recommencer la série après trente minutes');
      completed=Math.floor(previous.tests.length/2);
      assert.ok(completed<pairs,'Série déjà terminée');
      report.date=previous.date;
      report.tests=previous.tests.slice(0,completed*2);
      for(const sample of report.tests){
        assert.deepEqual(sample.residualPids,[]);
        if(warm)assert.deepEqual(sample.preparation.residualPids,[]);
      }
      console.log('Paires terminées conservées',completed);
    }
    const sites=await Promise.all(Array.from({length:multi?10:1},(_,i)=>localSite(i)));
    for(let pair=completed+1;pair<=pairs;pair++){
      for(const kind of pair%2 ? ['base','candidate'] : ['candidate','base']){
        report.tests.push(await trial(pair,kind,sites));
        summarize();
      }
    }
    console.log(JSON.stringify(report.summary,null,2));
  } finally { for(const server of servers)server.close() }
}
run().catch(e=>{console.error(e);process.exitCode=1});
