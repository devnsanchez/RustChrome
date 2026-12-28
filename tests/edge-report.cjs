// node tests/edge-report.cjs .cache/edge-sillage-<timestamp>.json
// A stopped run requires --partial. Keep unmatched trials outside all statistics.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const partial = !d.finished && process.argv[3]==='--partial';
assert.ok(d.finished || partial);
const runs = [{started:d.started,finished:d.finished??null,pairs:d.pairs}];
if(partial){
  assert.equal(process.argv.length,4);
  d.plannedPairs=d.pairs;
  d.pairs=0;
  while(d.pairs<d.plannedPairs && d.tests.filter(t=>t.pair===d.pairs+1).length===3) d.pairs++;
  d.unmatched=d.tests.filter(t=>t.pair>d.pairs);
  d.tests=d.tests.filter(t=>t.pair<=d.pairs);
  assert.ok(d.pairs>0 && d.pairs<d.plannedPairs && d.unmatched.length<3);
}
for(const file of process.argv.slice(partial?4:3)){
  const more=JSON.parse(fs.readFileSync(file,'utf8'));
  for(const key of ['versions','extension','windows','cpu','logical','node','speedometer','builds','protocol','edgeFlags'])
    assert.deepEqual(more[key],d[key]);
  assert.ok(more.finished && more.started>d.finished);
  runs.push({started:more.started,finished:more.finished,pairs:more.pairs});
  for(const t of more.tests)d.tests.push({...t,pair:t.pair+d.pairs});
  d.pairs+=more.pairs;
  d.finished=more.finished;
}
const trials = d.tests;
const kinds = ['Edge', 'Avant', 'Projet'];
const names = ['Edge', 'Sillage avant', 'Sillage optimisé'];
const modes = ['single', 'same', 'multi'];
const titles = ['1 onglet', '1 page + 10 du même site', '11 sites distincts'];
const med = xs => {
  const v = xs.filter(Number.isFinite).sort((a,b) => a-b);
  return v.length ? (v[(v.length-1)>>1]+v[v.length>>1])/2 : null;
};
const fmt = (n,p=1) => n===null ? '—' : n.toLocaleString('fr-FR',{minimumFractionDigits:p,maximumFractionDigits:p});
const pct = (n,ref) => ref>0 && n!==null ? (n/ref-1)*100 : null;
const sign = n => n===null ? '—' : (n<0?'−':n>0?'+':'')+fmt(Math.abs(n))+' %';
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const between = (xs,p=1) => fmt(Math.min(...xs),p)+' à '+fmt(Math.max(...xs),p);
const cycles = Array.from({length:d.pairs},(_,i)=>i+1);
const series = n => trials.filter(t=>t.pair===n);
const readingMode = t => t.readings.every(r=>r.visible===false) ? 'masqué'
  : t.readings.every(r=>r.visible===true) ? 'visible' : 'variable';
