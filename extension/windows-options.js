import {sheet,el,note,row,checkbox,native,link} from './ui.js';

export async function windowsOptions(){
 const page=sheet('Démarrage et fermeture');
 const box=el('section'),status=note('Lecture des réglages Windows…');
 status.setAttribute('role','status');
 box.append(status);page.append(box);
 // These two choices belong to this profile, even without the Windows host.
 if(chrome.storage?.local){
   const prefs=await chrome.storage.local.get(['fjordAnimation','fjordSound']);
   function toggle(label,key){
     const input=checkbox(prefs[key]!==false,async enabled=>{
       input.disabled=true;
       try{
         await chrome.storage.local.set({[key]:enabled});
         prefs[key]=enabled;
       }catch{input.checked=prefs[key]!==false;status.textContent='Réglage non enregistré.'}
       finally{input.disabled=false;sound.disabled=!intro.checked}
     });
     input.ariaLabel=label;
     return input;
   }
   const intro=toggle('Animation 3D au lancement','fjordAnimation');
   const sound=toggle('Son de la boussole','fjordSound');
   sound.disabled=!intro.checked;
   page.append(row(intro.ariaLabel,intro,'Une fois par démarrage. Respecte la réduction des animations de Windows.'),
     row(sound.ariaLabel,sound,'Accompagne l’animation de ce profil.'));
 }
 let state;
 try{state=await native('windowsOptions')}
 catch(e){status.textContent=e.message;return}
 if(!box.isConnected)return;
 function option(label,key,description){
   const input=checkbox(state[key]===true,async enabled=>{
     input.disabled=true;status.textContent='Enregistrement…';
     try{
       const saved=await native('setWindowsOption',{key,enabled});
       if(saved!==enabled)throw Error('Windows n’a pas confirmé le réglage.');
       state[key]=saved;
       status.textContent=label+(saved?' · activé':' · désactivé');
     }catch(e){input.checked=state[key]===true;status.textContent=e.message}
     finally{input.disabled=false}
   });
   input.ariaLabel=label;
   input.disabled=typeof state[key]!=='boolean';
   return row(label,input,description);
 }
 status.textContent='';
 box.replaceChildren(
   note('Ces choix s’appliquent à tous les profils RustChrome de votre compte Windows.'),
   option('Démarrer avec Windows','startup',state.startupError||'Ouvrir RustChrome à la connexion.'),
   option('Fermer dans la zone de notification','tray','Quand vous fermez la dernière fenêtre, seul le lanceur RustChrome reste actif. Les pages, les appels et les notifications des sites s’arrêtent.'),
   note('Cliquez sur l’icône pour rouvrir les onglets ordinaires récupérables. Les fenêtres privées et invitées ne sont jamais restaurées. Un clic droit permet de quitter RustChrome.'),
   status,link('Pages à ouvrir au démarrage','rotate-ccw','settings/onStartup'));
}
