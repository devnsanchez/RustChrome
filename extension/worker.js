import {authorize,cancelLogin} from './oauth-port.js';
import {attachPilot} from './rustpilot.js';
import {adBlockStatus,configureAdBlock} from './ads/control.js';
import {collect,apply,available} from './categories.js';

import {installActions} from './actions.js';
import {sleepInactive} from './sleep.js';
import {fillRequest} from './fill.js';
import {pairFor} from './bindings.js';
installActions();
// The launcher loads an unpacked extension. On an in-place upgrade Chromium
// can start a new worker without dispatching onInstalled or onStartup to it.
configureAdBlock().catch(e=>console.warn('Blocage des publicités indisponible',e.message));
const local=chrome.storage.local;
const nativeHost='fr.sillage.browser';
const defaults={primary:'',paired:false,automatic:false,selected:[]};
let identityPromise, currentRun;
async function identity(){
  let {sillageId}=await local.get('sillageId');
  if(!sillageId){
    sillageId=crypto.randomUUID();
    await local.set({sillageId});
  }
  return sillageId;
}
async function native(cmd){
  const profile=await (identityPromise??=identity());
  const reply=await chrome.runtime.sendNativeMessage(nativeHost,{...cmd,profile});
  if(!reply?.ok) throw Error(reply?.error||"La réponse du navigateur est incomplète.");
  return reply.data;
}
async function options(){
  return {...defaults,...(await local.get("syncOptions")).syncOptions};
}
async function executeSync(){
  const cfg=await options();
  const categories=[...available,'passwords','autofill'].filter(k=>cfg.selected.includes(k));
  const publicCategories=categories.filter(k=>available.includes(k));
  if(!cfg.primary || !categories.length)throw Error('Choisissez un compte et au moins une catégorie disponible.');
  const providers=cfg.paired?pairFor(cfg.primary):[cfg.primary];
  const states=await Promise.all(providers.map(provider=>native({op:'status',provider})));
  for(const [index,provider] of providers.entries()){
    const s=states[index];
    if(!s.connected||s.needsKey)throw Error('Vérifiez les connexions et les clés de secours avant de synchroniser.');
    if(provider==='google'&&(!s.emailVerified||!s.binding||s.binding!==cfg.bindings?.google))
      throw Error('Le compte Google a changé. Sélectionnez de nouveau le compte dans Mon profil.');
    if(provider.startsWith('folder')&&(!s.binding||s.binding!==cfg.bindings?.[provider]))
      throw Error('Le dossier a changé. Sélectionnez de nouveau cet espace dans Mon profil.');
  }
  const reports=[];
  const sources=providers.map((id,i)=>states[i].binding?id+'_'+states[i].binding:id);
  for(const provider of providers){
    if(JSON.stringify(cfg)!==JSON.stringify(await options()))throw Error('Les préférences ont changé. Relancez la synchronisation.');
    const binding=states[providers.indexOf(provider)].binding;
    const source=sources[providers.indexOf(provider)];
    const paired=cfg.paired?sources[1-providers.indexOf(provider)]:false;
    const data=await collect(publicCategories,source,paired);
    const incoming=await native({op:'sync',provider,categories,data,binding});
    if(JSON.stringify(cfg)!==JSON.stringify(await options()))throw Error('Catégories modifiées. Import annulé.');
    const report=await apply(incoming,publicCategories,source,paired);
    await local.set({['lastSync_'+provider]:{when:Date.now(),report}});
    reports.push(report);
  }
  return reports;
}
function synchronize(){
  if(!currentRun)currentRun=executeSync().finally(()=>{currentRun=null});
  return currentRun;
}
async function runAutomatic(){
  if(!(await options()).automatic)return;
  try {await synchronize();await local.remove('syncError')}
  catch(e){await local.set({syncError:e.message})}
}
async function checkEngine(manual=false){
  const {engineAutomatic,engineAttempt}=await local.get(['engineAutomatic','engineAttempt']);
  if(!manual&&(!engineAutomatic||Date.now()-engineAttempt<86400000))return;
  await local.set({engineAttempt:Date.now()});
  const engineCheck={...await native({op:'engineCheck'}),date:Date.now()};
  await local.set({engineCheck});return engineCheck;
}
async function schedule(){
 const {syncOptions,engineAutomatic,sleepMinutes}=await local.get(['syncOptions','engineAutomatic','sleepMinutes']);
 for(const [name,period]of [['sillage-sync',syncOptions?.automatic?30:engineAutomatic?1440:0],['sillage-idle',sleepMinutes?5:0]]){
   const current=await chrome.alarms.get(name);
   if(period&&current?.periodInMinutes!==period)await chrome.alarms.create(name,{periodInMinutes:period});
   if(!period&&current)await chrome.alarms.clear(name);
 }
}
chrome.storage.onChanged.addListener((changes,area)=>{
 if(area==='local'&&(changes.syncOptions||changes.engineAutomatic||changes.sleepMinutes))schedule();
});
async function install(){
  await schedule();
  // On a cold start the browser can create the first tab before it reads
  // the bundled new-tab provider. Leave every other startup URL alone.
  for(const ms of [80,250,650,1100,1800,2750]){
    await new Promise(resolve=>setTimeout(resolve,ms));
    const tabs=await chrome.tabs.query({windowType:'normal'});
    if(!tabs.length)continue;
    if(tabs.length!==1 || tabs[0].incognito)return;
    const t=tabs[0];
    if(t.pendingUrl || t.status!=='complete')continue;
    if(t.title?.includes('RustChrome'))return;
    if(['chrome://newtab/','chrome://new-tab-page/'].includes(t.url)){
       const existing=await chrome.runtime.getContexts({tabIds:[t.id]});
       if(existing.some(item=>item.contextType==='TAB'))return;
       const current=await chrome.tabs.get(t.id);
       if(current.url===t.url && !current.pendingUrl && !current.title?.includes('RustChrome'))
         await chrome.tabs.update(t.id,{url:chrome.runtime.getURL("index.html")});
    }return;
  }
}
chrome.runtime.onInstalled.addListener(install);
chrome.runtime.onStartup.addListener(async()=>{
  wakePilot?.();
  await install();
  if((await local.get('googleLinked')).googleLinked){
   try{await rememberGoogle(await native({op:'status',provider:'google'}))}catch{}
  }
  await runAutomatic();await checkEngine().catch(()=>{})});
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='sillage-idle')sleepInactive();if(a.name==='sillage-sync'){runAutomatic();checkEngine().catch(()=>{})}});
async function rememberGoogle(state){
 const email=state?.connected&&state.emailVerified&&state.binding?state.email:'';
 await chrome.storage.session.set({googleEmail:email||''});
 await local.set({googleLinked:Boolean(email)});
}
const allow=['importGoogleClient','passwordImport','transferFolder','chromeBookmarks','accounts','performance','setPerformance','configureOAuth','clearOAuth','guest','defaultApps','spaces','saveSpace','renameSpace','removeSpace','hello','status','connect','disconnect','recovery','restore','vaultList','vaultRead','vaultDelete','vaultSave'];
chrome.runtime.onMessage.addListener((msg,sender,answer)=>{
  if(sender.id!==chrome.runtime.id||!sender.url||sender.tab?.incognito||chrome.extension.inIncognitoContext)return;
  const popup=sender.url===chrome.runtime.getURL('popup.html')&&!sender.tab;
  if(!popup&&new URL(sender.url).pathname!=='/index.html')return;
  if(!sender.url.startsWith(chrome.runtime.getURL('')))return;
  async function handle(){
    if(popup)return fillRequest(msg,native);
    if(msg.op==='pilotWake'){
      wakePilot?.();
      return true;
    }
    if(msg.op==='appUpdate')return native({op:'appUpdate'});
    if(msg.op==='adBlockStatus')return adBlockStatus();
    if(msg.op==='setAdBlock'&&typeof msg.enabled==='boolean')return configureAdBlock(msg.enabled);
    if(msg.op==='windowsOptions')return native({op:'windowsOptions'});
    if(msg.op==='setWindowsOption'){
      if(!['startup','tray'].includes(msg.key)||typeof msg.enabled!=='boolean')throw Error('Option Windows invalide.');
      return native({op:'setWindowsOption',key:msg.key,enabled:msg.enabled});
    }
    if(msg.op==='engineCheck')return checkEngine(true);
    if(msg.op==='synchronize'){
      const reports=await synchronize();
      await local.remove('syncError');return reports;
    }
    if(msg.op==='cancelLogin'){cancelLogin(sender.tab?.id);return}
    if(!allow.includes(msg.op))throw Error("Action non reconnue.");
    if(currentRun && ['passwordImport','importGoogleClient','configureOAuth','clearOAuth','disconnect','connect','restore','vaultSave','vaultDelete'].includes(msg.op))throw Error('Attendez la fin de la synchronisation.');
    const oauth=msg.op==='connect'&&['google','microsoft'].includes(msg.provider);
    const result=oauth?await authorize(nativeHost,await(identityPromise??=identity()),msg.provider,sender.tab):await native(msg);
    if(msg.op==='accounts')await rememberGoogle(result.google);
    if(msg.provider==='google'&&['connect','disconnect','status','clearOAuth','configureOAuth','importGoogleClient','restore'].includes(msg.op)&&result){
      await rememberGoogle(result);
    }
    return result;
  }
  handle().then(data=>answer({data}),e=>answer({error:e.message}));
  return true;
});

const wakePilot=attachPilot(nativeHost, {
  native, identity:()=>identityPromise??=identity(), options, checkEngine,
  synchronize, syncing:()=>!!currentRun
});
