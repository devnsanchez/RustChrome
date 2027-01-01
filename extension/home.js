// A new tab can be created in the background and navigated away before it
// ever becomes visible. Explicit subpage links must still open immediately.
if(document.hidden&&!location.hash){
 await new Promise(resolve=>{
   function activate(){
     if(document.hidden)return;
     document.removeEventListener('visibilitychange',activate);
     resolve();
   }
   document.addEventListener('visibilitychange',activate);
 });
}
// Wake the bundled worker even when the browser restores an existing profile
// without sending onStartup. Never block the home page on the native host.
if(chrome.runtime?.sendMessage && !chrome.extension?.inIncognitoContext){
 void chrome.runtime.sendMessage({op:'pilotWake'}).catch(()=>{});
}
if(!location.hash && !chrome.extension?.inIncognitoContext && chrome.tabs?.getCurrent){
 void import('./fjord-start.js').then(async ({claimWelcome})=>{
   if(!await claimWelcome(chrome))return;
   const prefs=await chrome.storage.local.get(['fjordAnimation','fjordSound']);
   if(prefs.fjordAnimation===false || document.hidden || location.hash)return;
   const {playIntro}=await import('./fjord-intro.js');
   const signal=playIntro();
   if(signal && prefs.fjordSound!==false){
     const {iceSound}=await import('./fjord-sound.js');
     iceSound(signal);
   }
 }).catch(()=>{}); // The welcome must never delay or disable the home page.
}
const [{$,el,icon,btn,panel,flash,safeUrl},{defaultEngine,providers,destination}]=
 await Promise.all([import('./ui.js'),import('./search.js')]);
const panels=()=>import('./home-panels.js');

const defaults={wallpaper:'fjord',theme:'auto',engine:defaultEngine,showClock:true,showShortcuts:true,
  shortcuts:[['YouTube','www.youtube.com'],['Gmail','mail.google.com'],['Discord','discord.com'],['GitHub','github.com'],['Wikipédia','fr.wikipedia.org'],['Twitch','www.twitch.tv']].map(([title,host])=>({title,url:'https://'+host+'/'}))};
