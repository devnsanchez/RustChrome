import {btn,el,flash,heading,icon,link,native,note,panel,promptBox,sheet} from './ui.js';
import {selectSource} from './bindings.js';

const local=chrome.storage.local;
const provider='google';
const call=(op,values={})=>native(op,{provider,...values});
const settings=where=>import('./profiles.js').then(m=>m.profiles(where));
const verified=s=>!!(s?.connected&&s.emailVerified&&s.email&&s.binding);
const go=url=>chrome.tabs.create({url,active:true});

function transfers(body){
 const box=el('div','box google-transfer');
 box.append(heading('Retrouver mes données Chrome'),
  note('Le compte Google synchronise les données de RustChrome sur Drive. Pour récupérer ce qui est déjà dans Chrome, importez vos données une première fois.'),
  btn('Importer mes favoris et onglets','star',()=>import('./migrate.js').then(m=>m.migrate()),'wide'),
  btn('Importer mes mots de passe','key-round',()=>import('./password-import.js').then(m=>m.passwordImport()),'wide'));
 body.append(box);
}
async function activate(state){
 if(!verified(state))throw Error('Google n’a pas confirmé votre adresse.');
 const {syncOptions:old}=await local.get('syncOptions');
 if(old?.primary==='google'&&old.bindings?.google===state.binding)return true;
 if(old?.primary&&old.primary!=='google'&&!await promptBox('Utiliser Google pour ce profil ?',
  'Le compte '+state.email+' remplacera la destination de synchronisation actuelle. Vous choisirez les données à partager.',[],'Utiliser Google'))return false;
 await local.set({syncOptions:selectSource('google',false,{google:state})});
 await local.remove(['syncError','remoteExtensions','remoteTabs','lastSync_google']);
 return true;
}
export async function googleProfile(start=true){
 const body=el('section','google-profile'),pending=note('Vérification du profil…');
 sheet('Compte Google').append(body);body.append(pending);
 const here=()=>body.isConnected&&panel.open;
 if(chrome.extension.inIncognitoContext){pending.textContent='Ouvrez une fenêtre de navigation normale.';return}
 function fail(e){
   if(!here())return;
   body.replaceChildren(note(e.message||'La connexion a été interrompue.'),
      btn('Réessayer','refresh-cw',()=>googleProfile(false),'secondary'));
   transfers(body);
 }
 async function login(){
   const cancel=btn('Annuler',null,()=>native('cancelLogin'),'secondary');
   body.replaceChildren(heading('Autorisation Google'),note('Choisissez votre compte dans l’onglet Google. RustChrome attend votre autorisation.'),cancel);
   const abort=()=>native('cancelLogin').catch(()=>{});
   panel.addEventListener('close',abort,{once:true});
   try{
     const state=await call('connect');
     if(!verified(state))throw Error('Compte Google non vérifié.');
     // Connecting an account must not re-enable a hidden shortcut or replace
     // another provider selected in the profile.
     if((await local.get('preferredAccount')).preferredAccount===undefined)
       await local.set({preferredAccount:'google'});
     if(!here())return;
     await activate(state);
     if(here())await display(state);
   }catch(e){fail(e)}
   finally{panel.removeEventListener('close',abort)}
 }
 async function display(info){
  const card=el('div','google-id'),logo=el('span','g-mark'),label=el('div');
  logo.append(icon('google'));card.append(logo,label);
  body.replaceChildren(card);
  if(!info.configured){
   label.append(el('strong','','Activer Google dans RustChrome'),note('Configuration initiale requise'));
   body.append(note('Cette version ne possède pas encore d’identifiant d’application Google. Sélectionnez le fichier JSON du client de bureau RustChrome. Il restera sur ce PC.'));
   const pick=btn('Importer le fichier JSON Google','folder-open',async()=>{
    pick.disabled=true;
    try{
     const next=await call('importGoogleClient');
     if(next?.configured&&here())await display(next);
    }catch(e){flash(e.message)}
    finally{pick.disabled=false}
   },'primary');
   const help=el('details','google-setup');
   help.append(el('summary','','Créer le fichier dans Google Cloud'),
    note('Dans un projet dédié à RustChrome, activez Google Drive API.'),
    btn('Activer Google Drive API','external-link',()=>go('https://console.cloud.google.com/apis/library/drive.googleapis.com'),'wide'),
    note('Configurez Google Auth Platform. En mode test, ajoutez votre adresse aux utilisateurs tests. Déclarez openid, email et drive.appdata.'),
    btn('Configurer les accès','external-link',()=>go('https://console.cloud.google.com/auth/overview'),'wide'),
    note('Créez un client OAuth de type « Application de bureau », nommé RustChrome. Téléchargez son fichier JSON puis importez-le ici. Ne partagez pas ce fichier.'),
    btn('Créer un client OAuth','external-link',()=>go('https://console.cloud.google.com/auth/clients/create'),'wide'));
   body.append(pick,help);
  }else if(!verified(info)){
   label.append(el('strong','','Connecter mon profil'),note('Google Drive · Espace RustChrome'));
   body.append(note('Choisissez votre compte sur la page officielle. RustChrome vérifiera votre adresse et demandera uniquement l’accès à son espace sur Drive.'),
    btn('Se connecter avec Google','google',login,'primary'));
  }else{
   const {syncOptions:opts,lastSync_google:last}=await local.get(['syncOptions','lastSync_google']);
   const active=(opts?.primary==='google'||(opts?.paired&&opts.primary==='microsoft'))&&opts.bindings?.google===info.binding;
   label.append(el('strong','verified-email',info.email),note('Compte Google vérifié'));
   body.append(heading('Synchronisation RustChrome'));
   const state=info.needsKey?'Votre espace existe déjà. Importez la clé de secours du premier PC pour le déchiffrer.':
      !active?'Ce compte n’est pas la destination de synchronisation active.':
      !opts.selected?.length?'Choisissez les catégories à synchroniser. Aucun envoi automatique n’est activé.':
      opts.automatic?'Échange automatique toutes les 30 minutes.':'Synchronisation à la demande.';
   body.append(note(state));
   if(active&&last)body.append(note('Dernier échange le '+new Date(last.when).toLocaleString('fr-FR')));
   body.append(btn(info.needsKey?'Importer ma clé de secours':'Choisir les données à synchroniser','cloud',async()=>{
     if(await activate(info))await settings(info.needsKey?'google':'categories')
   },'primary'));
   if(!info.needsKey)body.append(btn('Gérer ma clé de secours','key-round',()=>settings('google'),'wide'));
  }
  transfers(body);
  body.append(heading('Dans ce profil'),
   link('Mes favoris','star','bookmarks/'),
   btn('Coffre RustChrome','key-round',()=>import('./vault.js').then(m=>m.vault()),'wide'),
   btn('Mes espaces et onglets synchronisés','folder-open',()=>import('./spaces.js').then(m=>m.spaces()),'wide'),
   btn('Tous les comptes et réglages','settings',()=>settings(),'wide'),
   btn('Politique de confidentialité de RustChrome','external-link',()=>go('https://sillage.swirlingcycle.chatgpt.site/confidentialite/'),'wide'));
  if(verified(info))body.append(btn('Déconnecter Google','user-round',async()=>{
    if(!await promptBox('Déconnecter '+info.email+' ?','Notez d’abord votre clé de secours. Les données locales, la sauvegarde Drive et la session des sites Google seront conservées.',[],'Déconnecter'))return;
    if((await call('status')).binding!==info.binding)throw Error('Le compte a changé. Rouvrez ce panneau.');
    await call('disconnect',{binding:info.binding});
    const {syncOptions:opts}=await local.get('syncOptions');
    if(opts?.primary==='google'||(opts?.paired&&opts.primary==='microsoft')){
      await local.set({syncOptions:selectSource('',false,{})});
      await local.remove(['syncError','remoteExtensions','remoteTabs']);
    }
    await local.remove('lastSync_google');
    if(here())await googleProfile(false);
  },'wide'));
 }
 try{
  const state=await call('status');
  if(!here())return;
  if(start&&state.configured&&!state.connected)await login();
  else await display(state);
 }catch(e){fail(e)}
}
