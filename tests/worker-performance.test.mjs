import assert from 'node:assert/strict';
import test from 'node:test';
import {sleepInactive} from '../extension/sleep.js';
import {pilot} from '../extension/rustpilot.js';
import {configureAdBlock} from '../extension/ads/control.js';

// Only in-memory data. The module under test never receives a browser handle.
function fixture(t,api){
  globalThis.chrome={extension:{inIncognitoContext:false},...api};
  t.after(()=>delete globalThis.chrome);
}

test('Timed sleep prefilters in Chromium but still protects each tab and checks opt-out',async t=>{
  const normal={status:'complete',lastAccessed:Date.now()-3_600_000,url:'https://example.test/'};
  const exceptions=[{incognito:true},{audible:true},{pinned:true},{active:true},{highlighted:true},
    {discarded:true},{pendingUrl:'https://example.test/next'},{autoDiscardable:false},
    {status:'loading'},{lastAccessed:Date.now()},{url:'https://docs.google.com/'},
    {url:'https://discord.com/'},{url:'chrome://newtab/'}];
  const candidates=[{},...exceptions,{url:'https://example.test/moved'},{},{},{}];
  const tabs=candidates.map((item,id)=>({...normal,...item,id}));
  const first=tabs.length-3;
  const attempts=[];
  let minutes=0,queries=0;
  fixture(t,{
    storage:{local:{async get(){return {sleepMinutes:minutes}}}},
    tabs:{
      async query(opts){
        queries++;
        assert.deepEqual(opts,{windowType:'normal',active:false,highlighted:false,
          discarded:false,autoDiscardable:true,audible:false,pinned:false,status:'complete'});
        // Even if a stale API response includes protected tabs, never discard them.
        return tabs;
      },
      async get(id){
        if(id===0)return {...tabs[id],active:true};
        if(id===first-1)return {...tabs[id],url:'https://example.test/replaced'};
        if(id===first)throw Error('Closed');
        return tabs[id];
      },
      async discard(id){attempts.push(id);minutes=0;return {discarded:true}}
    }
  });
  for(minutes of [0,null,'15',5,undefined])await sleepInactive();
  assert.equal(queries,0);
  minutes=15;
  await sleepInactive();
  assert.deepEqual(attempts,[first+1]);
});

test('Only requested rows are formatted, with private tabs and sensitive search fields excluded',async t=>{
  let reads=0;
  const rows=Array.from({length:100},(_,id)=>({
    id,incognito:id===0,title:'Item '+id,
    get url(){reads++;return 'https://example.test/'+id+'?ref=hidden'}
  }));
  fixture(t,{
    tabs:{async query(){return rows}},bookmarks:{async getChildren(){return rows}},
    readingList:{async query(){return rows}}
  });
  for(const action of ['tabs.list','bookmarks.list','reading.list']){
    reads=0;
    const result=await pilot(action,{limit:2,offset:8},{});
    assert.equal(result.total,action==='tabs.list'?99:100);
    assert.deepEqual(result.items.map(item=>item.id),action==='tabs.list'?[9,10]:[8,9]);
    assert.ok(reads<=4);
    assert.ok(!JSON.stringify(result).includes('hidden'));
  }
  for(const query of ['hidden','item 0']){
    assert.equal((await pilot('tabs.list',{query},{})).total,0);
  }
  const page=await pilot('tabs.list',{query:'item 8',limit:1,offset:1},{});
  assert.equal(page.total,11);
  assert.equal(page.items[0].id,80);
});

test('A matching startup filter requires one status read, changes still require verification',async t=>{
  let reads=0,enabled=true,youtube=true,network=true;
  fixture(t,{
    storage:{local:{async get(){reads++;return {adBlock:enabled}},async set(o){enabled=o.adBlock}}},
    scripting:{
      async getRegisteredContentScripts(){reads++;return youtube?[{}]:[]},
      async unregisterContentScripts(){youtube=false}
    },
    declarativeNetRequest:{
      async getEnabledRulesets(){reads++;return network?['ads']:[]},
      async updateEnabledRulesets(){network=false}
    }
  });
  await configureAdBlock();
  assert.equal(reads,3);
  await configureAdBlock(false);
  assert.equal(reads,9);
  assert.deepEqual([enabled,youtube,network],[false,false,false]);
});

test('Concurrent worker startup and upgrade share one scan, changes reconcile in order',async t=>{
  const event=()=>{
    const handlers=[];
    return {addListener:fn=>handlers.push(fn),fire:(...args)=>Promise.all(handlers.map(fn=>fn(...args)))};
  };
  const prefs={sleepMinutes:0};
  const alarms=new Map([['sillage-expiry',{name:'sillage-expiry'}]]);
  let scans=0,queries=0;
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),cleared=Promise.withResolvers();
  fixture(t,{
    alarms:{
      onAlarm:event(),async getAll(){scans++;return [...alarms.values()]},
      async create(name,options){
        entered.resolve();
        await release.promise;
        alarms.set(name,{name,...options});
      },
      async clear(name){alarms.delete(name);cleared.resolve()}
    },
    storage:{onChanged:event(),local:{async get(){return {...prefs}}},session:{async get(){return {fjordBoot:true}}}},
    runtime:{onMessage:event(),onInstalled:event(),onStartup:event(),
      connectNative:()=>({onMessage:event(),onDisconnect:event(),postMessage(){}})},
    contextMenus:{onClicked:event(),async removeAll(){},create(){}},
    declarativeNetRequest:{async getEnabledRulesets(){return ['ads']}},
    scripting:{async getRegisteredContentScripts(){return [{}]}},
    tabs:{async query(){queries++;return [{id:1,url:'https://example.test/',status:'complete'}]}}
  });
  await import('../extension/worker.js');
  await Promise.all([chrome.runtime.onInstalled.fire(),chrome.runtime.onStartup.fire()]);
  assert.equal(scans,1);
  assert.equal(queries,1);
  const change=async minutes=>{
    prefs.sleepMinutes=minutes;
    await chrome.storage.onChanged.fire({sleepMinutes:{newValue:minutes}},'local');
  };
  await change(15);
  await entered.promise;
  await change(0);
  release.resolve();
  await cleared.promise;
  assert.equal(scans,3);
  assert.deepEqual([...alarms.keys()],['sillage-expiry']);
});
