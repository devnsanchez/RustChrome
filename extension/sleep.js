// Timed discard is opt-in. By default only the browser manages background tabs.
// Exempt communications, accounts and common document editors even when silent.
export function candidate(tab,age=0,now=Date.now()){
 if(!tab||tab.incognito||tab.active||tab.highlighted||tab.pinned||tab.audible||tab.discarded||
    tab.pendingUrl||tab.autoDiscardable===false||tab.status!=='complete'||!tab.url||
    (age&&(!tab.lastAccessed||now-tab.lastAccessed<age*60000)))return false;
 try{
   const url=new URL(tab.url);
   return /^https?:$/.test(url.protocol)&&!url.username&&!url.password&&
      !/(^|\.)(google\.com|microsoft\.com|microsoftonline\.com|office\.com|office365\.com|live\.com|sharepoint\.com|discord\.com|zoom\.us|teams\.cloud\.microsoft|slack\.com|webex\.com|notion\.so|figma\.com|canva\.com|whatsapp\.com)$/i.test(url.hostname);
 }catch{return false}
}
export async function park(tabs,minutes=0){
 let total=0;
 for(const t of tabs){
   try{
     if(minutes&&(await chrome.storage.local.get('sleepMinutes')).sleepMinutes!==minutes)break;
     const current=await chrome.tabs.get(t.id);
     if(current.url!==t.url||!candidate(current,minutes))continue;
     const result=await chrome.tabs.discard(t.id);
     if(result?.discarded)total++;
   }catch{/* An activation, navigation or close wins over the request. */}
 }
 return total;
}
export const sleepEnabled=minutes=>[15,30,60,120].includes(minutes);
export async function sleepInactive(){
 const {sleepMinutes}=await chrome.storage.local.get('sleepMinutes');
 if(!sleepEnabled(sleepMinutes))return;
 // Let Chromium exclude protected and already sleeping tabs before copying
 // them into the worker. Still recheck each candidate immediately before park.
 const tabs=await chrome.tabs.query({windowType:'normal',active:false,highlighted:false,
   discarded:false,autoDiscardable:true,audible:false,pinned:false,status:'complete'});
 const now=Date.now();
 await park(tabs.filter(t=>candidate(t,sleepMinutes,now)),sleepMinutes);
}
