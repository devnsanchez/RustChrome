import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('RustChrome uses the same name on the new tab, tools and transfer extension',async()=>{
  const load=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
  const brand='RustChrome';
  for(const [dir,name,pages] of [
    ['extension',brand,['index','reader','popup','capture']],
    ['transfer','Transfert vers '+brand,['popup']]
  ]){
    const manifest=JSON.parse(await load(dir+'/manifest.json'));
    assert.equal(manifest.name,name);
    assert.ok(manifest.action.default_title.startsWith(name));
    assert.ok(manifest.description.includes(brand));
    for(const page of pages){
      const path=dir+'/'+page+'.html';
      assert.match(await load(path),/<title>[^<]*RustChrome<\/title>/,path);
    }
  }
});

// Only an in-memory document fixture. No browser, user profile or input events.
test('Home icons are immediately available and tools extend the existing set',async()=>{
  const {glyphs}=await import('../extension/glyphs.js');
  const html=await readFile(new URL('../extension/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/<header|<footer|id="(?:menu|profiles|signin|customize|resources|spaces|library)"|data-open=|Personnaliser/);
  assert.match(html,/<nav[^>]+id="shortcuts"/);
  for(const [,key] of html.matchAll(/data-icon="([^"]+)"/g))assert.ok(glyphs[key],key);
  for(const key of ['plus','ellipsis','check','chevron-down','search'])assert.ok(glyphs[key]);
  assert.equal(glyphs['trash-2'],undefined);
  await import('../extension/tools-glyphs.js');
  for(const key of ['trash-2','shield-check','languages','crop','copy','arrow-left'])assert.ok(glyphs[key],key);
});

test('A hidden new tab waits before reading settings and building its UI', {timeout:3000}, async t=>{
  const ready=Promise.withResolvers(), styles=Promise.withResolvers();
  const events=new EventTarget(), fields=new Map(), links=[];
  let localReads=0,sessionReads=0,changed;
  const messages=[];
  const element=()=>({
    dataset:{},style:{},classList:{toggle(){}},children:[],
    showModal(){this.open=true},setAttribute(){},add(){},
    replaceChildren(...items){this.children=items},
    append(...items){this.children.push(...items)}
  });
  const get=id=>{
    if(!fields.has(id))fields.set(id,element());
    return fields.get(id);
  };
  const globals={
    document:{
      hidden:true,body:element(),documentElement:element(),
      createElement:element,createElementNS:element,querySelectorAll:()=>[],getElementById:get,
      head:{append(link){links.push(link);styles.resolve(link)}},
      addEventListener(type,listener){
        events.addEventListener(type,listener);
        if(type==='visibilitychange')ready.resolve();
      },
      removeEventListener:(...args)=>events.removeEventListener(...args)
    },
    Option:class {},window:new EventTarget(),location:{hash:''},matchMedia:()=>new EventTarget(),
    chrome:{extension:{inIncognitoContext:false},runtime:{
      async sendMessage(request){messages.push(request);throw Error('Host not ready');}
    },storage:{
      local:{async get(){localReads++;return {preferences:{showClock:false,showShortcuts:false}}},
        onChanged:{addListener(listener){changed=listener}}},
      session:{async get(){sessionReads++;return {}}}
    }}
  };
  Object.assign(globalThis,globals);
  t.after(()=>{for(const key of Object.keys(globals))delete globalThis[key]});
  const boot=import('../extension/home.js');
  await ready.promise;
  events.dispatchEvent(new Event('visibilitychange'));
  assert.equal(fields.size,0);
  assert.equal(localReads,0);
  assert.equal(sessionReads,0);
  assert.deepEqual(messages,[]);
  document.hidden=false;
  events.dispatchEvent(new Event('visibilitychange'));
  await boot;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(localReads,1);
  assert.equal(sessionReads,0);
  assert.equal(fields.has('signin'),false);
  assert.deepEqual(messages,[{op:'pilotWake'}]);
  assert.equal(get('shortcuts').children.length,0);
  assert.equal(links.length,0);
  changed({preferences:{newValue:{showClock:false,showShortcuts:true}}},'local');
  assert.equal(get('shortcuts').children.length,7);

  // The dialog must wait for its styles, even for direct links to it.
  location.hash='#menu';
  document.hidden=true;
  chrome.extension.inIncognitoContext=true;
  await import('../extension/home.js?direct');
  assert.equal(messages.length,1);
  const css=await styles.promise;
  assert.ok(css.href.endsWith('/home-panels.css'));
  assert.equal(css.rel,'stylesheet');
  assert.ok(!get('panel').open);
  css.onload();
  await import('../extension/home-panels.js');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('panelTitle').textContent,'Menu Fjord');
  assert.ok(get('panel').open);
  location.hash='#customize';
  window.dispatchEvent(new Event('hashchange'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('panelTitle').textContent,'Personnaliser RustChrome');
  assert.equal(get('content').children[1].children.length,4);
  assert.equal(links.length,1);
  location.hash='#unknown';
  window.dispatchEvent(new Event('hashchange'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('panelTitle').textContent,'Personnaliser RustChrome');
  location.hash='#menu';
  window.dispatchEvent(new Event('hashchange'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('panelTitle').textContent,'Menu Fjord');
  assert.equal(get('content').children[0].className,'menu-start');
  assert.equal(get('content').children[0].children.length,3);
});

test('Only the panel stylesheet defines the dialog layout and its mobile override',async()=>{
  const style=name=>readFile(new URL('../extension/'+name,import.meta.url),'utf8');
  const main=await style('theme.css'), sheets=await style('home-panels.css');
  assert.doesNotMatch(main,/#panel\{|\.wallpapers\{/);
  assert.match(main,/body\[data-photo\] \.landscape/);
  assert.doesNotMatch(main,/#resources|#customize|\.signature|#menu/);
  assert.match(sheets,/\.wallpapers\{display:grid/);
  assert.match(sheets,/@media\(max-width:615px\)\{#panel\{margin:8px auto/);
});

test('The home page and tools share distinct, high-contrast focus and selection indicators',async()=>{
  const load=name=>readFile(new URL('../extension/'+name,import.meta.url),'utf8');
  const [main,tools,html]=await Promise.all(['theme.css','tools.css','index.html'].map(load));
  for(const css of [main,tools]){
    assert.match(css,/::selection\{background:var\(--accent\);color:var\(--action\)\}/);
    assert.match(css,/html\{accent-color:var\(--accent\)\}/);
  }
  const luminance=hex=>{
    const digits=hex.length===3?[...hex].map(c=>c+c):hex.match(/../g);
    const [r,g,b]=digits.map(d=>{
      const v=parseInt(d,16)/255;
      return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  };
  for(const selector of [':root{',':root[data-tone=dark]{']){
    const palette=css=>Object.fromEntries([...css.split(selector)[1].split('}')[0]
      .matchAll(/--([a-z]+):#([a-f0-9]+)/g)].map(([,name,v])=>[name,v]));
    const base=palette(main);
    assert.deepEqual(palette(tools),base);
    const roles=['surface','panel','raised','ink','muted','line','border','focus','accent','action'];
    assert.deepEqual(roles.map(role=>base[role]),selector===':root{'
      ? ['eff5fa','ffffff','e3edf6','11273e','465e77','cbdbe8','607891','0c598d','006962','ffffff']
      : ['0d1828','172436','203249','edf6ff','acc3d9','304760','7b96b1','a7f4ff','56ddc7','0d2032']);
    const [low,high]=[base.action,base.accent].map(luminance).sort((a,b)=>a-b);
    assert.ok((high+.05)/(low+.05)>=4.5);
    assert.notEqual(base.focus,base.accent);
    for(const [role,min] of [['focus',3],['accent',3],['ink',4.5],['muted',4.5]]){
      for(const bg of ['surface','panel','raised']){
        const [low,high]=[base[role],base[bg]].map(luminance).sort((a,b)=>a-b);
        assert.ok((high+.05)/(low+.05)>=min,`${selector} ${role} on ${bg}`);
      }
    }
  }
  assert.match(html,/id="query"[^>]+role="combobox"[^>]+aria-controls="matches"/);
  assert.match(html,/id="matches"[^>]+role="listbox"/);
  assert.match(main,/\[aria-selected=true\].*::before.*width:2px;height:14px/);
});
