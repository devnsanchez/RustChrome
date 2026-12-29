// node tests/ad-block.cjs [bundle]
// Disposable, headless engine with no native port, no input and no Internet.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('../.cache/node_modules/playwright-core');
const root=path.resolve(process.argv[2]||'.');
const tmp=fs.mkdtempSync(path.resolve('.cache/qa-ads-'));
const extension=path.join(tmp,'extension');
const manifest=path.join(extension,'manifest.json');
const put=(file,data)=>fs.writeFileSync(file,JSON.stringify(data));
const youtube='https://www.youtube.com';
const fixture={
  videoDetails:{videoId:'video'},streamingData:{formats:[{url:'https://example.test/stream'}]},
  captions:{track:'fr'},playabilityStatus:{status:'OK'}
};
const withAds={...fixture,playerAds:[1],adPlacements:[2],adSlots:[3]};
const html='<!doctype html><script>var ytInitialPlayerResponse='+JSON.stringify(withAds)+'</script>'+
  '<ytd-rich-item-renderer><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer></ytd-rich-item-renderer>'+
  '<ytd-rich-item-renderer>Video</ytd-rich-item-renderer><div class="ytp-ad-skip-button">Skip</div>';
const xssi=")]}'\n";
const responses={
  '/youtubei/v1/player':withAds,
  '/youtubei/v1/get_watch':[{playerResponse:withAds},{response:{playerResponse:withAds}}],
  '/youtubei/v1/navigation/resolve_url':{endpoint:{watchEndpoint:{unserializedPrefetchData:{playerResponse:withAds}}}},
  '/youtubei/v1/reel/reel_watch_sequence':{entries:[{id:1},{command:{reelWatchEndpoint:{adClientParams:{isAd:true}}}}]},
  '/youtubei/v1/player/get_drm_license':withAds,
  '/playlist':xssi+JSON.stringify({playerResponse:withAds}),
  '/watch':html
};
async function session(entry,check){
  const ctx=await chromium.launchPersistentContext(path.join(tmp,'profile'),{
    executablePath:path.join(root,'engine/Chrome-bin/RustChrome.exe'),
    headless:true,chromiumSandbox:true,serviceWorkers:'allow',
    ignoreDefaultArgs:['--disable-extensions','--disable-default-apps','--disable-component-extensions-with-background-pages'],
    args:['--load-extension='+extension,'--disable-background-networking','--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND','--mute-audio']
  });
  try{
    await ctx.route(/^https?:/,route=>{
      const {pathname,search}=new URL(route.request().url());
      const value=responses[pathname];
      if(search==='?bad')return route.fulfill({body:'{ "adSlots" : broken'});
      if(value===undefined)return route.abort();
      if(typeof value==='string')return route.fulfill({body:value,contentType:pathname==='/watch'?'text/html':'application/json'});
      return route.fulfill({json:value});
    });
    const match=w=>w.url().endsWith('/'+entry);
    const worker=ctx.serviceWorkers().find(match)??await ctx.waitForEvent('serviceworker',{predicate:match,timeout:30000});
    const page=ctx.pages()[0];
    page.setDefaultTimeout(30000);
    page.on('pageerror',err=>console.error(err.message));
    await check(worker,page);
  }finally{await ctx.close()}
}
async function rules(worker){
  const cases=[
    ['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',1,'script'],
    ['https://securepubads.g.doubleclick.net/tag/js/gpt.js',2,'script','https://example.org'],
    ['https://googleads.g.doubleclick.net/pagead/ads?x',3],
    ['https://pubads.g.doubleclick.net/gampad/ads?x',4],
    [youtube+'/youtubei/v1/player/ad_break?x',5],
    ['https://youtubei.googleapis.com/youtubei/v1/player/ad_break',5],
    [youtube+'/api/stats/ads?x',6,'ping'],
    [youtube+'/pagead/ads',6],
    ['https://googleads.g.doubleclick.net/pagead/id',0],
    ['https://googleads.g.doubleclick.net/pagead/ads?x',0,'main_frame'],
    [youtube+'/youtubei/v1/player?key=test',0],
    [youtube+'/youtubei/v1/player/get_drm_license',0],
    [youtube+'/youtubei/v1/player/ad_breaking',0],
    [youtube+'/watch?q=/api/stats/ads',0],
    [youtube+'.example.org/api/stats/ads',0],
    ['https://r1.googlevideo.com/videoplayback?x',0,'media'],
    ['https://i.ytimg.com/vi/test/image.jpg',0,'image']
  ];
  const actual=await worker.evaluate(async list=>Promise.all(list.map(async([url,,type,initiator])=>{
    const {matchedRules}=await chrome.declarativeNetRequest.testMatchOutcome({url,type,initiator});
    return matchedRules.map(rule=>rule.ruleId);
  })),cases.map(([url,id,type='xmlhttprequest',initiator=youtube])=>[url,id,type,initiator]));
  for(const [i,[url,id]] of cases.entries())assert.deepEqual(actual[i],id?[id]:[],url);
}
async function inspect(page,origin,enabled){
  await page.goto(origin+'/watch');
  const actual=await page.evaluate(async()=>{
    const read=async path=>(await fetch(path)).json();
    const text=async path=>(await fetch(path)).text();
    const xhr=type=>new Promise((resolve,reject)=>{
      const request=new XMLHttpRequest();
      request.open('GET','/youtubei/v1/player?xhr');
      request.responseType=type;
      request.onload=()=>resolve(type==='json'?request.response:JSON.parse(request.responseText));
      request.onerror=reject;
      request.send();
    });
    const display=selector=>getComputedStyle(document.querySelector(selector)).display;
    return {
      initial:window.ytInitialPlayerResponse,
      direct:await read('/youtubei/v1/player?x'),
      next:await read('/youtubei/v1/get_watch'),
      prefetch:(await read('/youtubei/v1/navigation/resolve_url')).endpoint.watchEndpoint.unserializedPrefetchData.playerResponse,
      shorts:await read('/youtubei/v1/reel/reel_watch_sequence'),
      xhr:await xhr('text'),jsonXHR:await xhr('json'),
      playlist:await text('/playlist'),bad:await text('/youtubei/v1/player?bad'),
      license:await read('/youtubei/v1/player/get_drm_license'),
      ad:display('ytd-rich-item-renderer'),normal:display('ytd-rich-item-renderer:nth-of-type(2)'),
      skip:display('.ytp-ad-skip-button')
    };
  });
  const player=enabled?fixture:withAds;
  for(const name of ['initial','direct','prefetch','xhr','jsonXHR'])assert.deepEqual(actual[name],player,name);
  assert.deepEqual(actual.next,[{playerResponse:player},{response:{playerResponse:player}}]);
  assert.deepEqual(actual.shorts,enabled?{entries:[{id:1}]}:responses['/youtubei/v1/reel/reel_watch_sequence']);
  assert.equal(actual.playlist,xssi+JSON.stringify({playerResponse:player}));
  assert.equal(actual.bad,'{ "adSlots" : broken');
  assert.deepEqual(actual.license,withAds);
  assert.equal(actual.ad==='none',enabled);
  assert.notEqual(actual.normal,'none');
  assert.notEqual(actual.skip,'none');
}
async function settings(page,enabled){
  const result=await page.evaluate(async value=>{
    const {pilot}=await import('./rustpilot.js');
    await pilot('settings.set',{adBlock:value},{});
    return pilot('settings.get',{},{});
  },enabled);
  assert.deepEqual(result,{adBlock:enabled,adBlockNetwork:enabled,adBlockYouTube:enabled});
}
(async()=>{
  fs.cpSync(path.join(root,'extension'),extension,{recursive:true});
  const m=JSON.parse(fs.readFileSync(manifest,'utf8'));
  m.permissions=m.permissions.filter(p=>p!=='nativeMessaging');
  delete m.key;
  const entry=m.background.service_worker;
  // Upgrade from the previous permission set at the same path and profile.
  const previous={...m,version:'0.4.9.0',permissions:m.permissions.filter(p=>p!=='declarativeNetRequest'),
    background:{service_worker:'prior.js',type:'module'}};
  delete previous.host_permissions;
  delete previous.declarative_net_request;
  put(manifest,previous);
  fs.writeFileSync(path.join(extension,'prior.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
  await session('prior.js',async worker=>worker.evaluate(()=>chrome.storage.local.set({testMarker:42})));
  put(manifest,m);
  await session(entry,async(worker,page)=>{
    assert.equal(await worker.evaluate(async()=>(await chrome.storage.local.get('testMarker')).testMarker),42);
    const home=new URL('index.html',worker.url()).href;
    await page.goto(home);
    const read=()=>page.evaluate(()=>chrome.runtime.sendMessage({op:'adBlockStatus'}));
    assert.deepEqual(await read(),{data:{adBlock:true,adBlockNetwork:true,adBlockYouTube:true}});
    console.log('Upgrade OK');
    await rules(worker);
    await inspect(page,youtube,true);
    await inspect(page,'https://www.youtube-nocookie.com',true);
    await inspect(page,'https://www.youtube.com.example.org',false);
    await page.goto(home);
    await settings(page,false);
    await inspect(page,youtube,false);
  });
  await session(entry,async(worker,page)=>{
    await page.goto(new URL('index.html',worker.url()).href);
    const state=await page.evaluate(()=>chrome.runtime.sendMessage({op:'adBlockStatus'}));
    assert.deepEqual(state,{data:{adBlock:false,adBlockNetwork:false,adBlockYouTube:false}});
    await inspect(page,youtube,false);
    await page.goto(new URL('index.html',worker.url()).href);
    await settings(page,true);
    await inspect(page,youtube,true);
  });
  console.log('OK: upgrade, network rules, player, feeds, exceptions and profile persistence');
})().catch(error=>{console.error(error);process.exitCode=1});
