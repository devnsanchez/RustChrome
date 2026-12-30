// The first tab can finish loading before Chromium registers the bundled
// override. Retry the browser's new-tab route, never a raw extension URL.
// The profile may have another new-tab provider or a restored session.
export async function resolveFirstTab(api, wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  const isDefault=tab=>tab && !tab.incognito && !tab.pendingUrl && tab.status==='complete'
    && ['chrome://newtab/','chrome://new-tab-page/'].includes(tab.url)
    && !tab.title?.includes('RustChrome');
  for(const ms of [80,250,650,1100,1800,2750]){
    await wait(ms);
    const tabs=await api.tabs.query({windowType:'normal'});
    if(!tabs.length)continue;
    if(tabs.length!==1 || tabs[0].incognito)return;
    const tab=tabs[0];
    if(tab.pendingUrl || tab.status!=='complete')continue;
    if(!isDefault(tab))return;
    const existing=await api.runtime.getContexts({tabIds:[tab.id]});
    if(existing.some(item=>item.contextType==='TAB'))return;
    const current=await api.tabs.get(tab.id).catch(()=>null);
    if(isDefault(current) && current.url===tab.url)
      await api.tabs.update(tab.id,{url:'chrome://newtab/'});
    return;
  }
}
