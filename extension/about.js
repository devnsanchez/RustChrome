import {sheet,heading,note,btn,link,native,row,checkbox} from './ui.js';
export async function about(){
 const page=sheet('À propos de RustChrome');
 const box=document.createElement('section');page.append(box);
 const local=chrome.storage.local;
 const {engineCheck,engineAutomatic,engineFailed}=await local.get(['engineCheck','engineAutomatic','engineFailed']);
 const info=note('Aucune comparaison effectuée.');
 function display(r){
   info.textContent=(r.newer?'Moteur plus récent disponible chez le fournisseur.':'Aucune version stable plus récente détectée.')+' Dernière version publiée '+r.latest+' · '+new Date(r.date).toLocaleString('fr-FR')+'.';
 }
 if(engineCheck)display(engineCheck);
 if(engineFailed && (!engineCheck || engineFailed>engineCheck.date))
   info.textContent='Échec du dernier contrôle. '+info.textContent;
 else if(engineCheck && Date.now()-engineCheck.date>2*86400000)
   info.textContent='Contrôle à renouveler. '+info.textContent;
 const check=btn('Vérifier la version du moteur','refresh-cw',async()=>{
   check.disabled=true;info.textContent='Vérification en cours…';
   try{display(await native('engineCheck'))}
   catch(e){info.textContent=e.message}
   finally{check.disabled=false}
 },'primary');
 const auto=checkbox(!!engineAutomatic,enabled=>local.set({engineAutomatic:enabled}));
 auto.ariaLabel='Comparaison quotidienne';
 const hello=await native('hello');
 if(hello.preview){
   box.append(heading('RustChrome · Aperçu Fjord'),
     note('Version '+hello.version+' · '+hello.engine+' · Windows x64'),
     note('Cette version d’essai utilise son propre profil. Les mises à jour automatiques et les associations Windows sont désactivées.'),
     link('Informations techniques','circle-help','version/'),link('Licences du moteur','library','credits/'));
   return;
 }
 const status=note('RustPilot vous demandera confirmation avant toute installation.');
 status.setAttribute('role','status');
 const update=btn('Mettre à jour RustChrome','refresh-cw',async()=>{
   update.disabled=true;status.textContent='Ouverture de RustPilot…';
   try{
     const result=await native('appUpdate');
     if(result?.opened!==true)throw Error();
     status.textContent='Assistant ouvert. Poursuivez la mise à jour dans RustPilot.';
   }catch{
     status.textContent='Assistant indisponible. Consultez les versions de RustChrome sur GitHub.';
   }finally{update.disabled=false}
 },'primary');
 box.append(heading('RustChrome '+hello.version+' · Windows x64'),
   note('Chromium '+hello.engine.replace(/^v/,'').split('-r')[0]+
     (hello.interface==='fjord'?' · Fjord':hello.interface==='compat'?' · Mode compatible (Hibbiki)':'')),
   note(hello.interface==='compat'
     ? 'RustChrome conserve le moteur précédent pour protéger les connexions existantes. La barre d’adresse et le menu système restent ceux de ce moteur. Ouvrez le menu Fjord avec la boussole de l’extension ou Alt + Maj + S.'
     : 'Le menu Fjord est aussi accessible avec Alt + Maj + S.'),
   update,status,
   btn('Versions de RustChrome sur GitHub','external-link',()=>chrome.tabs.create({url:'https://github.com/devnsanchez/RustChrome/releases'}),'wide'),
   ...(hello.channel?[note('Canal de mise à jour signé configuré.')]:[]),
   heading('Suivi du moteur'),
   note('La comparaison consulte sur GitHub la version de Chromium publiée par Hibbiki. Elle ne télécharge aucun programme et ne vérifie pas les correctifs de RustChrome.'),
   check,info,row('Comparaison quotidienne',auto,'Pendant l’utilisation de RustChrome'),
   heading('Ressources'),
   link('Informations techniques','circle-help','version/'),link('Licences du moteur','library','credits/'),
   btn('Applications par défaut de Windows','monitor',()=>native('defaultApps'),'wide'));
}
