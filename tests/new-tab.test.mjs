import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveFirstTab} from '../extension/new-tab.js';

const tab={id:7,url:'chrome://newtab/',status:'complete',incognito:false};
async function startup({first=[tab],current=tab,contexts=[]}={}){
  const changes=[];
  await resolveFirstTab({
    tabs:{
      async query(){return first},
      async get(){if(!current)throw Error('Closed');return current},
      async update(id,options){changes.push({id,...options})}
    },
    runtime:{async getContexts(){return contexts}}
  },async()=>{});
  return changes;
}

test('A cold start uses the registered new-tab provider once, with a clean address',async()=>{
  for(const url of ['chrome://newtab/','chrome://new-tab-page/']){
    const current={...tab,url};
    assert.deepEqual(await startup({first:[current],current}),[{id:7,url:'chrome://newtab/'}]);
  }
});

test('Startup leaves other sites, restored tabs, private windows and pending navigations alone',async()=>{
  for(const scenario of [
    {first:[]},{first:[tab,tab]},{first:[{...tab,incognito:true}]},
    {first:[{...tab,title:'Nouvel onglet · RustChrome'}]},
    {first:[{...tab,url:'https://example.org/'}]},
    {first:[{...tab,url:'chrome-extension://other/index.html'}]},
    {contexts:[{contextType:'TAB'}]},{current:null},
    {current:{...tab,status:'loading'}},{current:{...tab,pendingUrl:'https://example.org/'}},
    {current:{...tab,url:'https://example.org/'}}
  ])assert.deepEqual(await startup(scenario),[]);
});
