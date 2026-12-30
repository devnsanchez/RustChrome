import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// In-memory fixture for the actual new-tab module. No browser or user profile.
test('The home photo waits for preferences and visibility, then survives tab switches', async t=>{
  const css=await readFile(new URL('../extension/theme.css',import.meta.url),'utf8');
  const rules=css.split('\n').filter(line=>line.includes('.landscape')&&line.includes('url('));
  assert.equal(rules.length,2);
  for(const rule of rules)assert.match(rule,/body\[data-photo\] \.landscape/);
  const node=()=>({dataset:{},style:{},classList:{toggle(){}},setAttribute(){},append(){},
    replaceChildren(){this.draws=(this.draws??0)+1}});
  const elements=new Map(),body=node(),events=new EventTarget();
  const get=id=>{
    if(!elements.has(id))elements.set(id,node());
    return elements.get(id);
  };
  const local=Promise.withResolvers();
  let changed,reads=0,sessionReads=0;
  const globals={
    document:Object.assign(events,{body,hidden:false,documentElement:node(),getElementById:get,
      createElement:node,createElementNS:node,querySelectorAll:()=>[]}),
    window:new EventTarget(),location:{hash:''},matchMedia:()=>new EventTarget(),
    chrome:{storage:{
      local:{get(){reads++;return local.promise}},
      session:{async get(){sessionReads++;return {}}},
      onChanged:{addListener(fn){changed=fn}}
    }}
  };
  Object.assign(globalThis,globals);
  t.after(()=>{for(const key of Object.keys(globals))delete globalThis[key]});
  const visibility=hidden=>{events.hidden=hidden;events.dispatchEvent(new Event('visibilitychange'))};
  await import('../extension/home.js');
  assert.ok(!('photo' in body.dataset));
  visibility(true);
  const select=wallpaper=>changed({preferences:{newValue:{wallpaper,showClock:false}}},'local');
  select('nuit');
  local.resolve({preferences:{wallpaper:'fjord',showClock:false}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(!('photo' in body.dataset));
  assert.equal(body.dataset.wall,'nuit');
  visibility(false);
  assert.ok('photo' in body.dataset);
  visibility(true);
  assert.ok('photo' in body.dataset);
  select('minimal');
  visibility(false);
  assert.ok(!('photo' in body.dataset));
  visibility(true);
  select('aube');
  assert.ok(!('photo' in body.dataset));
  visibility(false);
  assert.equal(body.dataset.wall,'aube');
  assert.ok('photo' in body.dataset);
  changed({engineCheck:{newValue:{newer:true}}},'local');
  assert.equal(get('signin').hidden,true);
  changed({googleEmail:{newValue:'test@example.invalid'}},'session');
  assert.equal(get('signin').hidden,true);
  changed({preferredAccount:{newValue:'google'}},'local');
  changed({googleEmail:{newValue:'test@example.invalid'}},'session');
  assert.equal(get('signin').hidden,false);
  assert.equal(get('signin').title,'Compte Google · test@example.invalid');
  changed({preferredAccount:{newValue:'microsoft'}},'local');
  assert.equal(get('signin').title,'Se connecter à Microsoft');
  changed({preferredAccount:{newValue:'none'}},'local');
  assert.equal(get('signin').hidden,true);
  assert.equal(get('signin').onclick,null);
  assert.equal(get('shortcuts').draws,1);
  assert.equal(get('current-engine').draws,1);
  changed({preferences:{newValue:{engine:'Bing',showClock:false}}},'local');
  assert.equal(get('shortcuts').draws,1);
  assert.equal(get('current-engine').draws,2);
  changed({preferences:{newValue:{engine:'Bing',showClock:false,shortcuts:[]}}},'local');
  assert.equal(get('shortcuts').draws,2);
  assert.equal(reads,1);
  assert.equal(sessionReads,1);
});
