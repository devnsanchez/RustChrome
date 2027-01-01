import {$,btn,icon,native,el,openBrowser} from './ui.js';
import {web,readPage,home,capture} from './actions.js';
import {defaultEngine,destination,providers} from './search.js';
function failure(e){
 $('status').textContent=e?.message||'Cet outil est indisponible sur ce site.';
}
window.addEventListener('unhandledrejection',e=>failure(e.reason));
function action(group,label,name,run,compact=false){
 const b=btn(label,name,async()=>{
   $('status').textContent='';b.disabled=true;
   try{await run(b)}catch(e){failure(e)}finally{b.disabled=false}
 },compact?'':'wide',compact);
 $(group).append(b);return b;
}

// A late vault response must never populate a different consent screen.
function confirmation(recipient,consent){
 const options=el('div');
 $('options').replaceChildren(options);
 $('recipient').textContent=recipient;
 $('consent').textContent=consent;
 $('vault').hidden=false;
 $('actions').hidden=true;
 $('leave').onclick=()=>{
   $('vault').hidden=true;
   $('actions').hidden=false;
   $('options').replaceChildren();
   $('status').textContent='';
 };
 return options;
}

// The menu itself needs no native host or site access. Page actions keep the
// original tab and its activeTab grant until the toolbar popup is dismissed.
$('profile').onclick=()=>home('profiles');
for(const [title,ico,path] of [
 ['Favoris','star','bookmarks/'],['Liste de lecture','book-open',null],
 ['Historique','history','history/'],['Téléchargements','download','downloads/'],
 ['Extensions','puzzle','extensions/']
])action('quick',title,ico,()=>path?openBrowser(path):home('reading'),true);

action('shortcuts','Mes espaces','panels-top-left',()=>home('spaces'));
action('shortcuts','Personnaliser RustChrome','palette',()=>home('customize'));
// Let Chromium select the registered new-tab page, just like Ctrl+T.
action('browser','Nouvel onglet','plus',()=>chrome.tabs.create({})).dataset.key='Ctrl + T';
action('browser','Nouvelle fenêtre','monitor',()=>chrome.windows.create({})).dataset.key='Ctrl + N';
action('windows','Fenêtre privée','shield-check',()=>chrome.windows.create({incognito:true})).dataset.key='Ctrl + Maj + N';
action('windows','Fenêtre invité','user-round',()=>native('guest'));

let settingsButton;
for(const [section,back,title,ico] of [
 ['page-actions','page-back','Outils de la page','panel-right-open'],
 ['privacy','privacy-back','Profil et confidentialité','lock'],
 ['settings','settings-back','Réglages','settings']
]){
 const toggle=show=>{
   $('status').textContent='';
   $('start').hidden=show;
   $(section).hidden=!show;
 };
 const button=action('groups',title,ico,()=>toggle(true));
 if(section==='settings')settingsButton=button;
 button.setAttribute('aria-controls',section);
 button.append(icon('chevron-down'));
 $(back).onclick=()=>toggle(false);
}

// Keep internal browser destinations separate from RustChrome panels.
for(const [section,items] of [
 ['privacy-items',[
   ['Coffre RustChrome','key-round',()=>home('vault')],
   ['Bloqueur de publicités','shield-check',()=>home('adblock')],
   ['Mots de passe','lock','password-manager/passwords'],
   ['Confidentialité et sécurité','shield-check','settings/privacy'],
   ['Droits des sites','globe','settings/content'],
   ['Effacer les données de navigation','trash-2','settings/clearBrowserData']
 ]],
 ['settings-items',[
   ['Tous les paramètres','settings','settings/'],
   ['Démarrage et fermeture','monitor',()=>home('windows')],
   ['Au démarrage','rotate-ccw','settings/onStartup'],
   ['Mémoire et performances','leaf',()=>home('resources')],
   ['Importer des favoris et paramètres','library','settings/importData'],
   ['Raccourcis des extensions','puzzle','extensions/shortcuts'],
   ['Langues','languages','settings/languages'],
   ['Accessibilité','user-round','settings/accessibility']
 ]]
]){
 for(const [label,ico,run] of items)action(section,label,ico,
   typeof run==='string'?()=>openBrowser(run):run);
}
const aboutButton=action('settings-items','À propos et mises à jour','circle-help',()=>home('about'));

