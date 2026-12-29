import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {attachPilot} from '../extension/rustpilot.js';

// All events, tabs and responses below exist only in this test process.
function fixture(t) {
  const ports=[], alarms=[], timers=[];
  const tab={id:1,windowId:2,groupId:3,title:'Test',url:'https://example.test/a?q=hidden'};
  const hidden={...tab,id:4,incognito:true};
  const events=()=>{
    let callback;
    return {addListener:fn=>{callback=fn;},fire:arg=>callback?.(arg)};
  };
  const bridge={
    extension:{inIncognitoContext:false},
    declarativeNetRequest:{getEnabledRulesets:async()=>['ads']},
    scripting:{getRegisteredContentScripts:async()=>[{id:'youtube-ads'}]},
    alarms:{onAlarm:events(),create:async(name,options)=>{alarms.push({name,...options});}},
    runtime:{
      getManifest:()=>({version_name:'test'}),
      connectNative:host=>{
        assert.equal(host,'fr.sillage.browser');
        const messages=[];
        const port={messages,onDisconnect:events(),onMessage:events(),
          postMessage:msg=>messages.push(msg),disconnect:()=>port.onDisconnect.fire()};
        ports.push(port);
        return port;
      }
    },
    tabs:{query:async()=>[tab,hidden],get:async id=>id===tab.id?tab:hidden,getZoom:async()=>1},
    tabGroups:{query:async()=>[{id:3},{id:5}]},
    windows:{getAll:async()=>[{id:2,tabs:[tab]},{id:6,incognito:true,tabs:[hidden]}]},
    sessions:{getRecentlyClosed:async()=>[{tab:{...tab,sessionId:'test'}}]},
    bookmarks:{getChildren:async()=>[tab]},history:{search:async()=>[tab]},
    readingList:{query:async()=>[tab]},storage:{local:{get:async()=>({sleepMinutes:30})}},
    management:{getAll:async()=>[{name:'RustChrome',enabled:true}]}
  };
  const api={
    native:async({op})=>{
      if(op==='spaces')return [{id:'test',tabs:[tab]}];
      assert.equal(op,'performance');
      return {mode:'light'};
    },
    identity:async()=>'test',options:async()=>({automatic:false})
  };
  globalThis.chrome=bridge;
  t.after(()=>{delete globalThis.chrome;});
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>timers.push({fn,ms}));
  return {ports,alarms,timers,bridge,attach:()=>attachPilot('fr.sillage.browser',api)};
}

test('A lost port can reconnect after worker suspension, without duplicate subscriptions',t=>{
  const {ports,alarms,timers,bridge,attach}=fixture(t);
  attach();
  for(const ms of [2000,4000,8000,16000]){
    const port=ports.at(-1);
    port.disconnect();
    port.disconnect();
    assert.equal(timers.length,1);
    assert.equal(timers[0].ms,ms);
    timers.shift().fn();
  }
  const previous=ports.at(-1);
  previous.disconnect();
  assert.equal(alarms.length,1);
  assert.equal(alarms[0].delayInMinutes,32000/60000);
  assert.equal(timers.length,0);
  bridge.alarms.onAlarm.fire({name:'sillage-sync'});
  assert.equal(ports.length,5);
  bridge.alarms.onAlarm.fire(alarms[0]);
  bridge.alarms.onAlarm.fire(alarms[0]);
  previous.disconnect();
  assert.equal(ports.length,6);
  assert.deepEqual(ports.at(-1).messages,[{op:'pilotSubscribe',v:1}]);
  assert.equal(timers.length,0);
});

