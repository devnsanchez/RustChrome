import {btn,choice,el,flash,heading,icon,note,row} from './ui.js';

// Only a click opens a website. RustChrome neither reads cookies nor infers sign-in state.
const providers={
 google:{
   name:'Google',login:'https://accounts.google.com/',account:'https://myaccount.google.com/',
   services:{Gmail:'https://mail.google.com/',Drive:'https://drive.google.com/',Agenda:'https://calendar.google.com/'}
 },
 microsoft:{
   name:'Microsoft',login:'https://login.live.com/',account:'https://account.microsoft.com/',
   services:{Outlook:'https://outlook.live.com/',OneDrive:'https://onedrive.live.com/','Microsoft 365':'https://www.microsoft365.com/'}
 }
};

async function openWebsite(url){
 const current=await chrome.tabs.getCurrent();
 if(current?.incognito||chrome.extension.inIncognitoContext){
   flash('Ouvrez une fenêtre de navigation normale pour accéder à ce compte.');
   return;
 }
 return chrome.tabs.create({url,active:true,windowId:current?.windowId});
}

export async function signIn(provider='google'){
 if(!Object.hasOwn(providers,provider))throw Error('Ce fournisseur de compte est inconnu.');
 if(provider==='google')return (await import('./google.js')).googleProfile();
 return openWebsite(providers[provider].login);
}

export async function preferredAccount(){
 const {preferredAccount:id}=await chrome.storage.local.get('preferredAccount');
 return id==='microsoft'?'microsoft':'google';
}

function logo(id){
 const mark=el('span','account-logo account-logo-'+id);
 mark.setAttribute('aria-hidden','true');
 if(id==='google')mark.append(icon('google'));
 else for(let i=0;i<4;i++)mark.append(el('i'));
 return mark;
}

export function accounts(){
 if(!document.getElementById('accounts-style')){
   const style=el('link');style.id='accounts-style';style.rel='stylesheet';
   style.href=new URL('./accounts.css',import.meta.url).href;document.head.append(style);
 }
 const section=el('section','web-accounts');
 section.setAttribute('aria-label','Comptes web');
 section.append(heading('Mes comptes'));
 const actions=new Map();
 for(const [id,{name,login,services,account}] of Object.entries(providers)){
   const card=el('div','box account-card'),links=el('div','account-links');
   card.setAttribute('role','group');card.setAttribute('aria-label',name);
   const action=btn('Se connecter à '+name,null,()=>signIn(id),'account-login '+(id==='google'?'primary':'secondary'));
   action.title=id==='google'?'Connecter mon profil RustChrome':'Ouvrir '+new URL(login).hostname+' dans un nouvel onglet';
   if(id==='google')action.id='google-account';
   action.prepend(logo(id));action.append(icon(id==='google'?'cloud':'arrow-up-right'));actions.set(id,action);
   for(const [service,url] of Object.entries(services)){
     const shortcut=btn(service,null,()=>openWebsite(url));
     shortcut.title=new URL(url).hostname;links.append(shortcut);
   }
   const manage=btn('Gérer mon compte '+name,'external-link',()=>openWebsite(account),'account-manage');
   manage.querySelector('span').textContent='Gérer';manage.title='Gérer mon compte '+name+' ou me déconnecter';
   links.append(manage);card.append(action,links);section.append(card);
 }
 const label='Raccourci de l’accueil';
 const select=choice({google:'Google',microsoft:'Microsoft'},'google',async id=>{
   select.disabled=true;
   try{await chrome.storage.local.set({preferredAccount:id});show(id)}
   catch{show(previous);flash('Impossible d’enregistrer votre préférence.')}
   finally{select.disabled=false}
 });
 let previous='google';
 function show(id){
   previous=select.value=id;
   for(const [provider,button] of actions){
     button.classList.toggle('primary',provider===id);
     button.classList.toggle('secondary',provider!==id);
   }
 }
 select.setAttribute('aria-label',label);select.disabled=true;
 preferredAccount().then(show).catch(()=>flash('Impossible de lire la préférence de ce profil.')).finally(()=>{select.disabled=false});
 section.append(btn('Importer depuis Chrome','library',()=>import('./migrate.js').then(m=>m.migrate()),'wide'),row(label,select));
 return section;
}
