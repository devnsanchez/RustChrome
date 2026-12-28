// node tests/edge-navigation-report.cjs .cache/edge-sillage-<timestamp>.json [--partial]
// Variante de edge-report.cjs pour les essais de navigation --navigation.
// Construction pure pour les tests. Seule la CLI écrit dans docs/.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const kinds = ['Edge', 'Avant', 'Projet'];
const names = ['Edge', 'Sillage initial', 'Sillage candidat'];
const modes = ['firstPage', 'single', 'same', 'multi'];
const titles = ['Première page locale', 'Après sept navigations', '1 page + 10 du même site', '11 sites distincts'];
const cpuLimit = 70;
const defaultName = 'Comparatif-Edge-Sillage-Navigation';
const med = xs => {
  const v = xs.filter(Number.isFinite).sort((a,b) => a-b);
  return v.length ? (v[(v.length-1)>>1]+v[v.length>>1])/2 : null;
};
const fmt = (n,p=1) => !Number.isFinite(n) ? '—' : n.toLocaleString('fr-FR',{minimumFractionDigits:p,maximumFractionDigits:p});
const pct = (n,ref) => ref>0 && Number.isFinite(n) ? (n/ref-1)*100 : null;
const sign = n => !Number.isFinite(n) ? '—' : (n<0?'−':n>0?'+':'')+fmt(Math.abs(n))+' %';
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const between = (xs,p=1) => {
  const values=xs.filter(Number.isFinite);
  if (!values.length) return '—';
  const low=Math.min(...values), high=Math.max(...values);
  return low===high?fmt(low,p):fmt(low,p)+' à '+fmt(high,p);
};
const readingMode = rows => rows.every(r=>r.visible===false) ? 'masqué'
  : rows.every(r=>r.visible===true) ? 'visible' : 'variable';
const workMode = t => t.work.visible!==t.work.end ? 'variable' : t.work.visible==='visible' ? 'visible' : 'masqué';
const readingTime = rows => med(rows.map(r=>r.loadMs));
const cpu = x => Number.isFinite(x)?fmt(x)+' %':'—';
const countCycles = n => n+' cycle'+(n>1?'s':'');
const numbers = xs => xs.length?xs.join(', '):'—';
const td=(v,p=1)=>'<td>'+fmt(v,p)+'</td>';
const header=s=>'<th scope="row">'+s+'</th>';
const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.map(h=>'<th scope="col">'+h+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r+'</tr>').join('')+'</tbody></table></div>';
const diff=n=>'<td class="'+(n<0?'good':n>0?'cost':'')+'">'+sign(n)+'</td>';
const matrix=(rows,unit)=>table([unit,...names,'Écart avec Edge','Écart initial','Gains¹'],rows.map(r=>
  header(r.label)+r.values.map(v=>td(v)).join('')+diff(r.vsEdge)+diff(r.vsBefore)+
  '<td>'+(r.cycles.length?r.wins+' / '+r.cycles.length:'—')+'</td>'));

function collect(inputs, partial) {
  assert.ok(inputs.length>0, 'Fichier de mesures manquant');
  const first=inputs[0];
  const d={...first,runs:[],tests:[],unmatched:[],plannedPairs:0,pairs:0};
  assert.ok(!first.speedometer && kinds.every(k=>first.builds[k]));
  for (const [index,run] of inputs.entries()) {
    for(const key of ['versions','extension','windows','cpu','logical','node','speedometer','builds','labels','protocol','edgeFlags'])
      assert.deepEqual(run[key],first[key],'Conditions différentes pour '+key);
    assert.ok(run.finished || (partial && index===inputs.length-1), 'Série non terminée. Utiliser --partial.');
    if(index) assert.ok(Date.parse(run.started)>=Date.parse(d.finished),'Ordre ou chevauchement des séries');
    assert.ok(Number.isInteger(run.pairs) && run.pairs>0);
    d.runs.push({started:run.started,finished:run.finished??null,pairs:run.pairs});
    d.finished=run.finished??null;
    const shift=d.plannedPairs;
    d.plannedPairs+=run.pairs;
    const complete=new Set();
    for(let i=1;i<=run.pairs;i++){
      const group=run.tests.filter(t=>t.pair===i);
      assert.equal(new Set(group.map(t=>t.kind)).size,group.length,'Doublon dans un cycle');
      if(group.length===3) complete.add(i);
      else assert.ok(!run.finished,'Cycle manquant dans une série terminée');
    }
    for (const entry of run.tests) {
      assert.ok(kinds.includes(entry.kind) && Number.isInteger(entry.pair) && entry.pair>=1 && entry.pair<=run.pairs);
      const t=structuredClone(entry);
      t.pair+=shift;
      (complete.has(entry.pair)?d.tests:d.unmatched).push(t);
    }
    d.pairs+=complete.size;
  }
  assert.ok(d.pairs && d.tests.length===3*d.pairs,'Aucun cycle complet');
  return d;
}