const workMode = t => t.work.visible!==t.work.end ? 'variable' : t.work.visible==='visible' ? 'visible' : 'masqué';
// Reject the whole cycle symmetrically if any run is CPU-saturated.
const cpuLimit=70;
const stable=cycles.filter(n=>series(n).every(t=>t.systemCpuPct<cpuLimit));
assert.ok(stable.length,'Aucun cycle complet sous le seuil CPU');
const matched = fn => stable.filter(n=>{
  const modes = new Set(series(n).map(fn));
  return modes.size===1 && !modes.has('variable');
});
assert.ok(d.pairs>=1 && trials.length===3*d.pairs && !d.speedometer);
for (const n of cycles) assert.deepEqual(series(n).map(t=>t.kind).sort(),[...kinds].sort());
for (const t of [...trials,...(d.unmatched||[])]) {
  assert.ok(t.closed && t.readings.length===7 && (t.kind==='Edge' || t.modeLight));
  assert.ok(Math.abs(med(t.readings.map(r=>r.loadMs))-t.loadMs)<0.01);
  for (const k of modes) {
    const m=t[k];
    assert.equal(m.tabs,k==='single'?1:11);
    assert.equal(m.frames.length,3);
    for(const key of ['ramMiB','commitMiB','processes']) assert.equal(m[key],med(m.frames.map(x=>x[key])));
    if(k!=='single') assert.ok(m.loads.length===10 && m.loads.every(x=>Number.isFinite(x) && x>0));
    for (const f of m.frames) {
      if(f.cpu){
        assert.equal(f.cpu.length,f.processes);
        f.cpuMs=f.cpu.reduce((s,[,ms])=>s+ms,0);
        delete f.cpu;
      }
    }
  }
  assert.equal(t.background.work.visible,'hidden');
  assert.equal(t.background.work.end,'hidden');
  for(const sample of [t,t.background]) for (const name of ['js','dom']){
    const w=sample.work[name];
    assert.equal(w.checksum,trials[0].work[name].checksum);
    assert.equal(w.times.length,7);
    assert.ok(Math.abs(med(w.times)-sample[name+'Ms'])<.01);
  }
}
const readCycles=matched(readingMode), workCycles=matched(workMode);
function metric(label,get,subset=stable){
  const samples=kinds.map(k=>trials.filter(t=>t.kind===k && subset.includes(t.pair)).map(get));
  const values=samples.map(med);
  const [edge,old,current]=values;
  const wins=subset.filter(n=>{
    const value=k=>get(series(n).find(t=>t.kind===k));
    return value('Projet')<value('Edge');
  }).length;
  return {label,cycles:subset,values,vsEdge:pct(current,edge),vsBefore:pct(current,old),wins,samples};
}
const memory=modes.map((k,i)=>metric(titles[i],t=>t[k].ramMiB));
const timings=[
  metric('Chargement · 1 onglet',t=>t.loadMs,readCycles),
  metric('Chargement · 10 pages du même site',t=>med(t.same.loads)),
  metric('Chargement · 10 sites ajoutés',t=>med(t.multi.loads)),
  metric('Tri JavaScript · onglet sélectionné',t=>t.jsMs,workCycles),
  metric('Mise en page · onglet sélectionné',t=>t.domMs,workCycles),
  metric('Tri JavaScript · autre onglet masqué',t=>t.background.jsMs),
  metric('Mise en page · autre onglet masqué',t=>t.background.domMs)
];
const other=[
  ...modes.map((k,i)=>metric('Octets privés en Mio · '+titles[i],t=>t[k].commitMiB)),
  ...modes.map((k,i)=>metric('Processus · '+titles[i],t=>t[k].processes)),
  metric('CPU navigateur au repos (%) · 11 sites',t=>t.multi.idleCpuPct)
];
const data={...d,runs,summary:{kinds,cpuLimit,stable,readCycles,workCycles,memory,timings,other}};
const output=path.resolve(__dirname,'../docs/Comparatif-Edge-Sillage-Rust');
const leaders=rows=>rows.filter(r=>r.cycles.length && r.vsEdge<0).length;
const memWins=leaders(memory), timeWins=leaders(timings);
const max=Math.ceil(Math.max(...memory.flatMap(r=>r.values))/100)*100;
const td=(v,p=1)=>'<td>'+fmt(v,p)+'</td>';
const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.map(h=>'<th scope="col">'+h+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r+'</tr>').join('')+'</tbody></table></div>';
const diff=n=>'<td class="'+(n<0?'good':n>0?'cost':'')+'">'+sign(n)+'</td>';
const matrix=(rows,unit)=>table([unit,...names,'vs Edge','vs avant','Duels¹'],rows.map(r=>
  '<th scope="row">'+r.label+'</th>'+r.values.map(v=>td(v)).join('')+diff(r.vsEdge)+diff(r.vsBefore)+
  '<td>'+(r.cycles.length?r.wins+' / '+r.cycles.length:'—')+'</td>'));
const plots=memory.map(r=>'<section><h3>'+r.label+'</h3>'+r.values.map((v,i)=>
  '<div class="bar"><span class="b'+i+'" style="width:'+(v/max*100).toFixed(2)+'%"></span><b>'+fmt(v,0)+'</b></div>').join('')+'</section>').join('');
