// Only the launcher supplies this reserved, local waiting page. Never
// redirect a website, a restored tab or an external link passed to Windows.
function waiting(tab) {
  if (!tab?.active || tab.incognito || tab.pendingUrl || tab.status!=='complete') return false;
  try {
    const url=new URL(tab.url);
    return url.protocol==='file:' && !url.host && !url.search &&
      url.pathname.endsWith('/extension/fjord-start.html') && url.hash==='#fjord-start';
  } catch { return false; }
}

export async function welcome(api, wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))) {
  const {fjordBoot}=await api.storage.session.get('fjordBoot');
  if(fjordBoot)return;
  for(const ms of [0,70,160,320,640,1200,2400,3600]){
    if(ms)await wait(ms);
    const tabs=await api.tabs.query({windowType:'normal',active:true});
    const launch=tabs.find(waiting);
    if(!launch)continue;
    const tab=await api.tabs.get(launch.id).catch(()=>null);
    if(!waiting(tab)||tab.url!==launch.url)return;
    await api.storage.session.set({fjordBoot:{tabId:tab.id,expires:Date.now()+15000}});
    const current=await api.tabs.get(tab.id).catch(()=>null);
    if(!waiting(current)||current.url!==launch.url)return;
    await api.tabs.update(tab.id,{url:'chrome://newtab/'});
    return;
  }
  await api.storage.session.set({fjordBoot:true});
}

export async function claimWelcome(api) {
  const {fjordBoot}=await api.storage.session.get('fjordBoot');
  if(!fjordBoot?.tabId || Date.now()>fjordBoot.expires)return false;
  const tab=await api.tabs.getCurrent();
  if(tab?.id!==fjordBoot.tabId || tab.incognito || !tab.active)return false;
  await api.storage.session.set({fjordBoot:true});
  return true;
}
