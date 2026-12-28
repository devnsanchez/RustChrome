'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {makeReport}=require('./edge-navigation-report.cjs');

// In-memory fixture only. No driver, filesystem writes or installed browsers.
function fixture(){
  const run={
    pairs:2, tests:[], builds:{Edge:'e',Avant:'a',Projet:'p'},
    started:'2026-12-27T13:00:00Z',finished:'2026-12-27T13:05:00Z',
    cpu:'CPU',logical:12,ramGiB:32,versions:['1','2','3']
  };
  for(const pair of [1,2]){
    for(const [index,kind] of ['Edge','Avant','Projet'].entries()){
      const time=10*pair+index;
      const visible=pair===2&&kind==='Edge';
      const readings=(n,visible=false)=>Array.from({length:n},()=>({
        loadMs:time,visible,domLoadingMs:2,entered:3,built:4,responseMs:1
      }));
      const memory=tabs=>{
        const stats={ramMiB:time*2,commitMiB:time*4,processes:3};
        return {...stats,tabs,frames:[-1,0,1].map(delta=>({...stats,ramMiB:stats.ramMiB+delta})),
          ...(tabs===11?{readings:readings(10),loads:Array(10).fill(time)}:{})};
      };
      const work=visibility=>({
        work:{visible:visibility,end:visibility,js:{checksum:7,times:Array(7).fill(time)},
          dom:{checksum:8,times:Array(7).fill(time)}},jsMs:time,domMs:time
      });
      run.tests.push({pair,kind,closed:true,modeLight:true,product:kind,
        firstPage:memory(1),single:memory(1),same:memory(11),multi:memory(11),
        systemCpuPct:kind==='Projet'&&pair===1?80:30,readCpuPct:30,
        warm:{visible},readings:readings(7,visible),backgroundReadings:readings(7),
        loadMs:time,...work('visible'),background:work('hidden')});
    }
  }
  return run;
}

test('Charge et visibilité filtrent des cycles entiers sans mélanger les mesures',()=>{
  const input=fixture();
  const {data:{summary:s},html}=makeReport([input]);
  assert.deepEqual(s.stable,[2]);
  assert.deepEqual(s.readCycles,[1]);
  assert.deepEqual(s.bgCycles,[1,2]);
  assert.deepEqual(s.memory[0].values,[30,32,34]);
  assert.deepEqual(s.matchedMemory[1].values,[20,22,24]);
  assert.deepEqual(s.direct[0].observed.map(s=>s.pair),[1]);
  assert.deepEqual(s.direct[1].observed.map(s=>s.pair),[1,2]);
  assert.deepEqual(s.timings[0].values,[10,11,12]);
  assert.deepEqual(s.control.timings[0].values,[null,null,null]);
  assert.equal(s.timings[0].wins,0);
  assert.doesNotMatch(html,/NaN|Infinity/);
});

test('Un échec de fermeture, de calcul ou une mesure manquante invalide le rapport',()=>{
  for(const alter of [
    t=>{t.closed=false},t=>{t.work.js.checksum++},
    t=>{t.multi.frames.pop()},t=>{t.backgroundReadings.pop()}
  ]){
    const input=fixture();
    alter(input.tests[2]);
    assert.throws(()=>makeReport([input]));
  }
});

test('Un passage isolé est conservé hors des statistiques en mode partiel',()=>{
  const input=fixture();
  delete input.finished;
  input.tests.length=4;
  assert.throws(()=>makeReport([input]));
  const {data}=makeReport([input],{partial:true});
  assert.equal(data.pairs,1);
  assert.equal(data.unmatched.length,1);
  assert.deepEqual(data.summary.memory[0].values,[20,22,24]);
});
