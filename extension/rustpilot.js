// Isolated native port. No content script, DOM automation or page-supplied commands.
import {candidate, park, sleepEnabled} from './sleep.js';
import {adBlockStatus,configureAdBlock} from './ads/control.js';

function demand(ok, why = 'Paramètre incorrect.') {
  if (!ok) throw Error(why);
}
function number(id) {
  demand(Number.isSafeInteger(id) && id >= 0);
  return id;
}
function address(raw) {
  demand(typeof raw === 'string' && raw.length < 8192);
  const u = new URL(raw);
  demand(['http:', 'https:'].includes(u.protocol) && !u.username && !u.password,
    'Adresse web sans identifiants requise.');
  for (const fields of [u.searchParams, ...u.hash.slice(1).split('?').map(p => new URLSearchParams(p))]) {
    for (const k of fields.keys()) demand(!/^(code|codechallenge|token|accesstoken|refreshtoken|idtoken|password|passwd|clientsecret|apikey|xamzsignature|redirecturi)$/i.test(k.replace(/[_-]/g,'')), 'Lien sensible exclu.');
  }
  return u.href;
}
function visible(raw) {
  try {
    const u = new URL(address(raw));
    return u.origin + u.pathname;
  } catch { return null; }
}
const tabInfo = t => ({
  id:t.id, window:t.windowId, index:t.index, active:t.active, pinned:t.pinned,
  group:t.groupId, muted:t.mutedInfo?.muted, audible:t.audible, asleep:t.discarded,
  title:t.title?.slice(0,512), url:visible(t.url)
});
async function tab(id) {
  const item = await chrome.tabs.get(number(id));
  demand(item && !item.incognito, 'Onglet indisponible.');
  return item;
}
async function normal(id) {
  const w = await chrome.windows.get(number(id));
  demand(!w.incognito && w.type === 'normal','Fenêtre indisponible.');
  return w.id;
}
async function group(id) {
  const g = await chrome.tabGroups.get(number(id));
  await normal(g.windowId);
  return g;
}
async function tabs(ids) {
  demand(Array.isArray(ids) && ids.length && ids.length<=500);
  const items = await Promise.all(ids.map(tab));
  demand(items.every(t=>t.windowId===items[0].windowId));
  return items.map(t=>t.id);
}
const ordinary = async()=> (await chrome.tabs.query({windowType:'normal'})).filter(t=>!t.incognito);
function page(items, p, project) {
  const offset = number(p.offset ?? 0), limit = number(p.limit ?? 100);
  demand(limit > 0 && limit <= 500);
  const rows=items.slice(offset,offset+limit);
  return {total:items.length,offset,items:project?rows.map(project):rows};
}
function pick(p,keys) {
  return Object.fromEntries(keys.filter(k=>p[k]!==undefined).map(k=>[k,p[k]]));
}
function confirmed(p) { demand(p.confirm===true,'Confirmation explicite requise.'); }
const spacesInfo = data => data.map(({id,name,revision,tabs})=>({id,name,revision,count:tabs.length}));
async function capture(p) {
  if (p.window!==undefined) await normal(p.window);
  const items = (await ordinary()).filter(t=>p.window===undefined || t.windowId===p.window);
  const windows = new Map(), groups = new Map(), saved = [];
  for (const t of items.sort((a,b)=>a.windowId-b.windowId || a.index-b.index)) {
    let url;
    try { url = address(t.url); } catch { continue; }
    if (!windows.has(t.windowId)) windows.set(t.windowId,windows.size);
    if (t.groupId>=0 && !groups.has(t.groupId)) {
      const g = await group(t.groupId);
      groups.set(g.id,{id:groups.size,title:g.title||'',color:g.color,collapsed:g.collapsed});
    }
    saved.push({title:(t.title||url).slice(0,500),url,window:windows.get(t.windowId),
      active:!!t.active,pinned:!!t.pinned,group:groups.get(t.groupId)});
  }
  demand(saved.length,'Aucune page web à enregistrer.');
  return saved;
}
async function restore(space,p) {
  const pages=space.tabs, sets=new Map();
  for (const t of pages) {
    address(t.url);
    if(!sets.has(t.window)) sets.set(t.window,[]);
    sets.get(t.window).push(t);
  }
  demand(pages.length && pages.length<=500 && sets.size<=32);
  if(pages.length>15 || sets.size>3) confirmed(p);
  let opened=0;
  try {
    for(const entries of sets.values()){
      const w=await chrome.windows.create({url:entries.map(t=>t.url),focused:false,incognito:false});
      opened++;
      const items=(w.tabs || await chrome.tabs.query({windowId:w.id})).sort((a,b)=>a.index-b.index);
      demand(items.length===entries.length);
      const groups=new Map();
      for (const [i,t] of entries.entries()) {
        if(t.pinned) await chrome.tabs.update(items[i].id,{pinned:true});
        if(t.group){
          if(!groups.has(t.group.id))groups.set(t.group.id,{info:t.group,ids:[]});
          groups.get(t.group.id).ids.push(items[i].id);
        }
      }
      const active=items[Math.max(0,entries.findIndex(t=>t.active))].id;
      await chrome.tabs.update(active,{active:true});
      for (const {info,ids} of groups.values()) {
        const gid=await chrome.tabs.group({tabIds:ids,createProperties:{windowId:w.id}});
        await chrome.tabGroups.update(gid,{title:info.title,color:info.color,collapsed:info.collapsed&&!ids.includes(active)});
      }
    }
  } catch {throw Error('Restauration partielle. Fenêtres ouvertes : '+opened);}
  return {opened,tabs:pages.length};
}
async function recent() {
  const data=await chrome.sessions.getRecentlyClosed({maxResults:25});
  return data.map(r=>r.tab||r.window).filter(v=>v?.sessionId && !v.incognito && !v.tabs?.some(t=>t.incognito));
}
const bookmark = b => ({id:b.id,title:b.title,parent:b.parentId,index:b.index,folder:!b.url,url:visible(b.url)});
let lastSync='idle';
export async function pilot(action,p,{native,identity,options,checkEngine,synchronize,syncing=()=>false}) {
  demand(!chrome.extension.inIncognitoContext);
  const {id}=p;
  const done={accepted:true};
  switch(action){
    case 'state':return {version:chrome.runtime.getManifest().version_name,profile:await identity(),tabs:(await ordinary()).length};
    case 'tabs.list':{
      const q=(p.query||'').toLowerCase();
      const tabs=await ordinary();
      // Only a search requires inspecting URLs outside the requested page.
      // Filter on the same redacted fields as those returned to the caller.
      if(!q)return page(tabs,p,tabInfo);
      return page(tabs.map(tabInfo).filter(t=>[t.title,t.url].some(v=>v?.toLowerCase().includes(q))),p);
    }
    case 'tabs.open':return tabInfo(await chrome.tabs.create({url:address(p.url),active:p.active??false,
      ...(p.window===undefined?{}:{windowId:await normal(p.window)})}));
    case 'tabs.navigate':return tabInfo(await chrome.tabs.update((await tab(id)).id,{url:address(p.url)}));
    case 'tabs.update':
      demand(p.active===undefined||p.active===true);
      return tabInfo(await chrome.tabs.update((await tab(id)).id,pick(p,['active','pinned','muted'])));
    case 'tabs.close':confirmed(p);await chrome.tabs.remove((await tab(id)).id);return done;
    case 'tabs.move':return tabInfo(await chrome.tabs.move((await tab(id)).id,{index:p.index,
      ...(p.window===undefined?{}:{windowId:await normal(p.window)})}));
    case 'tabs.duplicate':return tabInfo(await chrome.tabs.duplicate((await tab(id)).id));
    case 'tabs.reload':await chrome.tabs.reload((await tab(id)).id,{bypassCache:p.bypass_cache??false});return done;
    case 'tabs.back':await chrome.tabs.goBack((await tab(id)).id);return done;
    case 'tabs.forward':await chrome.tabs.goForward((await tab(id)).id);return done;
    case 'tabs.sleep':{
      const t=await tab(id);demand(candidate(t),'Onglet protégé de la mise en veille.');return {parked:await park([t])};
    }
    case 'tabs.zoom':demand(p.factor===0 || (p.factor>=0.25 && p.factor<=5));await chrome.tabs.setZoom((await tab(id)).id,p.factor);return done;
    case 'tabs.zoom_get':return {factor:await chrome.tabs.getZoom((await tab(id)).id)};
    case 'groups.list':{
      const ids=new Set((await ordinary()).map(t=>t.groupId));
      return (await chrome.tabGroups.query({})).filter(g=>ids.has(g.id));
    }
    case 'groups.create':{
      const gid=await chrome.tabs.group({tabIds:await tabs(p.tabs)});
      if(p.color||p.title)await chrome.tabGroups.update(gid,pick(p,['title','color']));
      return {id:gid};
    }
    case 'groups.update':return chrome.tabGroups.update((await group(id)).id,pick(p,['title','color','collapsed']));
    case 'groups.add':return {id:await chrome.tabs.group({groupId:(await group(id)).id,tabIds:await tabs(p.tabs)})};
    case 'groups.remove':await chrome.tabs.ungroup(await tabs(p.tabs));return done;
    case 'windows.list':return (await chrome.windows.getAll({populate:true,windowTypes:['normal']}))
      .filter(w=>!w.incognito).map(w=>({id:w.id,count:w.tabs.length}));
    case 'windows.create':return {id:(await chrome.windows.create({url:address(p.url),focused:false,incognito:false})).id};
    case 'windows.close':
    case 'app.quit':{
      confirmed(p);
      demand(!syncing(),'Synchronisation en cours.');
      const windows=(await chrome.windows.getAll({populate:true,windowTypes:['normal']}))
        .filter(w=>!w.incognito && (action==='app.quit' || w.id===id));
      demand(windows.length>0 && windows.reduce((n,w)=>n+w.tabs.length,0)===number(p.tabs),
        'Vérifier le nombre d’onglets avec windows.list.');
      // Reply before removal of the last window also ends this extension port.
      const ids=windows.map(w=>w.id);
      setTimeout(async()=>{
        for(const w of windows){
          const current=await chrome.windows.get(w.id,{populate:true}).catch(()=>null);
          if(!current || current.incognito || syncing() || current.tabs.length!==w.tabs.length ||
             current.tabs.some((t,i)=>t.id!==w.tabs[i].id || t.url!==w.tabs[i].url))break;
          try{await chrome.windows.remove(w.id);}catch{break;}
        }
      },150);
      return {requested:ids};
    }
    case 'sessions.list':return (await recent()).map(v=>({id:v.sessionId,pages:v.tabs?.length??1,title:v.title,url:visible(v.url)}));
    case 'sessions.restore':demand((await recent()).some(v=>v.sessionId===id));await chrome.sessions.restore(id);return done;
    case 'bookmarks.list':return page(p.query?await chrome.bookmarks.search(p.query):await chrome.bookmarks.getChildren(p.folder??'0'),p,bookmark);
    case 'bookmarks.create':return bookmark(await chrome.bookmarks.create({title:p.title,...(p.parent?{parentId:p.parent}:{}),...(p.url!==undefined?{url:address(p.url)}:{})}));
    case 'bookmarks.update':return bookmark(await chrome.bookmarks.update(id,{...pick(p,['title']),...(p.url!==undefined?{url:address(p.url)}:{})}));
    case 'bookmarks.move':return bookmark(await chrome.bookmarks.move(id,{parentId:p.parent,...pick(p,['index'])}));
    case 'bookmarks.delete':confirmed(p);await chrome.bookmarks.remove(id);return done;
    case 'history.search':{
      const maxResults=number(p.limit??100);demand(maxResults>=1&&maxResults<=500);
      return (await chrome.history.search({text:p.query??'',maxResults,startTime:0}))
        .map(t=>({title:t.title,url:visible(t.url),lastVisitTime:t.lastVisitTime,visitCount:t.visitCount}));
    }
    case 'history.remove':confirmed(p);await chrome.history.deleteUrl({url:address(p.url)});return done;
    case 'reading.list':return page(await chrome.readingList.query(p.read===undefined?{}:{hasBeenRead:p.read}),p,t=>({...t,url:visible(t.url)}));
    case 'reading.add':await chrome.readingList.addEntry({url:address(p.url),title:p.title,hasBeenRead:p.read??false});return done;
    case 'reading.update':await chrome.readingList.updateEntry({url:address(p.url),...pick(p,['title']),...(p.read===undefined?{}:{hasBeenRead:p.read})});return done;
    case 'reading.remove':confirmed(p);await chrome.readingList.removeEntry({url:address(p.url)});return done;
    case 'spaces.list':return spacesInfo(await native({op:'spaces'}));
    case 'spaces.get':
    case 'spaces.open':{
      const space=(await native({op:'spaces'})).find(s=>s.id===id);demand(space,'Espace inconnu.');
      if(action==='spaces.open')return restore(space,p);
      return page(space.tabs.map(t=>({...t,url:visible(t.url)})),p);
    }
    case 'spaces.save':
      if (id!==undefined){confirmed(p);number(p.revision);}
      return spacesInfo(await native({op:'saveSpace',...pick(p,['id','revision','name','dedupe']),tabs:await capture(p)}));
    case 'spaces.rename':return spacesInfo(await native({op:'renameSpace',id,name:p.name,revision:number(p.revision)}));
    case 'spaces.delete':confirmed(p);return spacesInfo(await native({op:'removeSpace',id,revision:number(p.revision)}));
    case 'performance.get':return native({op:'performance'});
    case 'performance.set':return native({op:'setPerformance',mode:p.mode});
    case 'settings.get':return {...await chrome.storage.local.get(['sleepMinutes','engineAutomatic']),...await adBlockStatus()};
    case 'settings.set':
      demand(p.sleepMinutes===undefined||p.sleepMinutes===0||sleepEnabled(p.sleepMinutes));
      if(p.adBlock!==undefined)await configureAdBlock(p.adBlock);
      await chrome.storage.local.set(pick(p,['sleepMinutes','engineAutomatic']));return done;
    case 'extensions.list':return (await chrome.management.getAll()).map(v=>pick(v,['id','name','version','enabled']));
    case 'sync.status':return {...pick(await options(),['primary','paired','automatic','selected']),running:syncing(),lastRequest:lastSync};
    case 'sync.run':
      confirmed(p);
      demand(!syncing(),'Synchronisation en cours.');
      lastSync='pending';
      synchronize().then(()=>{lastSync='done';},()=>{lastSync='error';});
      return done;
    case 'engine.check':return checkEngine(true);
    default:throw Error('Action RustChrome inconnue.');
  }
}
export function attachPilot(host,api){
  if(chrome.extension.inIncognitoContext)return;
  const alarm='sillage-rustpilot-reconnect';
  let delay=2000, current=null, pending=null;
  // A suspended extension worker loses its timers. A one-shot alarm can
  // wake it again. A new worker already connects once when the module loads.
  function resume(ticket=pending){
    if(!ticket||ticket!==pending)return;
    pending=null;
    connect();
  }
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===alarm && pending?.alarm)resume();});
  function retry(){
    if(pending)return;
    const wait=delay;
    const ticket=pending={alarm:wait>=30000};
    const later=()=>{if(pending===ticket)setTimeout(()=>resume(ticket),wait);};
    delay=Math.min(60000,delay*2);
    if(!ticket.alarm){later();return;}
    chrome.alarms.create(alarm,{delayInMinutes:wait/60000})
      .catch(later);
  }
  function connect(){
    if(current)return;
    let port;
    try{port=chrome.runtime.connectNative(host);}catch{retry();return;}
    current=port;
    function lost(){
      if(current!==port)return;
      current=null;
      retry();
    }
    port.onDisconnect.addListener(()=>{void chrome.runtime.lastError;lost();});
    port.onMessage.addListener(async({serial,action,args})=>{
      if(current!==port)return;
      delay=2000;
      let reply;
      try{reply={serial,ok:true,data:await pilot(action,args,api)};}
      catch(e){reply={serial,ok:false,error:String(e.message||'Erreur RustChrome').replace(/(?:https?|file):\/\/\S+/gi,'[adresse]')};}
      try{port.postMessage(reply);}catch{/* Browser shutting down. */}
    });
    try{port.postMessage({op:'pilotSubscribe',v:1});}
    catch{
      lost();
      try{port.disconnect();}catch{/* Already disconnected. */}
    }
  }
  connect();
  // An existing port stays authoritative. An explicit wake can recover a
  // suspended timer without spawning more hosts when several tabs open.
  return ()=>{if(!current)resume();};
}