const brandMap={"youtube.com":['youtube','#ff0033'],"mail.google.com":['gmail','#e5483e'],"wikipedia.org":['wikipedia','#20262c'],"github.com":['github','#151920'],"discord.com":['discord','#5662ea'],"twitch.tv":['twitch','#8c44f5'],"spotify.com":['spotify','#15ae53'],"netflix.com":['netflix','#de1726'],"reddit.com":['reddit','#ff5411']};
let prefs={...defaults};
const settings={get prefs(){return prefs},set,defaults,providers};
const edit=async i=>(await panels()).edit(settings,i);
const customize=async()=>(await panels()).customize(settings);
const menu=async()=>(await panels()).menu(settings);
const spaces=async()=>(await panels()).spaces();
const profiles=async()=>(await panels()).profiles();
const library=async()=>(await panels()).library();
const resources=async()=>(await panels()).resources();
const engines=$('engines'),matches=$('matches'),query=$('query');
const dark=matchMedia('(prefers-color-scheme:dark)');
function clock(){
 const now=new Date();
 $('hour').textContent=now.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});
 let d=now.toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long'});
 $('day').textContent=d[0].toUpperCase()+d.slice(1);
}
let clockTimer;
function tick(){
 clearTimeout(clockTimer);
 if(document.hidden||!prefs.showClock)return;
 clock();clockTimer=setTimeout(tick,60050-Date.now()%60000);
}
function refreshVisibility(){
 // Never start a photo decode for a hidden new tab. Keep it when switching away.
 if(prefs.wallpaper==='minimal')delete document.body.dataset.photo;
 else if(!document.hidden&&document.body.dataset.photo===undefined)document.body.dataset.photo='';
 tick();
}
function badge(name){
 if(name==='Bing'){const b=el('strong','','B');b.style.color='#258db5';return b}
 const s=icon(name.toLowerCase());
 if(name==='Google'){
   s.replaceChildren();
   const colors=['#4285f4','#34a853','#fbbc05','#ea4335'];
   const parts=['M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.46a5.55 5.55 0 0 1-2.4 3.58V21h3.89c2.27-2.1 3.54-5.19 3.54-8.73Z','M12 24c3.24 0 5.95-1.07 7.95-2.91l-3.89-3c-1.07.72-2.44 1.15-4.06 1.15a7.21 7.21 0 0 1-6.75-4.96H1.24v3.09A12 12 0 0 0 12 24Z','M5.25 14.28a7.5 7.5 0 0 1 0-4.56V6.63H1.24a12 12 0 0 0 0 10.74Z','M12 4.76c1.78 0 3.38.61 4.63 1.81l3.46-3.46A11.69 11.69 0 0 0 12 0 12 12 0 0 0 1.24 6.63l4.01 3.09A7.21 7.21 0 0 1 12 4.76Z'];
   for(const [i,d]of parts.entries()){const p=document.createElementNS(s.namespaceURI,'path');p.setAttribute('d',d);p.setAttribute('fill',colors[i]);s.append(p)}
 }else s.style.color=({DuckDuckGo:'#e15935',Ecosia:'#34916e',Brave:'#fe551e',Qwant:'#4876d2'})[name];
 return s;
}
async function set(updates){
 // The storage event updates this tab as well as other open home pages.
 prefs={...prefs,...updates};await chrome.storage.local.set({preferences:prefs})
}
function tone(){
 document.documentElement.dataset.tone=prefs.theme==='auto'?(dark.matches?'dark':'light'):prefs.theme;
}
let painted;
function draw(){
 const before=painted;
 painted=prefs;
 document.body.dataset.wall=prefs.wallpaper;
 tone();
 $('clock').hidden=!prefs.showClock;
 if(before?.showClock!==prefs.showClock||before?.wallpaper!==prefs.wallpaper)refreshVisibility();
 if(before?.engine!==prefs.engine){
   // The provider stays identifiable in the tooltip and in the chooser.
   const searchIcon=icon('search');
   $('current-engine').replaceChildren(searchIcon,icon('chevron-down'));
   $('current-engine').title=prefs.engine+' · Changer de moteur de recherche';
   $('current-engine').setAttribute('aria-label',$('current-engine').title);
 }
 // Storage notifications carry fresh objects even for an unrelated theme edit.
 if(before&&before.showShortcuts===prefs.showShortcuts&&
    before.shortcuts.length===prefs.shortcuts.length&&prefs.shortcuts.every(({url,title},i)=>
      before.shortcuts[i].url===url&&before.shortcuts[i].title===title))return;
 const tray=$('shortcuts');tray.hidden=!prefs.showShortcuts;tray.replaceChildren();
 if(tray.hidden)return;
 prefs.shortcuts.forEach(({title,url},index)=>{
    const href=safeUrl(url);if(!href)return;
    const host=new URL(href).hostname;
    const card=el('div','short'),anchor=el('a'),tile=el('span','tile');
    anchor.href=href;anchor.title=title;
    const match=Object.keys(brandMap).find(v=>host===v||host.endsWith('.'+v));
    if(match){const [logo,color]=brandMap[match];tile.style.color=color;tile.append(icon(logo))}
    else tile.textContent=title[0]?.toUpperCase()||'↗';
    anchor.append(tile,el('span','caption',title));
    card.append(anchor,btn('Modifier '+title,'ellipsis',()=>edit(index),'edit',true));
    card.oncontextmenu=e=>{e.preventDefault();edit(index)};
    tray.append(card)
 });
 if(prefs.shortcuts.length<12){
   const wrap=el('div','short'),add=btn('Ajouter un raccourci',null,()=>edit(-1),'add',true),tile=el('span','tile');
   tile.append(icon('plus'));add.append(tile,el('span','caption','Ajouter'));wrap.append(add);tray.append(wrap)
 }
}
let generation=0;
function hide(){
 clearTimeout(delay);generation++;selected=-1;
 matches.hidden=engines.hidden=true;
 $('current-engine').setAttribute('aria-expanded','false');
 query.setAttribute('aria-expanded','false');
 query.removeAttribute('aria-activedescendant');
}
$('current-engine').onclick=()=>{
 const hidden=engines.hidden;hide();
 if(hidden){engines.replaceChildren();for(const name of Object.keys(providers)){
   const b=btn(name,null,()=>{set({engine:name});hide();query.focus()});
   b.setAttribute('aria-pressed',String(name===prefs.engine));
   b.prepend(badge(name));if(name===prefs.engine)b.append(icon('check'));engines.append(b)
 }engines.hidden=false;$('current-engine').setAttribute('aria-expanded','true')}
};
let selected=-1,delay;
$('search').onsubmit=e=>{e.preventDefault();if(!matches.hidden&&selected>=0){matches.children[selected]?.click();return}
 if(!query.value.trim())return;
 const url=destination(query.value,prefs.engine);
 if(url)location.assign(url);else flash('Adresse refusée. Utilisez un lien web sans identifiants ou ouvrez le fichier avec Ctrl + O.')};
