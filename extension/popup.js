import {$,btn,icon,native,el} from './ui.js';
import {web,readPage,home,capture} from './actions.js';
import QR from './vendor/qrcode.mjs';
function failure(e){
 $('status').textContent=e?.message||'Cet outil est indisponible sur ce site.';
}
window.addEventListener('unhandledrejection',e=>failure(e.reason));
const [tab]=await chrome.tabs.query({currentWindow:true,active:true});
function action(group,label,name,run,compact=false){
 const b=btn(label,name,async()=>{
   $('status').textContent='';b.disabled=true;
   try{await run(b)}catch(e){failure(e)}finally{b.disabled=false}
 },compact?'':'wide',compact);
 $(group).append(b);return b;
}
if(web(tab)){
 $('site').textContent=new URL(tab.url).hostname;
 action('tools','Mode lecture','book-open',()=>readPage(tab));
 const [entry]=await chrome.readingList.query({url:tab.url});
 const add='Ajouter à la liste de lecture',remove='Retirer de la liste de lecture';
 let saved=!!entry;
 action('tools',saved?remove:add,'book-marked',async b=>{
   if(saved)await chrome.readingList.removeEntry({url:tab.url});
   else await chrome.readingList.addEntry({url:tab.url,title:tab.title||tab.url,hasBeenRead:false});
   saved=!saved;
   b.title=b.ariaLabel=b.querySelector('span').textContent=saved?remove:add;
 });
 action('tools','Capturer la partie visible','camera',()=>capture(tab));
 const u=new URL(tab.url);
 if(u.protocol==='https:'&&u.hostname.includes('.')&&!u.port&&!/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)&&!/(^|\.)(local|localhost|home|internal|lan|intranet)$/i.test(u.hostname)){
   action('tools','Traduire la page','languages',()=>{
     const options=$('options');
     $('vault').hidden=false;$('actions').hidden=true;$('recipient').textContent='Google Traduction';
     $('leave').onclick=()=>{$('vault').hidden=true;$('actions').hidden=false;options.replaceChildren();$('status').textContent=''};
     options.replaceChildren();
     const destination=el('select');destination.ariaLabel='Traduire en';
     for(const [lang,label]of Object.entries({fr:'Français',en:'Anglais',es:'Espagnol',de:'Allemand',pt:'Portugais',it:'Italien',nl:'Néerlandais',pl:'Polonais',ar:'Arabe',ja:'Japonais',ko:'Coréen',zh:'Chinois',ru:'Russe'}))destination.add(new Option(label,lang));
     const url=u.origin+u.pathname;
     options.append(el('strong','','Envoyer cette adresse publique à Google ?'),el('p','',url),destination,
       btn('Traduire','external-link',()=>chrome.tabs.create({url:'https://translate.google.com/translate?'+new URLSearchParams({sl:'auto',tl:destination.value,u:url})}),'primary'));
     $('consent').textContent='Les paramètres et le fragment du lien ont été retirés. Vérifiez que cette adresse ne contient aucune donnée privée.';
   });
 }
 action('tools','Créer un code QR','qr-code',()=>{
   if(tab.url.length>2200)throw Error('Adresse trop longue pour un code QR.');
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
   const origin=new URL(tab.url).origin,options=$('options'),context={tabId:tab.id,origin};
   $('vault').hidden=false;$('actions').hidden=true;$('recipient').textContent=origin;
   $('leave').onclick=()=>{$('vault').hidden=true;$('actions').hidden=false;options.replaceChildren();$('status').textContent=''};
   options.replaceChildren();
   $('consent').textContent='Le site pourra lire les champs remplis. RustChrome ne valide pas le formulaire.';
   for(const [kind,title] of [['passwords','Identifiants de ce site'],['autofill','Coordonnées']]){
     options.append(el('strong','',title));
     const items=await native('suggest',{...context,kind});
     if(!items.length)options.append(el('p','','Aucune fiche compatible.'));
     for(const item of items)options.append(btn(item.title,kind==='passwords'?'lock':'user-round',()=>{
       options.replaceChildren(el('p','','Transmettre la fiche « '+item.title+' » à '+origin+' ?'),
         btn('Remplir ces champs','check',async b=>{
           b.currentTarget.disabled=true;
           const filled=await native('fill',{...context,kind,id:item.id});
           $('status').textContent=filled+' champ(s) rempli(s). Vérifiez la page avant de valider.';
         },'primary'));
     },'wide'));
   }
 });
 action('tools','Imprimer la page','printer',()=>chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>window.print()}));
 let muted=tab.mutedInfo?.muted;
 const sound=()=>muted?'Réactiver le son':'Couper le son';
 action('zoom',sound(),muted?'volume-x':'volume-2',async b=>{
   muted=(await chrome.tabs.update(tab.id,{muted:!muted})).mutedInfo.muted;
   b.title=b.ariaLabel=sound();b.replaceChildren(icon(muted?'volume-x':'volume-2'));
 },true);
 const steps=[.25,.33,.5,.67,.75,.8,.9,1,1.1,1.25,1.5,1.75,2,2.5,3,4,5];
 async function change(dir){
   const zoom=await chrome.tabs.getZoom(tab.id);
   const v=dir<0?steps.findLast(n=>n<zoom-.01):dir>0?steps.find(n=>n>zoom+.01):0;
   if(v!==undefined)await chrome.tabs.setZoom(tab.id,v);
   await showZoom();
 }
 action('zoom','Réduire','minus',()=>change(-1),true);
 const reset=action('zoom','Zoom par défaut',null,()=>change(0),true);
 async function showZoom(){reset.textContent=Math.round(100*await chrome.tabs.getZoom(tab.id))+' %'}
 action('zoom','Agrandir','plus',()=>change(1),true);await showZoom();
}else{
 $('site').textContent='Ouvrez un site pour accéder aux outils de la page.';
 $('zoom').hidden=true;
}
for(const [title,ico,route] of [['Nouvel onglet','plus',''],['Liste de lecture','library','reading'],['Mes espaces','panels-top-left','spaces'],['Mon profil','circle-user-round','profiles']]){
 action('shortcuts',title,ico,()=>home(route));
}
