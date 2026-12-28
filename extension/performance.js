import {sheet,el,heading,note,btn,row,choice,native,promptBox,flash,link} from './ui.js';
import {candidate,park} from './sleep.js';
export async function resources(){
 const page=sheet('Mémoire et performances');
 const body=el('section');page.append(body);
 const hint=note('Lecture des compteurs Windows…');body.append(hint);
 const [stats,tabs,prefs]=await Promise.all([native('performance'),chrome.tabs.query({windowType:'normal'}),chrome.storage.local.get('sleepMinutes')]);
 if(!body.isConnected)return;
 hint.remove();
 const card=el('div','box');card.id='memory-card';
 const ordinary=tabs.filter(t=>!t.incognito);
 const possible=ordinary.filter(t=>candidate(t));
 for(const [name,value] of [['Processus',stats.processes],['Mio privés',stats.measured?Math.round(stats.privateBytes/1048576):'–'],['En veille',ordinary.filter(t=>t.discarded).length]]){
   const cell=el('div');cell.append(el('b','',value),el('small','',name));card.append(cell);
 }
 const refresh=btn('Actualiser les mesures','refresh-cw',resources,'',true);card.append(refresh);
 const mode=choice({light:'Léger',standard:'Standard'},stats.light?'light':'standard',async value=>{
   mode.disabled=true;
   try{await native('setPerformance',{mode:value});flash('Réglage enregistré. Fermez toutes les fenêtres puis relancez RustChrome pour l’appliquer.')}
   catch(e){mode.value=stats.light?'light':'standard';throw e}
   finally{mode.disabled=false}
 });
 mode.ariaLabel='Mode de lancement';
 body.append(card,note('Mesure ponctuelle des processus RustChrome de cette installation, tous profils confondus. La mémoire privée inclut les pages qui ne résident pas en RAM.'),
   row('Mode au démarrage',mode),note('Le mode léger adapte le nombre de processus au processeur du PC et libère plus tôt la mémoire JavaScript inutilisée. Il garde au plus une page en cache pour les retours rapides. Revenir plus loin dans l’historique peut recharger la page. Les sites restent isolés et les applications en arrière-plan s’arrêtent à la fermeture. Le réglage s’applique au prochain démarrage complet.'),
   heading('Libérer de la mémoire'));
 const current=prefs.sleepMinutes||0;
 const schedule=choice({0:'Manuelle',15:'15 minutes',30:'30 minutes',60:'1 heure',120:'2 heures'},String(current),async value=>{
   if(value!=='0'&&!await promptBox('Mettre les onglets inactifs en veille ?','Les pages se rechargent quand vous y revenez. Des formulaires, appels silencieux ou travaux non enregistrés pourraient être interrompus. Épinglez les pages à protéger.',[],'Activer')){
     schedule.value=String((await chrome.storage.local.get('sleepMinutes')).sleepMinutes||0);return;
   }
   await chrome.storage.local.set({sleepMinutes:Number(value)});
   flash(value==='0'?'Veille programmée désactivée.':'Veille programmée activée pour ce profil.');
 });
 schedule.ariaLabel='Veille des onglets';
 const parkSelection=async list=>{
    if(!await promptBox('Mettre en veille ?',list.length+' onglet(s) resteront ouverts et se rechargeront à leur prochaine activation. Vérifiez que vos modifications sont enregistrées.',[],'Mettre en veille'))return;
    const total=await park(list);
    await resources();flash(total===1?'Un onglet mis en veille.':total+' onglets mis en veille.');
 };
 const label=possible.length===0?'Aucun onglet à mettre en veille':possible.length===1?'Mettre cet onglet en veille':'Mettre les '+possible.length+' onglets en veille';
 const bulk=btn(label,'moon',()=>parkSelection(possible),'primary');
 bulk.disabled=possible.length===0;
 body.append(row('Veille des onglets',schedule),note('RustChrome écarte les fenêtres privées, les pages actives, les onglets épinglés, les sources sonores et plusieurs services de travail et de messagerie. La vérification a lieu toutes les cinq minutes si vous activez la veille automatique.'),bulk);
 if(possible.length)body.append(heading('Onglets disponibles'));
 for(const tab of possible)body.append(btn(tab.title||new URL(tab.url).hostname,'moon',()=>parkSelection([tab]),'wide'));
 body.append(heading('Réglages avancés'),link('Paramètres des performances','settings','settings/performance'),link('État des onglets','panels-top-left','discards/'));
}
