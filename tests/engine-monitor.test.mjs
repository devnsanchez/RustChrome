import test from 'node:test';
import {strict as assert} from 'node:assert';
import {engineMonitor} from '../extension/engine-monitor.js';
import {verify} from '../tools/check-engine.mjs';
test('une demande manuelle reste prioritaire pendant un contrôle automatique',async()=>{
 for(const settings of [{engineAutomatic:false},{engineAutomatic:true,engineAttempt:1},{engineAutomatic:true}]){
   let count=0;
   const check=engineMonitor({get:async()=>settings,set:async()=>{}},async()=>{
     count++;
     return {installed:'v1',latest:'v1',newer:false};
   },()=>1000);
   const [,first,second]=await Promise.all([check(),check(true),check(true)]);
   assert.equal(first.latest,'v1');
   assert.deepEqual(first,second);
   assert.equal(count,1);
 }
});
test('la fabrication refuse un moteur obsolète, une préversion ou un paquet différent',()=>{
 const pin={tag:'v123.0.0.1-r1',sha256:'b'.repeat(64),published:'2026-10-10'};
 const release={draft:false,prerelease:false,tag_name:pin.tag,published_at:pin.published+'T08:30:00Z',
   assets:[{name:'chrome.7z',digest:'sha256:'+pin.sha256}]};
 verify(pin,release);
 for(const patch of [{tag_name:'v123.0.0.2-r2'},{draft:true},{prerelease:true},{assets:[]},
    {assets:[...release.assets,...release.assets]},{assets:[{name:'chrome.7z',digest:'bad'}]}])
   assert.throws(()=>verify(pin,{...release,...patch}));
});
test('suivi volontaire, horloge corrigée, erreurs et repli sans fuite',async()=>{
 let t=1000,count=0,broken=false;
 const data={};
 const check=engineMonitor({get:async()=>data,set:async x=>Object.assign(data,x)},async()=>{
   count++;if(broken)throw Error('private');
   return {installed:'v1',latest:'v2',newer:true,other:'private'};
 },()=>t);
 await check();assert.equal(count,0);
 data.engineAutomatic=true;
 await Promise.all([check(),check()]);assert.equal(count,1);
 await check();assert.equal(count,1);
 t+=86400000;broken=true;
 await assert.rejects(check());assert.equal(data.engineFailed,t);
 assert.equal(data.engineCheck.newer,true);assert.ok(!JSON.stringify(data).includes('private'));
 t-=100;broken=false;await check();assert.equal(count,3);
 data.engineAutomatic=false;await check(true);assert.equal(count,4);
 assert.equal(data.engineFailed,null);
});