const detail=table(['Cycle · navigateur','Document','Calcul','CPU du PC','CPU calcul','CPU autre onglet','RAM 1','RAM 1 + 10','RAM 11'],
  trials.map(t=>'<th scope="row">'+t.pair+' · '+names[kinds.indexOf(t.kind)]+'</th><td>'+readingMode(t)+'</td><td>'+workMode(t)+'</td>'+
  [t.systemCpuPct,t.workCpuPct,t.background.cpuPct].map(n=>'<td>'+fmt(n)+' %</td>').join('')+modes.map(k=>td(t[k].ramMiB,0)).join('')));
const elapsed=table(['Cycle · navigateur','1 page','Même site','Sites distincts','Tri','Mise en page','Tri masqué','Mise en page masquée'],
  trials.map(t=>'<th scope="row">'+t.pair+' · '+names[kinds.indexOf(t.kind)]+'</th>'+
    [t.loadMs,med(t.same.loads),med(t.multi.loads),t.jsMs,t.domMs,t.background.jsMs,t.background.domMs].map(n=>td(n)).join('')));
const variation=table(['Mesure',...names],[...memory,...timings].map(r=>'<th scope="row">'+r.label+'</th>'+
 r.samples.map(v=>'<td>'+(v.length?between(v):'—')+'</td>').join('')));
