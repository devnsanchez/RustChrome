// Called from a toolbar gesture or a page context menu. No persistent site grant.
export const home=route=>chrome.tabs.create({url:chrome.runtime.getURL('index.html#'+route)});
export function web(tab){
 if(!tab||tab.incognito||!/^https?:\/\//i.test(tab.url))return false;
 try{const u=new URL(tab.url);return !u.username&&!u.password}catch{return false}
}
async function current(tab){
 const [active]=await chrome.tabs.query({active:true,windowId:tab.windowId});
 if(!web(active)||tab.id!==active.id||tab.url!==active.url||active.pendingUrl)throw Error('La page a changé. Réessayez.');
}
async function present(type,payload){
 const id=type+'-'+crypto.randomUUID();
 try{await chrome.storage.session.set({[id]:{payload,created:Date.now()}})}
 catch{throw Error('Cette page dépasse la capacité de prévisualisation. Réduisez la fenêtre ou sélectionnez un extrait.')}
 try{
   await chrome.alarms.create('sillage-expiry',{delayInMinutes:3});
   await chrome.tabs.create({url:chrome.runtime.getURL(type+'.html#'+id)});
 }
 catch(e){await chrome.storage.session.remove(id);throw e}
}
export async function take(id){
 const result=(await chrome.storage.session.get(id))[id];
 if(result)await chrome.storage.session.remove(id);
 if(!result||Date.now()-result.created>120000)throw Error('Cet aperçu a expiré. Rouvrez les outils sur la page source.');
 return result.payload;
}
export async function readPage(tab,selection){
 await current(tab);
 let article;
 if(selection){
   article={title:tab.title,blocks:[['p',selection.slice(0,200000)]]};
 }else{
   const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},files:['vendor/Readability.js','extract.js']});
   article=frame?.result;
   if(!article||!article.blocks?.length||article.url!==tab.url)throw Error('Aucun article lisible trouvé. Sélectionnez un texte puis faites un clic droit.');
 }
 await current(tab);
 await present('reader',{...article,url:tab.url,id:crypto.randomUUID(),date:Date.now()});
}
export async function capture(tab){
 await current(tab);
 const data=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
 await current(tab);
 await present('capture',data);
}
export function installActions(){
 chrome.runtime.onInstalled.addListener(async()=>{
   await chrome.contextMenus.removeAll();
   const documentUrlPatterns=['http://*/*','https://*/*'];
   for(const [id,title,contexts] of [
     ['article','Lire cet article',['page']],
     ['selection','Lire la sélection à voix haute ou la traduire',['selection']],
     ['capture','Capturer la partie visible',['page']]]){
      chrome.contextMenus.create({id,title,contexts,documentUrlPatterns});
   }
 });
 chrome.contextMenus.onClicked.addListener(async(info,tab)=>{
   if(!web(tab))return;
   try{
     if(info.menuItemId==='capture')await capture(tab);
     else if(info.menuItemId==='selection'&&info.selectionText)await readPage(tab,info.selectionText);
     else if(info.menuItemId==='article')await readPage(tab);
   }catch{
     await chrome.tabs.create({url:chrome.runtime.getURL('reader.html#error')});
   }
 });
 chrome.alarms.onAlarm.addListener(async a=>{
    if(a.name!=='sillage-expiry')return;
    const items=await chrome.storage.session.get(null);
    await chrome.storage.session.remove(Object.keys(items).filter(id=>/^(reader|capture)-/.test(id)&&Date.now()-items[id].created>120000));
 });
}
