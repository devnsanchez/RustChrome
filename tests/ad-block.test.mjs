import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {adBlockStatus,configureAdBlock} from '../extension/ads/control.js';
import {pilot} from '../extension/rustpilot.js';

const load=async file=>JSON.parse((await readFile(new URL('../'+file,import.meta.url),'utf8')).replace(/^\uFEFF/,''));
function fixture(t){
  const data={rules:['ads','other'],prefs:{},scripts:[]};
  globalThis.chrome={
    extension:{inIncognitoContext:false},
    storage:{local:{get:async()=>({...data.prefs}),set:async fields=>Object.assign(data.prefs,fields)}},
    scripting:{
      getRegisteredContentScripts:async({ids})=>data.scripts.filter(s=>ids.includes(s.id)),
      registerContentScripts:async scripts=>{
        assert.equal(data.scripts.length,0);
        data.scripts.push(...scripts);
      },
      unregisterContentScripts:async({ids})=>{data.scripts=data.scripts.filter(s=>!ids.includes(s.id))}
    },
    declarativeNetRequest:{
      getEnabledRulesets:async()=>data.rules,
      updateEnabledRulesets:async({enableRulesetIds=[],disableRulesetIds=[]})=>{
        if(data.fail)throw Error('Network filter unavailable');
        data.rules=data.rules.filter(id=>!disableRulesetIds.includes(id)).concat(enableRulesetIds);
      }
    }
  };
  t.after(()=>delete globalThis.chrome);
  return data;
}

test('Filtering is on by default and the script is only registered on YouTube',async t=>{
  const data=fixture(t);
  await Promise.all([configureAdBlock(),configureAdBlock()]);
  assert.deepEqual(await adBlockStatus(),{adBlock:true,adBlockNetwork:true,adBlockYouTube:true});
  const [script]=data.scripts;
  const m=await load('extension/manifest.json');
  assert.deepEqual(script.matches,m.host_permissions);
  assert.equal(script.runAt,'document_start');
  assert.equal(script.world,'MAIN');
  for(const match of script.matches)assert.match(match,/^https:\/\/(?:(?:www|m|music)\.)?youtube(?:-nocookie)?\.com\/\*$/);
  const [network]=m.declarative_net_request.rule_resources;
  assert.equal(network.enabled,true);
  const rules=await load('extension/'+network.path);
  assert.equal(new Set(rules.map(rule=>rule.id)).size,rules.length);
  for(const rule of rules){
    assert.equal(rule.action.type,'block');
    assert.ok(!rule.condition.resourceTypes.includes('main_frame'));
    assert.ok(!rule.condition.resourceTypes.includes('media'));
  }
});

test('RustPilot settings persist, survive an upgrade and leave other rules intact',async t=>{
  const data=fixture(t);
  const catalog=await load('rustpilot.json');
  assert.equal(catalog.find(e=>e.name==='settings.set').args['adBlock?'],'boolean');
  await configureAdBlock();
  await assert.rejects(pilot('settings.set',{adBlock:'false'},{}));
  await pilot('settings.set',{adBlock:false},{});
  data.rules.push('ads');
  await configureAdBlock();
  assert.deepEqual(data.rules,['other']);
  const status=await pilot('settings.get',{},{});
  assert.deepEqual(status,{adBlock:false,adBlockNetwork:false,adBlockYouTube:false});
  await Promise.all([configureAdBlock(true),configureAdBlock(false),configureAdBlock(true)]);
  assert.deepEqual(await adBlockStatus(),{adBlock:true,adBlockNetwork:true,adBlockYouTube:true});
});

test('A failed change restores the previous script and preference',async t=>{
  const data=fixture(t);
  await configureAdBlock();
  data.fail=true;
  await assert.rejects(configureAdBlock(false),/Network filter unavailable/);
  assert.deepEqual(await adBlockStatus(),{adBlock:true,adBlockNetwork:true,adBlockYouTube:true});
});