const date=new Date(d.started).toLocaleDateString('fr-FR',{dateStyle:'long',timeZone:'Europe/Paris'});
const html=`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sillage optimisé et Microsoft Edge · Performances locales</title>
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
.plots{display:grid;grid-template-columns:repeat(auto-fit,minmax(265px,1fr));gap:26px;margin:14px 0 24px}
.bar{margin:5px 48px 5px 0;display:flex;align-items:center;font-size:14px;gap:8px;white-space:nowrap}.bar span{height:13px;flex-shrink:0;border-radius:0 3px 3px 0}
.scroll{overflow-x:auto;margin:.5em 0}table{width:100%;border-collapse:collapse;font-size:14px;white-space:nowrap}
td,th{padding:10px 9px;border-bottom:1px solid #dfe6eb;text-align:right}th:first-child{text-align:left}
thead{background:#eff4f6;color:#384e60}th{font-weight:600}.good{color:#006651;font-weight:650}.cost{color:#974318;font-weight:650}
summary{font-weight:600;cursor:pointer}details{margin-top:18px}li{margin:6px 0}footer{margin:24px 0 40px;border-top:1px solid #ccd7db;padding-top:16px}
@media print{body{width:100%;font-size:11pt}tr,section{break-inside:avoid}h2,h3{break-after:avoid}.scroll{overflow:visible}table{font-size:8pt;white-space:normal}td,th{padding:5px}.plots{grid-template-columns:repeat(3,1fr)}*{print-color-adjust:exact}}
</style></head>
<body><header><div class="meta"><span>SILLAGE &nbsp; / &nbsp; PERFORMANCES WINDOWS</span><span>${date.toUpperCase()}</span></div>
<h1>Sillage optimisé et Microsoft Edge</h1>
<p class="lead">${stable.length===1?'Sur le seul cycle retenu,':'Sur les cycles retenus,'} Sillage occupe moins de RAM qu’Edge dans <b>${memWins} des 3 scénarios</b>. Son temps médian est inférieur dans <b>${timeWins} des ${timings.filter(t=>t.cycles.length).length} mesures de vitesse comparables</b>.</p>
<p class="fine">Edge ${esc(d.versions[0])} · Sillage ${esc(d.versions[2])} avant et après · Chromium ${esc(d.versions[1])} · Mode léger · ${stable.length} ${stable.length===1?'cycle retenu':'cycles retenus'} sur ${d.pairs} complets</p></header>
${partial?'<p><b>Série interrompue.</b> Une session distincte de Sillage a été détectée. Les essais se sont arrêtés pour la préserver. Le dernier cycle incomplet est archivé dans le JSON sous <code>unmatched</code> et exclu de tous les calculs.</p>':''}
<p>Si la charge moyenne du PC atteint ${cpuLimit} % pour un navigateur, le cycle entier est écarté pour les trois versions. ${stable.length===1?'Seul le cycle '+stable[0]+' est retenu. Les temps ne suffisent pas à établir un avantage durable.':'Les calculs retiennent les cycles '+stable.join(', ')+'.'} Le détail ci-dessous et le fichier de mesures conservent chaque essai terminé.</p>
<h2>RAM privée en mémoire physique</h2>
<p>Chaque barre représente la médiane en Mio, sur la même échelle de 0 à ${max}. Les onze onglets restent chargés.</p>
<div class="key">${names.map((n,i)=>'<span><i class="b'+i+'"></i>'+n+'</span>').join('')}</div>
<div class="plots" aria-hidden="true">${plots}</div>
${matrix(memory,'RAM privée · Mio')}
<p class="fine">¹ Nombre de cycles où Sillage optimisé obtient une valeur inférieure à Edge. Les deux colonnes d’écart comparent la médiane optimisée à celle d’Edge et à celle de Sillage avant modification. Un signe − indique un gain.</p>
<h2>Durée médiane par opération</h2>
${matrix(timings,'Durée · ms')}
<p class="fine">Les deux lots de dix pages indiquent le temps <b>par page</b>. Les mesures de chargement excluent le lancement du navigateur et les commandes de pilotage. Elles vont du début de navigation à la fin de l’événement <code>load</code>. Un calcul DOM inclut la création des éléments et le calcul forcé de leurs dimensions.</p>
<p>Les calculs dans le dernier onglet sont systématiquement masqués. Pour l’onglet sélectionné, ${readCycles.length}/${stable.length} cycles retenus ont une visibilité comparable au chargement et ${workCycles.length}/${stable.length} pendant le calcul. Un onglet sélectionné peut être masqué par Windows.</p>
<p>La charge totale du PC pendant les essais varie de ${between(trials.map(t=>t.systemCpuPct))} %. Des compilations ont tourné en parallèle. Les écarts de temps peuvent refléter cette charge. Ces mesures locales ne permettent pas de conclure sur la fluidité à l’écran, la vidéo, les sites distants ou tous les usages.</p>
${stable.length>1?'<details open><summary>Dispersion des résultats entre les cycles · minimum et maximum</summary>'+variation+'<p class="fine">Mio pour les trois premières lignes et millisecondes pour les autres. Une valeur isolée ne donne aucune information sur la variabilité.</p></details>':''}
<h2>Ce que Rust change</h2>
<p>Le lanceur choisit une cible de quatre, six ou huit processus de rendu selon le nombre de processeurs logiques. Sur ce PC, la cible passe de quatre à huit et le navigateur peut répartir des onglets d’un même site sur plusieurs processus. L’isolation des sites reste prioritaire.</p>
<p>Rust ajuste aussi le cache de navigation, diffère certains préchargements et demande à V8 de récupérer plus tôt la mémoire JavaScript inutilisée. Il autorise un deuxième travail de compilation Sparkplug à partir de huit processeurs logiques. L’hôte Rust évite des copies de messages et traite la demande de compteurs de RustPilot directement.</p>
<p>L’accueil attend d’être visible avant de charger le décor choisi. Le mode léger conserve au plus une page pour un retour immédiat. Un retour plus ancien ou la première ouverture d’un panneau peut donc demander du temps. Le mode standard reste disponible dans « Performances » après redémarrage complet.</p>
<p class="fine">Lors du contrôle séparé de l’historique, RustPilot a refusé le premier retour sur l’ancienne et la nouvelle version. Le comportement des retours successifs reste à vérifier. <a href="../VERIFICATION.md">Détails des contrôles</a></p>
<h2>Conditions de mesure</h2>
<ul>
<li>${esc(d.cpu.trim())}, ${d.logical} processeurs logiques, ${fmt(d.ramGiB,0)} Gio de RAM, Windows ${esc(d.windows)}. Profils de test neufs à chaque passage, sans import de compte. Edge utilise CDP et Sillage passe uniquement par RustPilot.</li>
<li>Une page de préchauffage précède sept navigations vers des pages locales de 120 fiches. La page principale reste ouverte. Le premier lot ajoute dix pages d’un second site. Après leur fermeture, le deuxième ajoute dix sites distincts. Les demandes d’ouverture sont espacées d’au moins 200 ms environ.</li>
<li>Windows mesure la RAM résidente privée de l’arbre de processus, hôte Rust inclus pour Sillage, hors pages partagées. Trois relevés commencent 2,5 s après confirmation des chargements. Les octets privés incluent aussi la mémoire engagée non résidente.</li>
<li>Avec 11 sites, chaque série de calculs commence par un échauffement, puis sept répétitions de 45 filtrages et tris sur 6 000 entrées et sept répétitions de 12 reconstructions de 450 lignes. Les résultats des calculs sont contrôlés. Le test se répète après remplacement du dernier onglet par un onglet masqué du même site.</li>
<li>Les médianes de chaque passage ont le même poids. Pour le document et les calculs de l’onglet sélectionné, seuls les cycles de visibilité homogène et identique entre navigateurs sont comparés. Les lots sont ouverts en arrière-plan. Les données de chaque passage sont conservées. Les résultats initiaux à deux navigateurs ont été refaits avec un serveur qui continue de répondre pendant les commandes RustPilot.</li>
</ul>
<details open><summary>Ordre de passage, visibilité, charge totale du PC et RAM en Mio</summary>${detail}
<p class="fine">« CPU du PC » exclut les pauses réservées à l’attente d’une baisse de charge. Les colonnes suivantes couvrent les calculs de chaque onglet, navigation incluse. Ce sont les charges de tout le système.</p></details>
<details open><summary>Temps par passage en millisecondes</summary>${elapsed}
<p class="fine">Les colonnes « Tri » et « Mise en page » concernent l’onglet sélectionné. Les deux dernières concernent le dernier onglet ajouté.</p></details>
<details open><summary>Contrôle sur tous les cycles complets, y compris les passages sous forte charge</summary>
<p class="fine">Les chiffres ci-dessous permettent de voir l’effet du seuil de charge choisi pendant les essais préparatoires. Les durées peuvent aussi inclure des pages de visibilité différente. Elles constituent un contrôle descriptif.</p>
${table(['Mio puis ms',...names],[
  ...modes.map((k,i)=>metric(titles[i],t=>t[k].ramMiB,cycles)),
  metric(timings[0].label,t=>t.loadMs,cycles),
  metric(timings[1].label,t=>med(t.same.loads),cycles),
  metric(timings[2].label,t=>med(t.multi.loads),cycles),
  metric(timings[3].label,t=>t.jsMs,cycles),
  metric(timings[4].label,t=>t.domMs,cycles),
  metric(timings[5].label,t=>t.background.jsMs,cycles),
  metric(timings[6].label,t=>t.background.domMs,cycles)
].map(r=>'<th scope="row">'+r.label+'</th>'+r.values.map(v=>td(v)).join('')))}
</details>
<details><summary>Mémoire engagée, nombre de processus et CPU du navigateur</summary>
${table(['Médianes',...names],other.map((r,i)=>'<th scope="row">'+r.label+'</th>'+r.values.map(v=>td(v,i===6?2:i<3?1:0)).join('')))}
<p class="fine">Le CPU au repos est mesuré pendant deux secondes environ, rapporté à la capacité totale et retenu si les processus restent les mêmes. Cette courte fenêtre sert d’indication.</p></details>
<footer><a href="Comparatif-Edge-Sillage-Rust.json">Mesures détaillées et empreintes</a> · <a href="../tests/edge-sillage.cjs">Protocole</a> · <a href="../src/performance.rs">Réglages Rust</a> · <a href="Comparatif-Edge-Sillage.html">Comparatif initial</a></footer>
</body></html>\n`;
fs.writeFileSync(output+'.json',JSON.stringify(data,null,2)+'\n');
fs.writeFileSync(output+'.html',html);
console.log({readCycles,workCycles,memWins,timeWins});
console.table([...memory,...timings,...other].map(r=>[r.label,...r.values.map(v=>fmt(v,2)),sign(r.vsEdge),sign(r.vsBefore),r.wins]));
