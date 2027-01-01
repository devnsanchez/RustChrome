import './tools-glyphs.js';
import {el,btn,content,sheet,row,choice,checkbox,flash,promptBox,heading,note,safeUrl,link,native} from './ui.js';

// This module is shared by all entry points into a sheet. Wait for its local
// styles before opening a dialog, including on direct links to a subpage.
const style=el('link');
style.rel='stylesheet';
style.href=new URL('./home-panels.css',import.meta.url).href;
await new Promise((resolve,reject)=>{
 style.onload=resolve;
 style.onerror=()=>reject(Error('Impossible de charger le style des panneaux.'));
 document.head.append(style);
});

export const profiles=async()=> (await import('./profiles.js')).profiles();
export const spaces=async()=> (await import('./spaces.js')).spaces();
export const library=async()=> (await import('./library.js')).library();
export const about=async()=> (await import('./about.js')).about();
export const resources=async()=> (await import('./performance.js')).resources();
export const vault=async()=> (await import('./vault.js')).vault();
export const windowsOptions=async()=> (await import('./windows-options.js')).windowsOptions();
export const adBlock=async()=> (await import('./ads/panel.js')).adBlockPanel();

export const google=async()=> (await import('./google.js')).googleProfile(false);
export const migrate=async()=> (await import('./migrate.js')).migrate();
export const signIn=async name=> (await import('./accounts.js')).signIn(name);

export async function edit({prefs,set},i){
 const list=prefs.shortcuts.slice(),item=list[i];
 const a=await promptBox(item?'Modifier le raccourci':'Ajouter un raccourci','',[['Nom',item?.title,36],['Adresse du site',item?.url,2048]],'Enregistrer',!!item);
 if(!a)return;
 if(a==='remove')list.splice(i,1);
 else{
   const [title,path]=a,url=safeUrl(/^[a-z]+:\/\//i.test(path)?path:'https://'+path);
   if(!title||!url){flash('Saisissez un nom et une adresse web valide.');return}
   list[item?i:list.length]={title,url}
 }
 await set({shortcuts:list});
}
export function customize(settings){
 const {prefs,set,providers,defaults}=settings;
 sheet('Personnaliser');
 const walls=el('div','wallpapers');
 for(const [key,name]of Object.entries({fjord:'Fjord',aube:'Aurore',nuit:'Nuit',minimal:'Uni'})){
   const b=btn(name,null,()=>{set({wallpaper:key});customize(settings)});b.dataset.value=key;b.setAttribute('aria-pressed',String(prefs.wallpaper===key));walls.append(b)
 }
 const option=(label,key,list)=>{const a=choice(list,prefs[key],value=>set({[key]:value}));a.ariaLabel=label;return row(label,a)};
 const toggle=(label,key)=>{const a=checkbox(prefs[key],value=>set({[key]:value}));a.ariaLabel=label;return row(label,a)};
 content.append(heading('Arrière-plan'),walls,heading('Accueil'),
 option('Thème','theme',{auto:'Système',light:'Clair',dark:'Sombre'}),
 option('Recherche','engine',Object.fromEntries(Object.keys(providers).map(k=>[k,k]))),
 toggle('Afficher l’horloge','showClock'),toggle('Afficher les raccourcis','showShortcuts'),
 btn('Rétablir l’accueil par défaut','rotate-ccw',async()=>{if(await promptBox('Rétablir les réglages ?','Les raccourcis personnalisés seront remplacés. Aucune autre donnée ne sera modifiée.',[],'Rétablir')){await set(defaults);customize(settings)}},'wide'),
 link('Apparence du navigateur','palette','settings/appearance'),
 link('Moteur de la barre d’adresse','search','settings/search'))
}
export function menu(settings){
 sheet('RustChrome');
 const start=el('div','menu-start'),windows=el('div','menu-windows');
 start.append(btn('Mes espaces','panels-top-left',spaces),btn('Liste de lecture','book-open',library),
   btn('Personnaliser','palette',()=>customize(settings)));
 windows.append(btn('Nouvelle fenêtre','plus',()=>chrome.windows.create({}),'wide'),
   btn('Fenêtre privée','shield-check',()=>chrome.windows.create({incognito:true}),'wide'),
   btn('Fenêtre invité','user-round',()=>native('guest'),'wide'));
 content.append(start,
 note('Tapez « fjord » puis Espace dans la barre d’adresse pour retrouver ces commandes. Alt + Maj + S ouvre le menu sur un site.'),
 windows,
 heading('Bibliothèque'),
 link('Favoris','star','bookmarks/'),link('Historique','history','history/'),link('Téléchargements','download','downloads/'),
 link('Extensions','puzzle','extensions/'),link('Importer des favoris et paramètres','library','settings/importData'),
 heading('Profil et confidentialité'),
 btn('Mon profil et synchronisation','cloud',profiles,'wide'),
 btn('Coffre RustChrome','key-round',vault,'wide'),
 btn('Bloqueur de publicités','shield-check',adBlock,'wide'),
 link('Mots de passe','key-round','password-manager/passwords'),
 link('Confidentialité et sécurité','lock','settings/privacy'),link('Effacer les données de navigation','trash-2','settings/clearBrowserData'),
 heading('Réglages'),
 btn('Démarrage et fermeture','monitor',windowsOptions,'wide'),link('Tous les paramètres','settings','settings/'),
 heading('Outils de la page'),note('Sur un site, appuyez sur Alt + Maj + S pour lire un article, le conserver hors ligne, capturer une image ou partager un lien.'),
 link('Raccourcis des extensions','settings','extensions/shortcuts'),link('Au démarrage','rotate-ccw','settings/onStartup'),btn('Mémoire et performances','leaf',resources,'wide'),
 link('Droits des sites','shield-check','settings/content'),link('Langues','globe','settings/languages'),link('Accessibilité','user-round','settings/accessibility'),
 btn('À propos et mises à jour','circle-help',about,'wide'))
}
