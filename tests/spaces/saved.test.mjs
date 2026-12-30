import test from 'node:test';
import assert from 'node:assert/strict';

// In-memory model of the panel. No browser, profile or simulated user input.
test('Espaces repliés, recherche locale et services distants indisponibles', async t=>{
  const node=tag=>({
    tag,dataset:{},children:[],
    setAttribute(name,value){this[name]=value},
    append(...children){this.children.push(...children)},
    replaceChildren(...children){this.children=children},
    add(option){this.append(option)},
    querySelector(tag){return this.children.find(child=>child.tag===tag)}
  });
  const ids=new Map();
  function get(id){
    if(!ids.has(id))ids.set(id,node(id));
    return ids.get(id);
  }
  get('panel').open=true;
  const list=[
    {name:'Veille',tabs:Array.from({length:500},(_,i)=>({title:'Étude '+i,url:'https://example.test/'+i}))},
    {name:'Équipe',tabs:[
      {title:'Agenda',url:'https://agenda.example.test/',group:{title:'Réunions',id:0}},
      {title:'Exclu',url:'https://example.test/?access_token=example'}
    ]}
  ];
  const fields={
    document:{
      createElement:node,createElementNS:(_,tag)=>node(tag),
      getElementById:get,querySelectorAll:()=>[]
    },
    Option:class {children=[]},window:new EventTarget(),
    chrome:{
      extension:{inIncognitoContext:false},
      windows:{getCurrent:async()=>({tabs:[]})},
      runtime:{sendMessage:async()=>({data:list})},
      storage:{local:{get:async()=>{throw Error('offline')}}},
      sessions:{getRecentlyClosed:async()=>{throw Error('unavailable')}}
    }
  };
  Object.assign(globalThis,fields);
  t.after(()=>{for(const key of Object.keys(fields))delete globalThis[key]});
  const {spaces}=await import('../../extension/spaces.js');
  await spaces();
  const all=item=>[item,...item.children.flatMap(all)];
  const controls=all(get('content'));
  const boxes=controls.filter(item=>item.className==='box sp-space');
  assert.equal(boxes.length,2);
  assert.equal(controls.filter(item=>item.className==='wide sp-tab').length,0);
  assert.equal(controls.filter(item=>item.title==='Organiser').length,1);
  assert.ok(controls.some(item=>item.textContent==='Historique récent indisponible.'));
  const filter=controls.find(item=>item.className==='sp-search');
  const search=value=>{
    filter.value=value;
    filter.oninput();
    return boxes.map(item=>!item.hidden);
  };
  assert.deepEqual(search('ETUDE'),[true,false]);
  assert.equal(all(boxes[0]).filter(item=>item.className==='wide sp-tab').length,4);
  assert.deepEqual(search('reunions'),[false,true]);
  assert.deepEqual(search('exclu'),[false,false]);
  assert.deepEqual(search('equipe'),[false,true]);
  assert.deepEqual(search(''),[true,true]);
  const details=controls.find(item=>item.className==='sp-details');
  details.open=true;
  details.ontoggle();
  assert.equal(all(details).filter(item=>item.className==='wide sp-tab').length,500);
  assert.equal(details.ontoggle,null);
});