query.oninput=()=>{
 hide();
 const current=generation,value=query.value.trim();if(value.length<2)return;
 delay=setTimeout(async()=>{
   if(document.hidden||document.activeElement!==query||current!==generation)return;
   const [saved,past]=await Promise.all([chrome.bookmarks.search(value),chrome.history.search({text:value,maxResults:7})]);
   if(document.hidden||current!==generation||query.value.trim()!==value||document.activeElement!==query)return;
   matches.replaceChildren();
   const shown=new Set();
   sources: for(const entries of [saved,past]){
     for(const entry of entries){
       const url=safeUrl(entry.url);if(!url||shown.has(url))continue;
       const b=btn(entry.title||url,entries===saved?'star':'history',()=>location.assign(url));
       b.id='match-'+shown.size;b.tabIndex=-1;
       b.setAttribute('role','option');b.setAttribute('aria-selected','false');
       b.title=url;matches.append(b);shown.add(url);if(shown.size===5)break sources;
     }
   }
   matches.hidden=!shown.size;
   query.setAttribute('aria-expanded',String(!matches.hidden));
 },120)
};
query.onkeydown=e=>{
 if(!matches.hidden&&['ArrowDown','ArrowUp'].includes(e.key)){
  e.preventDefault();selected=(selected<0&&e.key==='ArrowUp')?matches.childElementCount-1:(selected+(e.key==='ArrowDown'?1:-1)+matches.childElementCount)%matches.childElementCount;
  for(const [i,b]of [...matches.children].entries())b.setAttribute('aria-selected',String(selected===i));
  query.setAttribute('aria-activedescendant',matches.children[selected].id);
  matches.children[selected].scrollIntoView({block:'nearest'});
 }
};
document.addEventListener('keydown',e=>{if(e.key==='Escape')hide();if(e.key==='/'&&!panel.open&&!$('ask').open&&document.activeElement!==query){e.preventDefault();query.focus()}});
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.searchzone'))hide()});

$('customize').onclick=customize;$('spaces').onclick=spaces;$('profiles').onclick=profiles;$('menu').onclick=menu;
let loginRevision=0;
async function showLogin(preferredAccount,knownEmail){
 const revision=++loginRevision;
 const login=$('signin');
 if(!['microsoft','google'].includes(preferredAccount)){
   login.hidden=true;
   login.replaceChildren();
   login.onclick=null;
   login.title=login.ariaLabel='';
   return;
 }
 const name=preferredAccount==='microsoft'?'Microsoft':'Google';
 const mark=name==='Google'?badge('Google'):el('span','ms-symbol');
 const email=name==='Google'?(knownEmail??(await chrome.storage.session.get('googleEmail')).googleEmail):'';
 if(revision!==loginRevision)return;
 login.replaceChildren(mark,el('span','',email||'Connexion '+name));
 login.title=login.ariaLabel=email?'Compte Google · '+email:'Se connecter à '+name;
 login.onclick=async()=>(await panels()).signIn(name.toLowerCase());
 login.hidden=false;
}
async function load(){
 const keys=['preferences','engineCheck','preferredAccount'];
 let account,pending={};
 chrome.storage.onChanged.addListener((changes,area)=>{
   // A concurrent edit in another tab can arrive before the first read returns.
   if(pending){
     if(area==='local')for(const key of keys)if(changes[key])pending[key]=changes[key].newValue;
     return;
   }
   if(area==='local'){
     if(changes.preferences){prefs={...defaults,...changes.preferences.newValue};draw()}
     if(changes.engineCheck)$('menu').classList.toggle('notification',!!changes.engineCheck.newValue?.newer);
     if(changes.preferredAccount){account=changes.preferredAccount.newValue;showLogin(account)}
   }else if(area==='session'&&changes.googleEmail&&account!=='microsoft')showLogin(account,changes.googleEmail.newValue??'');
 });
 const {preferences,engineCheck,preferredAccount}={...await chrome.storage.local.get(keys),...pending};
 pending=null;
 account=preferredAccount;
 document.addEventListener('visibilitychange',refreshVisibility);
 dark.addEventListener('change',tone);
 $('menu').classList.toggle('notification',!!engineCheck?.newer);
 prefs={...defaults,...preferences};draw();
 await showLogin(account);
}
const ready=load();
$('library').onclick=library;$('resources').onclick=resources;
const routes={'#google':async()=>(await panels()).google(),'#import':async()=>(await panels()).migrate(),'#reading':library,'#spaces':spaces,'#profiles':profiles,'#menu':menu,'#customize':customize,
 '#windows':async()=>(await panels()).windowsOptions(),
 '#vault':async()=>(await panels()).vault(),
 '#adblock':async()=>(await panels()).adBlock(),
 '#about':async()=>(await panels()).about(),
 '#resources':resources};
async function openPanelRoute(){
 const hash=location.hash;
 if(!Object.hasOwn(routes,hash))return;
 await ready;
 if(hash===location.hash)await routes[hash]();
}
window.addEventListener('hashchange',openPanelRoute);
void openPanelRoute();