async function showProfile(preferredAccount){
 if(!['google','microsoft'].includes(preferredAccount))return;
 const login=$('signin'),google=preferredAccount==='google';
 const name=google?'Google':'Microsoft';
 login.textContent=name;
 login.title=login.ariaLabel='Se connecter à '+name;
 login.onclick=async()=>{
   if(google)return home('google');
   return (await import('./accounts.js')).signIn('microsoft');
 };
 login.hidden=false;
 if(!google)return;
 try{
   // The worker only puts a verified, connected account in session storage.
   // No display name is supplied. Render one initial, never the address.
   const {googleEmail}=await chrome.storage.session.get('googleEmail');
   if(typeof googleEmail!=='string'||!/^\S+@\S+$/.test(googleEmail))return;
   const initial=googleEmail.match(/^[\p{L}\p{N}]/u)?.[0];
   if(!initial)return;
   $('initial').textContent=initial.toLocaleUpperCase('fr');
   $('initial').hidden=false;
   $('compass').hidden=true;
   $('profile-detail').textContent='Compte Google';
   login.title=login.ariaLabel='Gérer mon compte Google';
 }catch{
   // Keep the compass and the local profile entry available without an account.
 }
}

async function navigation(tab){
 let engine=null;
 let profileReady;
 try{
   const withAccount=tab&&!tab.incognito&&!chrome.extension?.inIncognitoContext;
   const keys=['preferences','engineCheck'];
   if(withAccount)keys.push('preferredAccount');
   const {preferences={},preferredAccount,engineCheck}=await chrome.storage.local.get(keys);
   if(withAccount)profileReady=showProfile(preferredAccount);
   if(engineCheck?.newer){
     for(const button of [settingsButton,aboutButton]){
       button.dataset.update='';
       button.title=button.ariaLabel=button.title+' · Mise à jour disponible';
     }
   }
   if(['light','dark'].includes(preferences.theme))document.documentElement.dataset.tone=preferences.theme;
   const {engine:choice=defaultEngine}=preferences;
   if(typeof choice==='string'&&Object.hasOwn(providers,choice))engine=choice;
 }catch{
   // A storage failure must not silently route searches to another provider.
 }
 $('provider').textContent=engine?'Recherche avec '+engine:'Adresses web uniquement';
 $('navigate').onsubmit=async e=>{
   e.preventDefault();
   if($('go').disabled||!$('query').value.trim())return;
   $('status').textContent='';
   $('go').disabled=true;
   try{
     const url=destination($('query').value,engine);
     if(!url)throw Error(engine?'Utilisez une adresse web sans identifiants ou saisissez une recherche.':
       'Saisissez une adresse web ou choisissez un moteur dans Personnaliser RustChrome.');
     await chrome.tabs.create({url});
   }catch(error){failure(error)}
   finally{$('go').disabled=false}
 };
 $('go').disabled=false;
 return profileReady;
}