test('A visible home page wakes a pending port and expired retries cannot reconnect it twice',async t=>{
  const {bridge,ports,timers}=fixture(t);
  const event=()=>{const listeners=[];return {
    addListener:fn=>listeners.push(fn),
    fire:(...args)=>listeners.map(fn=>fn(...args))
  }};
  const url='chrome-extension://fixture/index.html';
  Object.assign(bridge.runtime,{
    id:'fixture',getURL:path=>'chrome-extension://fixture/'+path,
    onInstalled:event(),onStartup:event(),onMessage:event()
  });
  bridge.contextMenus={onClicked:event()};
  bridge.storage.onChanged=event();
  bridge.alarms.onAlarm=event();
  const manifest=JSON.parse(await readFile(new URL('../extension/manifest.json',import.meta.url),'utf8'));
  // An unchanged entry URL can reactivate a worker predating RustPilot on upgrade.
  assert.equal(manifest.background.service_worker,`worker-${manifest.version}.js`);
  assert.equal(manifest.background.type,'module');
  await import(new URL('../extension/'+manifest.background.service_worker,import.meta.url));
  assert.equal(ports.length,1);
  const send=(sender,reply)=>bridge.runtime.onMessage.fire({op:'pilotWake'},sender,reply);
  const home={id:'fixture',url,tab:{incognito:false}};
  ports[0].disconnect();
  for(const sender of [{...home,id:'elsewhere'},{...home,tab:{incognito:true}},
                       {...home,url:'https://example.test/index.html'}]){
    send(sender,()=>assert.fail('Untrusted message was answered'));
  }
  assert.equal(ports.length,1);
  const wake=()=>new Promise(resolve=>send(home,resolve));
  assert.deepEqual(await wake(),{data:true});
  await wake();
  assert.equal(ports.length,2);
  ports[1].disconnect();
  timers.shift().fn();
  assert.equal(ports.length,2,'stale timer must not consume the next retry');
  timers.shift().fn();
  assert.equal(ports.length,3);
  assert.deepEqual(ports[2].messages,[{op:'pilotSubscribe',v:1}]);

  const nativeCalls=[];
  bridge.storage.local.get=async()=>({sillageId:'test-profile'});
  bridge.runtime.sendNativeMessage=async (host,command)=>{
    nativeCalls.push({host,command});
    return {ok:true,data:true};
  };
  const setting={op:'setWindowsOption',key:'startup',enabled:true};
  const set=msg=>new Promise(resolve=>bridge.runtime.onMessage.fire(msg,home,resolve));
  bridge.runtime.onMessage.fire(setting,{...home,tab:{incognito:true}},()=>assert.fail('Private sender'));
  assert.ok((await set({...setting,key:'path'})).error);
  assert.ok((await set({...setting,enabled:1})).error);
  assert.equal(nativeCalls.length,0);
  assert.deepEqual(await set({...setting,path:'ignored'}),{data:true});
  assert.deepEqual(nativeCalls,[{host:'fr.sillage.browser',command:{...setting,profile:'test-profile'}}]);
});

test('A failed initial subscription schedules a single retry, never in private mode',t=>{
  const {bridge,ports,timers,attach}=fixture(t);
  bridge.extension.inIncognitoContext=true;
  attach();
  assert.equal(ports.length,0);
  bridge.extension.inIncognitoContext=false;
  const connect=bridge.runtime.connectNative;
  bridge.runtime.connectNative=host=>{
    const port=connect(host);
    port.postMessage=()=>{throw Error('port closed');};
    return port;
  };
  attach();
  assert.equal(timers.length,1);
  bridge.runtime.connectNative=connect;
  timers.shift().fn();
  assert.equal(ports.length,2);
  assert.equal(ports[1].messages[0].op,'pilotSubscribe');
});

test('All catalogued reads return through the extension port with mock browser data',async t=>{
  const {ports,attach}=fixture(t);
  const catalog=JSON.parse((await readFile(new URL('../rustpilot.json',import.meta.url),'utf8')).replace(/^\uFEFF/,''));
  attach();
  const port=ports[0];
  const inputs={'tabs.zoom_get':{id:1},'spaces.get':{id:'test'}};
  let serial=0;
  for(const {name:action} of catalog.filter(a=>!a.write)){
    await port.onMessage.fire({serial:++serial,action,args:inputs[action]??{}});
    const reply=port.messages.at(-1);
    assert.equal(reply.serial,serial,action);
    assert.equal(reply.ok,true,action+' '+reply.error);
    assert.notEqual(reply.data,undefined,action);
    assert.ok(!JSON.stringify(reply.data).includes('hidden'),action);
    if(action==='tabs.list'||action==='state') assert.equal(reply.data.total??reply.data.tabs,1);
    if(action==='windows.list'||action==='groups.list') assert.equal(reply.data.length,1);
  }
  assert.ok(serial>0);
  await port.onMessage.fire({serial:++serial,action:'tabs.zoom_get',args:{id:4}});
  assert.equal(port.messages.at(-1).ok,false);
});
