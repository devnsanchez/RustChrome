import {accounts} from './accounts.js';
import {available} from './categories.js';
import {sheet,el,btn,native,flash,promptBox,heading,note,row,checkbox,link} from './ui.js';
import {names as labels,pairFor,selectSource} from './bindings.js';
const names={bookmarks:'Favoris',passwords:'Mots de passe',history:'Historique',extensions:'Extensions',settings:'Paramètres',tabs:'Onglets ouverts',autofill:'Remplissage automatique'};
const details={extensions:'Liste des extensions à réinstaller',settings:'Accueil de RustChrome',history:'Import des visites manquantes',tabs:'Liste dans Mes espaces',passwords:'Identifiants du coffre RustChrome, y compris les imports',autofill:'Coordonnées saisies dans le coffre RustChrome'};
const local=chrome.storage.local;
async function save(options){
  await local.set({syncOptions:options});
}
export async function profiles(focus){
 const root=sheet('Mon profil'),body=el('section');root.append(body);
 body.append(accounts(),link('Gérer ce profil','user-round','settings/manageProfile'),link('Changer ou ajouter un profil','circle-user-round','profile-picker/'),heading('Synchronisation'));
 const saved=await local.get(['syncOptions','syncError','remoteExtensions',...Object.keys(labels).map(p=>'lastSync_'+p)]);
 const opts={automatic:false,selected:[],primary:'',paired:false,...saved.syncOptions};
 const pending=note('Vérification des comptes…');body.append(pending);
 let states;
 try{const all=await native('accounts');states=Object.keys(labels).map(provider=>all[provider])}
 catch(e){pending.textContent=e.message||'Ouvrez RustChrome.exe pour activer la liaison avec Windows.';return}
 const byId=Object.fromEntries(Object.keys(labels).map((provider,i)=>[provider,states[i]]));
 const google=byId.google,googleButton=body.querySelector('#google-account');
 if(google?.connected&&google.emailVerified&&google.binding){
   googleButton.querySelector('span:nth-child(2)').textContent=google.email;
   googleButton.title=googleButton.ariaLabel='Compte Google · '+google.email;
 }
 if((opts.primary==='google'||(opts.paired&&opts.primary==='microsoft'))&&(!google?.binding||google.binding!==opts.bindings?.google)){
    Object.assign(opts,selectSource('',false,byId));
    await save(opts);await local.remove(['syncError','remoteExtensions','remoteTabs','lastSync_google']);
 }
 const ready=id=>byId[id]?.connected&&!byId[id].needsKey&&(id!=='google'||!!byId[id].emailVerified);
 let googleCard;
 const active=id=>opts.paired?pairFor(opts.primary).includes(id):opts.primary===id;
 const title=id=>labels[id]+(byId[id]?.email?' · '+byId[id].email:byId[id]?.folderName?' · '+byId[id].folderName:'');
 const select=async(id,pair=false)=>{
   Object.assign(opts,selectSource(id,pair,byId));
   await save(opts);await local.remove(['syncError','remoteExtensions','remoteTabs']);
 };
 pending.textContent='Choisissez un dossier local ou un dossier déjà synchronisé par Google Drive ou OneDrive sur ce PC. Sur un autre PC, ouvrez le même dossier puis importez votre clé.';
 const setup=el('details','oauth-settings');
 setup.append(el('summary','','Configurer un deuxième PC sans identifiant développeur'),
   note('1. Sur le premier PC, choisissez un dossier déjà synchronisé, puis activez les catégories voulues. Lancez une synchronisation et attendez la fin de la copie.'),
   note('2. Conservez votre clé de secours séparément. Ne la placez jamais dans le dossier partagé.'),
   note('3. Ici, sélectionnez le même dossier. Importez sa clé, choisissez les catégories et vérifiez le résultat du premier échange manuel avant d’activer le mode automatique.'));
 const slot=['folder','folder2'].find(key=>!byId[key]?.connected);
 if(slot)setup.append(btn('Choisir le dossier du premier PC','folder-open',async()=>{
   const next=await native('connect',{provider:slot});
   if(!next?.connected)return;
   byId[slot]=next;
   if(!opts.primary)await select(slot);
   await profiles();
   flash(next.needsKey?'Dossier relié. Importez votre clé de secours.':'Dossier relié. Vérifiez les données à synchroniser.');
 },'wide'));
 body.append(setup);
 for(const [i,provider] of Object.keys(labels).entries()){
   const info=states[i],box=el('div','box'),folder=provider.startsWith('folder');
   if(!folder&&!info.configured)continue;
   if(provider==='google')googleCard=box;
   const label=folder?'Choisir':'Connexion';
   const connect=btn(info.connected?'Déconnecter':label,null,async()=>{
     if(provider==='google'&&!info.connected)return (await import('./google.js')).googleProfile();
     if(info.connected){
       if(!await promptBox('Déconnecter '+title(provider)+' ?','Sauvegardez d’abord votre clé. Les données resteront sur le disque et la synchronisation sera désactivée.',[],'Déconnecter'))return;
       await native('disconnect',{provider,...(provider==='google'?{binding:info.binding}:{})});await select(active(provider)?'':opts.primary);
       await local.remove('lastSync_'+provider);
     }else{
       connect.disabled=true;connect.textContent='En cours…';
       try{
         const next=await native('connect',{provider});
         byId[provider]=next?.connected?next:await native('status',{provider});
         if(byId[provider].connected)await select(provider);
       }finally{connect.disabled=false;connect.textContent=label}
     }
     await profiles()
   },'secondary');
   box.append(row(title(provider),connect,info.connected?(info.needsKey?'Clé requise':active(provider)?'Actif':'Connecté'):folder?'Sur ce PC ou dans le cloud':'Non connecté'));
   if(info.connected){
     if(!active(provider))box.append(btn('Activer cet espace','check',async()=>{await select(provider);await profiles()},'wide'));
     const backup=btn('Afficher ma clé de secours','key-round',async()=>{
       if(!await promptBox('Afficher la clé ?','Toute personne disposant de cette clé et de la copie chiffrée pourra lire vos données. Conservez la clé en lieu sûr.',[],'Afficher'))return;
       const {key}=await native('recovery',{provider,binding:info.binding});
       await promptBox('Clé de secours',labels[provider]+' · Copiez la clé hors de cet ordinateur pour restaurer vos données.',[['Clé',key]],'Fermer');
     },'wide');
     const restore=btn('Importer une clé','lock',async()=>{
       const a=await promptBox('Importer une clé',info.hasKey?'La clé actuelle sera remplacée. Sauvegardez-la d’abord.':'Utilisez la clé de secours créée sur le premier PC.',[['Clé de secours','',90,true]],info.hasKey?'Remplacer la clé':'Importer');
       if(a){await select(provider);await native('restore',{provider,key:a[0],replace:info.hasKey,binding:info.binding});await profiles()}
     },'wide');
     if(!info.needsKey)box.append(backup);
     box.append(restore);
     const last=saved['lastSync_'+provider];
     if(last)box.append(note('Dernier échange le '+new Date(last.when).toLocaleString('fr-FR')));
   }
   body.append(box)
 }
 const advanced=el('details','oauth-settings');
 advanced.append(el('summary','','Synchronisation directe · Configuration avancée'),
   note('Réservé aux applications de bureau enregistrées auprès du fournisseur. Pour accéder à Gmail ou Outlook, utilisez les boutons en haut du profil. Ne saisissez jamais votre mot de passe ici.'));
 for(const [provider,label]of [['google','Google'],['microsoft','Microsoft']]){
   const info=byId[provider];
   if(info.connected){advanced.append(note('Déconnectez '+label+' pour changer d’application.'));continue}
   advanced.append(btn('Configurer '+label,'settings',async()=>{
      const fields=[['ID client de l’application de bureau','',300]];
      // Pour Google, le secret facultatif reste dans le sélecteur natif JSON.
      const input=await promptBox('Configurer '+label,'Les paramètres de votre application de bureau sont protégés par Windows dans ce profil. Cette opération remet à zéro vos choix de synchronisation.',fields,'Enregistrer');
      if(!input)return;
      await select('');
      await native('configureOAuth',{provider,clientId:input[0]});
      await profiles();flash('Configuration enregistrée. Autorisez la synchronisation dans la rubrique correspondante.');
   },'wide'));
   if(info.customClient)advanced.append(btn('Supprimer la configuration '+label,'trash-2',async()=>{
      if(await promptBox('Retirer les paramètres '+label+' ?','La clé de récupération restera disponible.',[],'Supprimer')){
         await select('');await native('clearOAuth',{provider});await profiles();
      }
   },'wide'));
 }
 body.append(advanced);
 if(opts.primary&&(opts.paired||pairFor(opts.primary).every(ready))){
   const both=pairFor(opts.primary).map(title).join(' et ');
   body.append(btn(opts.paired?'Dissocier mes profils':'Associer mes profils','link-2',async()=>{
     const ok=await promptBox(opts.paired?'Dissocier les profils ?':'Associer '+both+' ?',opts.paired?'Les échanges futurs s’arrêtent. Les copies déjà transmises sont conservées.':'Les catégories choisies pourront circuler entre les deux espaces en passant par ce profil. Les échanges nécessitent parfois un second passage. Vous devrez confirmer à nouveau les catégories.',[],opts.paired?'Dissocier':'Associer');
     if(ok){await select(opts.primary,!opts.paired);await profiles()}
   },'wide'))
 }
 body.append(btn('Coffre RustChrome','key-round',async()=>{const {vault}=await import('./vault.js');await vault()},'wide'),heading('Données à synchroniser'));
 const categories=el('div','box');
 for(const [key,name]of Object.entries(names)){
   const supported=available.includes(key)||key==='passwords'||key==='autofill';
   const control=checkbox(opts.selected.includes(key),async enabled=>{
     opts.selected=enabled?[...new Set([...opts.selected,key])]:opts.selected.filter(v=>v!==key);
     if(!opts.selected.length)opts.automatic=false;
     await save(opts);update()
   });
   control.disabled=!supported;control.ariaLabel=name;
   categories.append(row(name,control,supported?details[key]:'Stockage local uniquement'))
 }
 body.append(categories,note('Un retrait local de favori ou de visite est transmis sans effacer les copies déjà présentes sur les autres PC. Les fenêtres privées sont exclues. Une association ou un changement d’espace réinitialise ces choix.'));
 const auto=checkbox(opts.automatic,async on=>{
   if(on&&!await promptBox('Activer les échanges automatiques ?',summary(),[],'Activer')){auto.checked=false;return}
   opts.automatic=on;await save(opts)
 });
 auto.ariaLabel='Synchronisation automatique';
 const summary=()=> (opts.paired?pairFor(opts.primary).map(title).join(' et '):title(opts.primary))+' · '+opts.selected.map(k=>names[k]).join(', ')+'. Les réglages reçus peuvent modifier votre page d’accueil.';
 const sync=btn('Synchroniser maintenant','refresh-cw',async()=>{
   if(!await promptBox('Synchroniser les données ?',summary(),[],'Synchroniser'))return;
   sync.disabled=true;
   try{const reports=await native('synchronize');await profiles();flash(reports.flatMap(v=>v.warnings).join(' ')||'Synchronisation terminée.')}
   finally{update()}
 },'primary');
 function update(){
   auto.checked=opts.automatic;
   auto.disabled=sync.disabled=!opts.selected.length||!ready(opts.primary)||opts.paired&&!pairFor(opts.primary).every(ready)
 }
 update();body.append(row('Toutes les 30 minutes',auto),sync);
 if(focus==='categories')categories.previousElementSibling.scrollIntoView({block:'start'});
 if(focus==='google')googleCard?.scrollIntoView({block:'start'});
 if(saved.syncError)body.append(note(saved.syncError));
 if(saved.remoteExtensions?.length){
   body.append(heading('Extensions à réinstaller'));
   for(const ext of saved.remoteExtensions)if(/^[a-p]{32}$/.test(ext.id))body.append(btn(ext.name,'puzzle',()=>chrome.tabs.create({url:'https://chromewebstore.google.com/detail/'+ext.id}),'wide'));
 }
 body.append(heading('Données locales'),link('Mots de passe','lock','password-manager/passwords'),link('Saisie automatique','square-pen','settings/autofill'),link('Importer des données','library','settings/importData'));
}