const [tab]=await chrome.tabs.query({currentWindow:true,active:true}).catch(()=>[]);
const profileReady=navigation(tab);
if(web(tab)){
 const u=new URL(tab.url);
 $('site').title=$('site').textContent=u.host;
 action('tools','Mode lecture','book-open',()=>readPage(tab));
 const add='Ajouter à la liste de lecture',remove='Retirer de la liste de lecture';
 let saved=false;
 const save=action('tools',add,'book-marked',async b=>{
   if(saved)await chrome.readingList.removeEntry({url:tab.url});
   else await chrome.readingList.addEntry({url:tab.url,title:tab.title||tab.url,hasBeenRead:false});
   saved=!saved;
   b.title=b.ariaLabel=b.querySelector('span').textContent=saved?remove:add;
 });
 save.disabled=true;
 async function readingState(){
   try{
     const [entry]=await chrome.readingList.query({url:tab.url});
     saved=!!entry;
     if(saved)save.title=save.ariaLabel=save.querySelector('span').textContent=remove;
     save.disabled=false;
   }catch{
     save.title=save.ariaLabel=save.querySelector('span').textContent='Liste indisponible';
   }
 }
 action('tools','Capturer la partie visible','camera',()=>capture(tab));
 if(u.protocol==='https:'&&u.hostname.includes('.')&&!u.port&&!/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)&&!/(^|\.)(local|localhost|home|internal|lan|intranet)$/i.test(u.hostname)){
   action('tools','Traduire la page','languages',()=>{
     const options=confirmation('Google Traduction','Les paramètres et le fragment du lien ont été retirés. Vérifiez que cette adresse ne contient aucune donnée privée.');
     const destination=el('select');destination.ariaLabel='Traduire en';
     for(const [lang,label]of Object.entries({fr:'Français',en:'Anglais',es:'Espagnol',de:'Allemand',pt:'Portugais',it:'Italien',nl:'Néerlandais',pl:'Polonais',ar:'Arabe',ja:'Japonais',ko:'Coréen',zh:'Chinois',ru:'Russe'}))destination.add(new Option(label,lang));
     const url=u.origin+u.pathname;
     options.append(el('strong','','Envoyer cette adresse publique à Google ?'),el('p','',url),destination,
       btn('Traduire','external-link',()=>chrome.tabs.create({url:'https://translate.google.com/translate?'+new URLSearchParams({sl:'auto',tl:destination.value,u:url})}),'primary'));
   });
 }
 action('tools','Créer un code QR','qr-code',async()=>{
   if(tab.url.length>2200)throw Error('Adresse trop longue pour un code QR.');
   const {default:QR}=await import('./vendor/qrcode.mjs');
   const qr=QR(0,'M');qr.addData(tab.url);qr.make();
   const n=qr.getModuleCount(),canvas=$('qr'),scale=8;
   canvas.width=canvas.height=(n+8)*scale;
   const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#102533';
   for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x))ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
   $('address').textContent=tab.url;$('download').href=canvas.toDataURL();$('share').hidden=false;$('actions').hidden=true;
 });
 $('back').onclick=()=>{$('share').hidden=true;$('actions').hidden=false};
 action('tools','Copier le lien','copy',async()=>{await navigator.clipboard.writeText(tab.url);$('status').textContent='Lien copié.'});
 if(tab.url.startsWith('https://'))action('tools','Remplir depuis le coffre','key-round',async()=>{
   const origin=u.origin,context={tabId:tab.id,origin};
   const options=confirmation(origin,'Le site pourra lire les champs remplis. RustChrome ne valide pas le formulaire.');
   const list=el('div');
   options.append(list);
   for(const [kind,title] of [['passwords','Identifiants de ce site'],['autofill','Coordonnées']]){
     list.append(el('strong','',title));
     const items=await native('suggest',{...context,kind});
     if(!list.isConnected)return;
     if(!items.length)list.append(el('p','','Aucune fiche compatible.'));
     for(const item of items)list.append(btn(item.title,kind==='passwords'?'lock':'user-round',()=>{
       options.replaceChildren(el('p','','Transmettre la fiche « '+item.title+' » à '+origin+' ?'),
         btn('Remplir ces champs','check',async b=>{
           b.currentTarget.disabled=true;
           const filled=await native('fill',{...context,kind,id:item.id});
           if(!options.isConnected)return;
           $('status').textContent=filled+' champ(s) rempli(s). Vérifiez la page avant de valider.';
         },'primary'));
     },'wide'));
   }
 });
 action('tools','Imprimer la page','printer',()=>chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>window.print()}));
 const steps=[.25,.33,.5,.67,.75,.8,.9,1,1.1,1.25,1.5,1.75,2,2.5,3,4,5];
 async function change(dir){
   const zoom=await chrome.tabs.getZoom(tab.id);
   const v=dir<0?steps.findLast(n=>n<zoom-.01):dir>0?steps.find(n=>n>zoom+.01):0;
   if(v!==undefined)await chrome.tabs.setZoom(tab.id,v);
   await showZoom();
 }
 action('zoom','Réduire','minus',()=>change(-1),true);
 const reset=action('zoom','Zoom par défaut',null,()=>change(0),true);
 reset.id='zoom-value';
 async function showZoom(){
   reset.textContent=Math.round(100*await chrome.tabs.getZoom(tab.id))+' %';
   reset.ariaLabel='Zoom actuel '+reset.textContent+' · Rétablir le zoom par défaut';
 }
 action('zoom','Agrandir','plus',()=>change(1),true);
 let muted=tab.mutedInfo?.muted;
 const sound=()=>muted?'Réactiver le son':'Couper le son';
 action('zoom',sound(),muted?'volume-x':'volume-2',async b=>{
   muted=(await chrome.tabs.update(tab.id,{muted:!muted})).mutedInfo.muted;
   b.title=b.ariaLabel=sound();b.replaceChildren(icon(muted?'volume-x':'volume-2'));
 },true);
 await Promise.all([readingState(),showZoom().then(()=>{$('zoom').hidden=false}).catch(failure)]);
}else{
 $('tools').append(el('p','no-tools','Ouvrez un site pour accéder aux outils de la page.'));
}
await profileReady;
