// node tests/worker-bench.mjs [directory of a checkout's extension]
// Synthetic in-memory Chrome APIs. Count work at the worker boundary. No
// browser, network, real tabs, user profile or Windows performance counters.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dir=process.argv[2]?pathToFileURL(resolve(process.argv[2])+'/'):new URL('../extension/',import.meta.url);
const load=path=>import(new URL(path,dir));
const {sleepInactive}=await load('sleep.js');
const {configureAdBlock}=await load('ads/control.js');
const {pilot}=await load('rustpilot.js');
const {collect,apply}=await load('categories.js');

async function scenario(size){
  let urls=0,transferred=0,discarded=0,writes=0,bytes=0,reads=0;
  const tabs=Array.from({length:size},(_,id)=>({
    id,windowType:'normal',active:id===0,highlighted:id===0,pinned:id%10===1,
    autoDiscardable:true,audible:id%10===2,discarded:id%10>=5,status:'complete',
    lastAccessed:Date.now()-3_600_000,title:'Tab '+id,
    get url(){urls++;return 'https://example.test/'+id+'?ref=123'}
  }));
  const history=Array.from({length:size*10},(_,i)=>({
    url:'https://example.test/'+i,lastVisitTime:size*10-i
  }));
  const store={sleepMinutes:15};
  globalThis.chrome={
    extension:{inIncognitoContext:false},
    storage:{local:{
      async get(key){reads++;return {[key]:structuredClone(store[key])}},
      async set(value){writes++;bytes+=Buffer.byteLength(JSON.stringify(value));Object.assign(store,structuredClone(value))}
    }},
    tabs:{
      async query(opts){
        const criteria=Object.entries(opts);
        const result=tabs.filter(tab=>criteria.every(([k,v])=>tab[k]===v));
        transferred+=result.length;
        return result;
      },
      async get(id){return tabs[id]},
      async discard(){discarded++;return {discarded:true}}
    },
    history:{async search({endTime=Infinity,maxResults}){
      return history.filter(row=>row.lastVisitTime<endTime).slice(0,maxResults)
    }},
    declarativeNetRequest:{async getEnabledRulesets(){reads++;return ['ads']}},
    scripting:{async getRegisteredContentScripts(){reads++;return [{id:'youtube-ads'}]}}
  };
  await configureAdBlock();
  const filterReads=reads;
  await sleepInactive();
  const sleepRows=transferred;
  assert.equal(discarded,3*size/10-1);

  const list=()=>pilot('tabs.list',{limit:10},{});
  for(let i=0;i<30;i++)await list();
  urls=0;
  const samples=[];
  for(let i=0;i<100;i++){
    const start=performance.now();
    const page=await list();
    samples.push(performance.now()-start);
    assert.equal(page.items.length,10);
    assert.equal(page.total,size);
    assert.equal(page.items[9].url,'https://example.test/9');
  }
  const pageReads=urls/samples.length;
  samples.sort((a,b)=>a-b);
  const round=async()=>{
    const data=await collect(['history'],'google');
    assert.equal(data.history.length,history.length);
    const report=await apply({history:[],changes:{history:[]}},['history'],'google');
    assert.deepEqual(report,{added:0,skipped:0,warnings:[],changed:false});
  };
  await round();
  writes=bytes=0;
  await round();
  return {tabs:size,filterReads,sleepRows,discarded,pageReads,
    pageMs:{p50:samples[49],p95:samples[94],p99:samples[98]},
    history:history.length,unchangedStorageWrites:writes,unchangedJsonBytes:bytes};
}

for(const size of [20,500])console.log(JSON.stringify(await scenario(size)));