function check(trial,reference){
  const t=trial;
  assert.ok(t.closed && (t.kind==='Edge' || t.modeLight),'Instance non fermée ou mode incorrect');
  for(const rows of [t.readings,t.backgroundReadings,t.same.readings,t.multi.readings]){
    assert.equal(rows.length,rows===t.readings||rows===t.backgroundReadings?7:10);
    assert.ok(rows.every(r=>Number.isFinite(r.loadMs) && r.loadMs>0 && typeof r.visible==='boolean'));
  }
  assert.ok(Math.abs(readingTime(t.readings)-t.loadMs)<0.011);
  for (const k of modes) {
    const m=t[k];
    assert.equal(m.tabs,k==='single'||k==='firstPage'?1:11);
    assert.equal(m.frames.length,3);
    for(const key of ['ramMiB','commitMiB','processes']) {
      assert.ok(m.frames.every(f=>Number.isFinite(f[key]) && f[key]>0));
      assert.equal(m[key],med(m.frames.map(x=>x[key])));
    }
    if(m.loads) {
      assert.equal(m.loads.length,10);
      assert.ok(m.loads.every((v,i)=>Math.abs(v-m.readings[i].loadMs)<0.011));
    }
    for (const f of m.frames) {
      if(f.cpu){
        assert.equal(f.cpu.length,f.processes);
        f.cpuMs=f.cpu.reduce((s,[,ms])=>s+ms,0);
        delete f.cpu;
      }
    }
  }
  for(const sample of [t,t.background]){
    assert.ok(['visible','hidden'].includes(sample.work.visible) && ['visible','hidden'].includes(sample.work.end));
    for (const name of ['js','dom']){
      const w=sample.work[name];
      assert.equal(w.checksum,reference.work[name].checksum);
      assert.ok(w.times.length===7 && w.times.every(x=>Number.isFinite(x)&&x>0));
      assert.ok(Math.abs(med(w.times)-sample[name+'Ms'])<.011);
    }
  }
}

function makeReport(inputs,{partial=false,variant=false}={}) {
  const outputName=defaultName+(variant?'-Variante':'');
  const otherReport=defaultName+(variant?'':'-Variante');
  const d=collect(inputs,partial);
  const trials=d.tests;
  for(const t of [...trials,...d.unmatched]) check(t,trials[0]);
  const cycles=[...new Set(trials.map(t=>t.pair))];
  const series=n=>trials.filter(t=>t.pair===n);
  const stable=cycles.filter(n=>series(n).every(t=>Number.isFinite(t.systemCpuPct) && t.systemCpuPct<cpuLimit));
  const matched=fn=>cycles.filter(n=>{
    const modes=new Set(series(n).map(fn));
    return modes.size===1 && !modes.has('variable');
  });
  const hidden=fn=>cycles.filter(n=>series(n).every(t=>fn(t)==='masqué'));
  const readCycles=matched(t=>readingMode(t.readings));
  const warmCycles=matched(t=>t.warm?readingMode([t.warm]):'variable');
  const workCycles=matched(workMode);
  const bgCycles=hidden(t=>readingMode(t.backgroundReadings));
  const bgWork=hidden(t=>workMode(t.background));

  // Keep the entire triple or none of it. Never condition membership on scores.
  function metric(label,get,subset=cycles){
    const usable=subset.filter(n=>series(n).every(t=>Number.isFinite(get(t))));
    const samples=kinds.map(k=>trials.filter(t=>t.kind===k && usable.includes(t.pair)).map(get));
    const values=samples.map(med);
    const [edge,old,current]=values;
    const wins=usable.filter(n=>{
      const value=k=>get(series(n).find(t=>t.kind===k));
      return value('Projet')<value('Edge');
    }).length;
    return {label,cycles:usable,values,vsEdge:pct(current,edge),vsBefore:pct(current,old),wins,samples};
  }
  const memorySpecs=modes.map((k,i)=>[titles[i],t=>t[k].ramMiB,cycles]);
  const commitSpecs=modes.map((k,i)=>[titles[i],t=>t[k].commitMiB,cycles]);
  const timeSpecs=[
    ['Navigation · onglet sélectionné',t=>readingTime(t.readings),readCycles],
    ['Chargement · 10 pages du même site',t=>readingTime(t.same.readings),hidden(t=>readingMode(t.same.readings))],
    ['Chargement · 10 sites ajoutés',t=>readingTime(t.multi.readings),hidden(t=>readingMode(t.multi.readings))],
    ['Tri JavaScript · onglet sélectionné',t=>t.jsMs,workCycles],
    ['Mise en page · onglet sélectionné',t=>t.domMs,workCycles],
    ['Tri JavaScript · onglet masqué',t=>t.background.jsMs,bgWork],
    ['Mise en page · onglet masqué',t=>t.background.domMs,bgWork],
    ['Navigation · onglet masqué fixe',t=>readingTime(t.backgroundReadings),bgCycles]
  ];
  const summarize=(specs,filter=cycles)=>specs.map(([label,get,valid])=>metric(label,get,valid.filter(n=>filter.includes(n))));
  const memory=summarize(memorySpecs),commit=summarize(commitSpecs),timings=summarize(timeSpecs);
  const matchedMemory=memorySpecs.slice(0,2).map(([name,get],i)=>metric(name,get,i?readCycles:warmCycles));
  const control={memory:summarize(memorySpecs,stable),commit:summarize(commitSpecs,stable),timings:summarize(timeSpecs,stable)};
  const allTimings=timeSpecs.map(([label,get])=>metric(label,get));
  const other=[
    ...modes.map((k,i)=>metric('Processus · '+titles[i],t=>t[k].processes)),
    metric('CPU du navigateur · 11 sites (%)',t=>t.multi.idleCpuPct)
  ];
  // A mismatch in one participant need not invalidate a direct two-way
  // comparison of the other two. Keep these out of the three-way totals.
  const direct=[];
  for(const [label,get,mode] of [
    [...memorySpecs[0].slice(0,2),t=>t.warm?readingMode([t.warm]):'variable'],
    [...memorySpecs[1].slice(0,2),t=>readingMode(t.readings)],
    [...timeSpecs[0].slice(0,2),t=>readingMode(t.readings)],
    [...timeSpecs[3].slice(0,2),workMode],
    [...timeSpecs[4].slice(0,2),workMode]
  ]){
    for (const reference of ['Edge','Avant']){
      const observed=[];
      for (const n of cycles){
        const base=series(n).find(t=>t.kind===reference);
        const next=series(n).find(t=>t.kind==='Projet');
        if(mode(next)!=='variable' && mode(base)===mode(next)){
          observed.push({pair:n,visibility:mode(next),base:get(base),next:get(next)});
        }
      }
      const base=med(observed.map(o=>o.base)),next=med(observed.map(o=>o.next));
      direct.push({label,reference,observed,base,next,delta:pct(next,base)});
    }
  }
  // Keep the entire distribution, including slow loads in mixed-visibility
  // cycles. With only 21 or 30 samples p95 is descriptive, not a guarantee.
  const tails=[];
  for(const [label,read] of [
    ['Onglet sélectionné',t=>t.readings],['Second onglet masqué',t=>t.backgroundReadings],
    ['Même site',t=>t.same.readings],['Sites distincts',t=>t.multi.readings]
  ]){
    for (const kind of kinds) {
      const sorted=trials.filter(t=>t.kind===kind).flatMap(t=>read(t).map((r,i)=>
        ({pair:t.pair,index:i+1,visible:r.visible,ms:r.loadMs}))).sort((a,b)=>a.ms-b.ms);
      tails.push({label,kind,n:sorted.length,p95:sorted[Math.ceil(0.95*sorted.length)-1].ms,max:sorted.at(-1)});
    }
  }
  const stage=(label,read,get,valid)=>metric(label,t=>{
    const times=read(t).map(get);
    return times.every(Number.isFinite)?med(times):null;
  },valid);
  const stages=[];
  for(const [name,read,valid] of [['Sélectionné',t=>t.readings,readCycles],['Masqué fixe',t=>t.backgroundReadings,bgCycles]]){
    stages.push(stage(name+' · fin de réception',read,r=>r.responseMs,valid),
      stage(name+' · début du document',read,r=>r.domLoadingMs,valid),
      stage(name+' · début du script',read,r=>r.entered,valid),
      stage(name+' · création des fiches',read,r=>r.built-r.entered,valid));
  }
  const summary={kinds,names,cycles,cpuLimit,stable,readCycles,workCycles,bgCycles,bgWork,
    memory,matchedMemory,commit,timings,other,allTimings,control,stages,direct,tails};
  const data={...d,summary};
  const count=(rows,field)=>rows.filter(r=>r.cycles.length && r[field]<0).length;
  const comparable=timings.filter(t=>t.cycles.length).length;
  const max=Math.ceil(Math.max(...memory.flatMap(r=>r.values))/100)*100;
  const plots=memory.map(r=>'<section><h3>'+r.label+'</h3>'+r.values.map((v,i)=>
    '<div class="bar"><span class="b'+i+'" style="width:'+(v/max*100).toFixed(2)+'%"></span><b>'+fmt(v,0)+'</b></div>').join('')+'</section>').join('');
  const key=t=>header(t.pair+' · '+names[kinds.indexOf(t.kind)]);
  const detail=table(['Cycle · navigateur','Première page','Lecture','Calcul','CPU moyen','Lecture','Lecture masquée','Même site','Sites distincts','Calcul','Calcul masqué'],
    trials.map(t=>key(t)+'<td>'+(t.warm?readingMode([t.warm]):'—')+'</td><td>'+readingMode(t.readings)+'</td><td>'+workMode(t)+'</td>'+
      [t.systemCpuPct,t.readCpuPct,t.backgroundReadCpuPct,t.same.cpuPct,t.multi.cpuPct,t.workCpuPct,t.background.cpuPct].map(n=>'<td>'+cpu(n)+'</td>').join('')));
  const perRun=(specs,heads)=>table(['Cycle · navigateur',...heads],trials.map(t=>key(t)+specs.map(([,get])=>td(get(t))).join('')));
  const elapsed=perRun(timeSpecs,['1 page','Même site','Sites distincts','Tri','Mise en page','Tri masqué','Listes masquées','Page masquée']);
  const simple=(rows,unit)=>table([unit,...names,'Cycles'],rows.map(r=>
    header(r.label)+r.values.map(v=>td(v)).join('')+'<td>'+numbers(r.cycles)+'</td>'));
  const variation=table(['Mesure',...names],[...memory,...timings].map(r=>header(r.label)+r.samples.map(v=>'<td>'+between(v)+'</td>').join('')));
  const products=k=>[...new Set(trials.filter(t=>t.kind===k).map(t=>t.product))].join(', ');
  const stamps=table(['Version','Produit signalé','Copie de test','Empreinte SHA-256'],kinds.map((k,i)=>header(names[i])+
    '<td>'+esc(products(k))+'</td><td>'+esc(d.labels?.[k]??'—')+'</td><td><code>'+esc(d.builds[k])+'</code></td>'));
  const date=new Date(d.started).toLocaleDateString('fr-FR',{dateStyle:'long',timeZone:'Europe/Paris'});
  const profile=d.labels?.Projet;
  const slow=trials.flatMap(t=>t.readings.filter(r=>r.loadMs>=5000).map(r=>
    '<p>Cycle '+t.pair+' · '+names[kinds.indexOf(t.kind)]+' · Une navigation a duré '+fmt(r.loadMs/1000,2)+
    ' s, dont '+fmt(r.requestMs/1000,2)+' s avant le début de la requête. La cause reste indéterminée. La mesure est conservée.</p>')).join('');
  const decision='<p>Face à Sillage initial, la RAM varie de '+sign(memory[2].vsBefore)+' pour le lot du même site et de '+
    sign(memory[3].vsBefore)+' pour onze sites. Les variations de durée par page pour les deux lots sont respectivement de '+
    sign(timings[1].vsBefore)+' et de '+sign(timings[2].vsBefore)+'.</p>'+
    '<p>Cycles comparables dans l’onglet sélectionné · '+readCycles.length+' sur '+cycles.length+
    '. Cycles complets sous le seuil de charge de 70 % · '+stable.length+' sur '+cycles.length+
    '. Les petits écarts de temps restent indicatifs.</p>'+slow;
  const tested=['r3lean','r3light'].includes(profile);
  const config=tested?'<p>La cible indicative du lanceur Rust passe de huit à six processus de rendu sur ce PC. Le moteur peut la dépasser pour isoler les sites. Le lanceur demande aussi à Chromium de commencer l’analyse du premier bloc HTML principal dès réception et de simplifier la création du document initial vide. Les délais de récupération de mémoire V8 passent de 2 000 et 1 500 ms à 1 200 et 900 ms.</p>'+
    '<p>'+(profile==='r3lean'?'Cette série active en plus le mode d’économie de mémoire de V8. Il peut augmenter le travail de récupération de mémoire.':'Dans cette série, V8 continue de décider automatiquement quand appliquer son mode d’économie de mémoire.')+
    ' <a href="'+otherReport+'.html">Consulter l’autre série</a>. Les séries ont chacune leurs propres passages de référence et des charges différentes.</p>':'';
  const viewports=k=>[...new Set(trials.filter(t=>t.kind===k&&t.screen)
    .map(t=>t.screen[0]+' × '+t.screen[1]+' px, ratio '+fmt(t.screen[2])))].join(' / ');
  const highlights=ref=>'le candidat utilise moins de RAM dans <b>'+count(memory,ref)+' des 4 scénarios</b>'+
    (comparable?' et obtient un temps inférieur dans <b>'+count(timings,ref)+' des '+comparable+' épreuves comparables</b>':'. Aucune durée comparable n’est disponible');
const html=`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sillage et Edge · Navigation et mémoire</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;width:min(1080px,93%);color:#152f40;background:#fff;font:16px/1.53 "Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums}
header{border-top:5px solid #08786d;padding:25px 0 6px}
.meta{display:flex;flex-wrap:wrap;justify-content:space-between;font-size:13px;font-weight:650;color:#38606d;letter-spacing:.07em}
h1,h2,h3,p{margin:0 0 .6em}h1{font-size:clamp(34px,6vw,57px);letter-spacing:-.043em;margin:12px 0;line-height:1.13}
h2{font-size:24px;margin-top:1.4em;border-top:1px solid #c6d5d9;padding-top:.7em;letter-spacing:-.02em}
h3{font-size:16px}a{color:#01685f;text-decoration-thickness:1px;text-underline-offset:3px}
.lead{font-size:19px;max-width:84ch}.fine,li{color:#476171;font-size:14px}.fine{margin-top:9px}
.key{display:flex;flex-wrap:wrap;gap:20px;margin:17px 0;font-size:14px}
i{display:inline-block;width:11px;height:11px;margin-right:6px;border-radius:2px}.b0{background:#3065ac}.b1{background:#8697a8}.b2{background:#057768}
.plots{display:grid;grid-template-columns:repeat(auto-fit,minmax(216px,1fr));gap:26px;margin:14px 0 24px}
.bar{margin:5px 48px 5px 0;display:flex;align-items:center;font-size:14px;gap:8px;white-space:nowrap}.bar span{height:13px;flex-shrink:0;border-radius:0 3px 3px 0}
.scroll{overflow-x:auto;margin:.5em 0}table{width:100%;border-collapse:collapse;font-size:14px;white-space:nowrap}
td,th{padding:10px 9px;border-bottom:1px solid #dfe6eb;text-align:right}th:first-child{text-align:left}
thead{background:#eff4f6;color:#384e60}th{font-weight:600}.good{color:#006651;font-weight:650}.cost{color:#974318;font-weight:650}
summary{font-weight:600;cursor:pointer}details{margin-top:18px}li{margin:6px 0}footer{margin:24px 0 40px;border-top:1px solid #ccd7db;padding-top:16px}
@media print{body{width:100%;font-size:11pt}tr,section{break-inside:avoid}h2,h3{break-after:avoid}.scroll{overflow:visible}table{font-size:8pt;white-space:normal}td,th{padding:5px}.plots{grid-template-columns:repeat(2,1fr)}*{print-color-adjust:exact}}
code{overflow-wrap:anywhere;white-space:normal;font-size:12px}
h4{margin:18px 0 4px}p{max-width:96ch}.callout{border-left:4px solid #08786d;padding:11px 16px;background:#eef7f5}
.callout p:last-child{margin-bottom:0}thead th:first-child{min-width:118px}
@media(max-width:580px){.plots{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.plots h3{min-height:44px;font-size:14px}.bar{margin-right:38px;gap:4px;font-size:12px}th,td{font-size:13px;padding:8px 6px}.lead{font-size:17px}}
</style></head>
<body><header><div class="meta"><span>SILLAGE &nbsp; / &nbsp; PERFORMANCES WINDOWS</span><span>${date.toUpperCase()}</span></div>
<h1>Sillage et Edge</h1>
<p class="lead">${variant?'Variante expérimentale':'Navigation et consommation de mémoire'} · ${countCycles(d.pairs)} ${d.pairs>1?'complets':'complet'} · ${trials.length} passages</p>
<div class="callout">
<p>Face à Edge, ${highlights('vsEdge')}.</p>
<p>Face à la version initiale de Sillage, ${highlights('vsBefore')}.</p>
</div>
<p class="fine">Edge ${esc(d.versions[0])} · Sillage en mode léger · Chromium ${esc(d.versions[1])} · Extension de référence ${esc(d.extension)}</p>
</header><main>
${decision}
${config}
${!d.finished?'<p><b>Série partielle.</b> '+d.pairs+' sur '+d.plannedPairs+' cycles prévus sont complets. Le JSON conserve '+d.unmatched.length+' passage(s) sans triplet complet dans <code>unmatched</code>, hors des calculs.</p>':''}
<p>Les médianes de mémoire utilisent tous les cycles complets. Pour les durées, chaque ligne compare les trois navigateurs sur les mêmes cycles, selon la visibilité relevée. Les écarts comparent le candidat à Edge puis à la version initiale de Sillage. Une valeur négative indique une baisse.</p>
<h2>RAM privée résidente</h2>
<p class="fine">Les graphiques partagent une échelle en Mio de 0 à ${max}. La première page locale sert au préchauffage. La deuxième mesure conserve un seul onglet après sept navigations supplémentaires.</p>
<div class="key">${names.map((n,i)=>'<span><i class="b'+i+'"></i>'+n+'</span>').join('')}</div>
<div class="plots" aria-hidden="true">${plots}</div>
${matrix(memory,'RAM privée · Mio')}
<p class="fine">¹ La colonne Gains compte les cycles où le candidat obtient une valeur strictement inférieure à Edge, sur le nombre de cycles comparables. L’écart entre les médianes peut différer du résultat d’un cycle donné.</p>
<details open><summary>Contrôle de la RAM à un onglet à visibilité égale</summary>
${simple(matchedMemory,'RAM privée · Mio')}
<p class="fine">Seuls les cycles où les trois versions ont signalé la même visibilité pendant les chargements sont retenus ici. La visibilité peut encore changer avant le relevé Windows.</p></details>
<h2>Mémoire privée engagée</h2>
${matrix(commit,'Engagement privé · Mio')}
<p class="fine">La RAM privée mesure les pages en mémoire physique propres aux processus du navigateur. L’engagement privé inclut aussi la mémoire privée non résidente. Les deux valeurs se recoupent et ne s’additionnent pas.</p>
<h2>Durées de navigation et de calcul</h2>
${matrix(timings,'Durée médiane · ms')}
<p>Le délai d’une navigation se termine à la fin de l’événement <code>load</code>. Pour chaque lot de dix pages, le tableau donne la médiane des durées <b>par page</b>. Le lancement, les commandes de pilotage et le délai d’envoi des résultats sont exclus des temps de navigation.</p>
<p>Dans l’onglet sélectionné, la visibilité était homogène et identique entre navigateurs pour ${readCycles.length} sur ${cycles.length} cycles de navigation et ${workCycles.length} sur ${cycles.length} cycles de calcul. La ligne « Navigation · onglet masqué fixe » repose sur sept navigations supplémentaires dans un onglet secondaire. Un tiret indique qu’aucune mesure comparable n’est disponible.</p>
${simple(stages,'Étapes de navigation · ms')}
<p class="fine">La fin de réception, le début du document et le début du script sont trois instants mesurés depuis le début de la navigation. La création des fiches correspond à la durée du code qui construit les 120 éléments. Ces mesures ne constituent pas une mesure de fluidité visuelle.</p>
<h2>Comparaisons directes à visibilité identique</h2>
<p>Ce contrôle complémentaire compare le candidat à une seule référence à la fois, indépendamment de la visibilité de la troisième fenêtre. Les deux premières mesures de chaque référence sont en Mio et les durées en ms. Ces données restent hors du décompte principal. Un seul cycle fournit un repère indicatif.</p>
${table(['Mesure','Référence','Cycles et visibilité','Référence','Candidat','Écart'],direct.map(r=>
  header(r.label)+'<td>'+names[kinds.indexOf(r.reference)]+'</td><td>'+(r.observed.map(o=>o.pair+' · '+o.visibility).join(', ')||'—')+'</td>'+
  td(r.base)+td(r.next)+diff(r.delta)))}
<h2>Variations entre les cycles</h2>
<details open><summary>Chargements les plus longs, tous cycles et visibilités confondus</summary>
${table(['Scénario','Version','Pages','95ᵉ percentile · ms','Maximum · ms','Cycle / page du maximum'],tails.map(r=>
  header(r.label)+'<td>'+names[kinds.indexOf(r.kind)]+'</td>'+td(r.n,0)+td(r.p95)+td(r.max.ms)+'<td>'+r.max.pair+' / '+r.max.index+'</td>'))}
<p class="fine">Le 95ᵉ percentile est la valeur au rang 0,95 × effectif arrondi au supérieur parmi les durées triées. Toutes les pages des cycles complets sont incluses. Le maximum met en évidence des attentes ponctuelles que les médianes peuvent masquer.</p></details>
<p>La charge moyenne du PC varie de ${between(trials.map(t=>t.systemCpuPct))} % selon le passage. Pendant les navigations de l’onglet sélectionné, elle varie de ${between(trials.map(t=>t.readCpuPct))} %. Les autres tâches du PC peuvent modifier les temps mesurés.</p>
${variation}
<p class="fine">Chaque plage couvre les médianes minimale et maximale des passages comparables. Les quatre premières lignes sont en Mio et les autres en millisecondes. Une seule valeur ne permet pas de quantifier la variabilité.</p>
<details open><summary>Ordre de passage, visibilité de l’onglet sélectionné et charge du PC</summary>
${detail}
<p class="fine">Les trois premières colonnes après le nom du navigateur décrivent la visibilité au préchauffage, pendant les sept navigations et aux bornes des calculs. Un onglet sélectionné peut être masqué par Windows. Les pourcentages indiquent la charge du PC pour l’ensemble du passage et pour chaque phase. La moyenne générale exclut la pause de stabilisation précédant les calculs.</p></details>
<details open><summary>RAM privée de chaque passage · Mio</summary>${perRun(memorySpecs,titles)}</details>
<details open><summary>Engagement privé de chaque passage · Mio</summary>${perRun(commitSpecs,titles)}</details>
<details open><summary>Durées de chaque passage · ms</summary>
${elapsed}
<p class="fine">Les trois premières colonnes de durées concernent les chargements. Les colonnes Tri et Mise en page portent sur l’onglet sélectionné. Les trois dernières concernent l’onglet secondaire.</p></details>
<details open><summary>Contrôle sur tous les cycles complets, même si la visibilité diffère</summary>
${simple(allTimings,'Durée médiane · ms')}
<p class="fine">Ce tableau descriptif permet de vérifier l’effet de la visibilité sur la sélection. Aucun passage d’un cycle complet n’en est retiré.</p></details>
<details open><summary>Contrôle supplémentaire sous ${cpuLimit} % de charge du PC</summary>
<p>Un cycle entre dans ce contrôle si la charge moyenne du PC reste inférieure à ${cpuLimit} % pour chacun de ses trois passages. Les mêmes règles de visibilité s’appliquent aux durées. Ce seuil ne modifie pas les tableaux principaux.</p>
${stable.length?'<p>Cycles admissibles · '+numbers(stable)+'</p>'+simple(control.memory,'RAM privée · Mio')+simple(control.commit,'Engagement privé · Mio')+simple(control.timings,'Durées · ms'):'<p>Aucun cycle complet ne remplit cette condition.</p>'}
</details>
<details><summary>Nombre de processus et activité au repos</summary>
${table(['Médiane',...names,'Cycles'],other.map((r,i)=>header(r.label)+r.values.map(v=>td(v,i===modes.length?2:1)).join('')+'<td>'+numbers(r.cycles)+'</td>'))}
<p class="fine">Le CPU du navigateur est rapporté à la capacité totale du PC. La mesure porte sur le court intervalle entre les relevés Windows lorsque les processus sont restés les mêmes. Elle ne permet pas d’estimer l’autonomie.</p></details>
<h2>Versions et protocole</h2>
${stamps}
<p class="fine">Les deux versions de Sillage peuvent afficher le même numéro. Les empreintes identifient les fichiers de test. L’empreinte du protocole est <code>${esc(d.protocol)}</code>.</p>
<ul>
<li>${esc(d.cpu.trim())}, ${d.logical} processeurs logiques, ${fmt(d.ramGiB,0)} Gio de RAM, Windows ${esc(d.windows)}, Node.js ${esc(d.node)}.</li>
<li>Surface de page signalée par le navigateur · ${kinds.map((k,i)=>names[i]+' '+esc(viewports(k)||'—')).join(' · ')}. Le contenu de test a une largeur fixe de 900 pixels CSS.</li>
<li>Chaque cycle comprend Edge, la version initiale de Sillage et le candidat sur des profils temporaires. Sillage est piloté par RustPilot, Edge par une connexion locale CDP. Les pages sont servies en local, sans cache HTTP.</li>
<li>La première page sert de préchauffage. Chaque navigateur effectue ensuite sept navigations dans le premier onglet, puis sept dans un deuxième onglet masqué qui est refermé avant les lots. Les ouvertures d’un lot sont espacées d’au moins 200 ms environ.</li>
<li>Le banc privilégie un départ sous 55 % de charge. Après 15 secondes d’attente il accepte un niveau inférieur à 70 %. La charge peut évoluer ensuite. Les mesures de RAM commencent 2,5 secondes après réception des résultats de chargement.</li>
<li>Le premier lot ajoute dix pages d’un même site au document de départ. Après fermeture du lot, dix sites distincts sont ajoutés. Chaque étape de mémoire est la médiane de trois relevés Windows sur l’arbre de processus, hôte Rust inclus pour Sillage.</li>
<li>Chaque épreuve de calcul comprend un échauffement, puis sept répétitions. Le tri effectue 45 filtrages et classements de 6 000 entrées. Le test de listes reconstruit 450 lignes douze fois avec calcul de leur géométrie. Les résultats des calculs sont contrôlés.</li>
<li>Les médianes donnent le même poids à chaque cycle. La visibilité des pages est relevée ponctuellement. Pour l’onglet sélectionné, les cycles où elle varie ou diffère entre navigateurs sont exclus de la durée concernée. Les tests des lots et de l’onglet secondaire utilisent les cycles où les trois navigateurs signalent des pages masquées.</li>
<li>Ce comparatif décrit des charges synthétiques sur ce PC. Il ne couvre ni les performances de sites distants, ni la vidéo, ni la fluidité au premier plan. Les écarts de temps peuvent varier avec la charge et la gestion des onglets en arrière-plan.</li>
</ul>
</main><footer><a href="${outputName}.json">Données de chaque passage</a> · <a href="../tests/edge-sillage.cjs">Protocole</a> · <a href="../tests/edge-navigation-report.cjs">Calcul des résultats</a></footer>
</body></html>\n`;
  return {data,html};
}
module.exports={makeReport};
if(require.main===module){
  const flags=process.argv.slice(2);
  const variant=flags.includes('--variant');
  const files=flags.filter(x=>x!=='--partial'&&x!=='--variant');
  const {data,html}=makeReport(files.map(f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''))),{partial:flags.includes('--partial'),variant});
  const output=path.resolve(__dirname,'../docs',defaultName+(variant?'-Variante':''));
  fs.writeFileSync(output+'.json',JSON.stringify(data,null,2)+'\n');
  fs.writeFileSync(output+'.html',html);
  const {memory,timings,commit,readCycles,workCycles,stable}=data.summary;
  console.log(output,{readCycles,workCycles,stable});
  console.table([...memory,...timings,...commit].map(r=>[r.label,...r.values.map(v=>fmt(v,2)),sign(r.vsEdge),sign(r.vsBefore),r.wins,r.cycles.length]));
}
