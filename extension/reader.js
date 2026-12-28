import {$,el,safeUrl} from './ui.js';
import {saveArticle,articleById} from './offline.js';
import {take,home} from './actions.js';
const status=text=>{$('status').textContent=text};
const message=msg=>{throw Error(msg)};
$('shelf').onclick=()=>home('reading');
async function open(){
 const id=location.hash.slice(1),offline=id.startsWith('saved-');
 const article=offline?await articleById(id.slice(6)):id.startsWith('reader-')?await take(id):null;
 if(!article||!safeUrl(article.url))message('Impossible d’ouvrir cet aperçu. Essayez de sélectionner un paragraphe du site puis faites un clic droit.');
 document.title=article.title+' · Lecture';
 $('source').href=article.url;$('source').textContent=new URL(article.url).hostname+' ↗';
 $('title').textContent=article.title;
 const text=$('text'),paragraphs=article.blocks,words=paragraphs.map(b=>b[1]).join(' ').split(/\s+/).length;
 $('meta').textContent=[article.byline,Math.max(1,Math.round(words/220))+' min de lecture',offline?'Copie hors ligne':''].filter(Boolean).join('   ·   ');
 $('page').hidden=$('settings').hidden=false;
 const options={tone:'auto',font:'serif',width:'710',rate:'1',size:21,...(await chrome.storage.local.get('readerOptions')).readerOptions};
 function apply(){
    const root=document.documentElement;
    if(options.tone==='auto')delete root.dataset.tone;else root.dataset.tone=options.tone;
    root.style.setProperty('--size',options.size+'px');
    root.style.setProperty('--face',({serif:'Georgia,serif',mono:'Consolas,monospace',sans:'Segoe UI,sans-serif'})[options.font]);
    root.style.setProperty('--measure',options.width+'px');
    for(const key of ['tone','font','width','rate'])$(key).value=options[key];
    $('smaller').disabled=options.size<=14;$('larger').disabled=options.size>=36;
    progress();
 }
 function progress(){$('progress').value=scrollY/Math.max(1,document.documentElement.scrollHeight-innerHeight)}
 addEventListener('scroll',progress,{passive:true});addEventListener('resize',progress);
 function change(key,value){options[key]=value;apply();chrome.storage.local.set({readerOptions:options})}
 for(const key of ['tone','font','width','rate'])$(key).onchange=e=>change(key,e.target.value);
 $('smaller').onclick=()=>change('size',options.size-1);$('larger').onclick=()=>change('size',options.size+1);
 $('print').disabled=false;$('print').onclick=()=>print();
 $('keep').disabled=offline;
 if(offline)$('keep').textContent='Hors ligne';
 $('keep').onclick=async()=>{
    $('keep').disabled=true;
    try{
       await saveArticle(article);
       history.replaceState(null,'','#saved-'+article.id);
       $('keep').textContent='Hors ligne';
       status('Texte original enregistré dans votre profil sur ce PC. Retrouvez-le dans Ma liste.');
    }catch{status('Impossible de conserver ce texte sur ce PC.');$('keep').disabled=false}
 };
 let reading=false,pause=false,serial=0;
 const synth=window.speechSynthesis;
 function playLabel(label){$('speak').querySelector('span').textContent=label}
 function stop(){
   serial++;
   if(synth&&reading){synth.cancel();synth.resume()}
   text.querySelector('.speaking')?.classList.remove('speaking');
   reading=pause=false;$('stop').disabled=true;playLabel('Écouter')
 }
 function render(blocks,language){
   stop();
   text.replaceChildren();
   text.lang=language||'fr';
   for(const [kind,value] of blocks){
     const tag=({h1:'h2',h2:'h2',h3:'h3',h4:'h3',pre:'pre',blockquote:'blockquote'})[kind]||'p';
     text.append(el(tag,'',kind==='li'?'• '+value:value));
   }
   apply();
 }
 render(paragraphs,article.lang);
 $('stop').onclick=stop;
 window.addEventListener('pagehide',stop);
 $('speak').onclick=()=>{
   if(!synth)return status('Lecture vocale indisponible sur cet appareil.');
   if(reading){pause=!pause;if(pause)synth.pause();else synth.resume();playLabel(pause?'Reprendre':'Pause');return}
   const voiceList=synth.getVoices().filter(v=>v.localService);
   const lang=text.lang.split('-')[0].toLowerCase();
   const voice=voiceList.find(v=>v.lang.toLowerCase().split('-')[0]===lang)||voiceList[0];
   if(!voice)return status('Aucune voix locale détectée. Vérifiez les langues de synthèse vocale dans Windows puis réessayez.');
   reading=true;playLabel('Pause');$('stop').disabled=false;status('');
   const ticket=++serial;
   const chunks=[...text.children].flatMap(node=>(node.textContent.match(/[\s\S]{1,200}(?:\s|$)|[\s\S]{1,200}/g)||[]).map(t=>[node,t]));
   let i=0;
   function next(){
     if(ticket!==serial)return;
     if(i===chunks.length)return stop();
     const [node,v]=chunks[i++];
     text.querySelector('.speaking')?.classList.remove('speaking');node.classList.add('speaking');
     if(node.getBoundingClientRect().top<80||node.getBoundingClientRect().bottom>innerHeight)node.scrollIntoView({block:'center'});
     const speech=new SpeechSynthesisUtterance(v);speech.voice=voice;speech.lang=voice.lang;speech.rate=Number(options.rate);
     speech.onend=next;speech.onerror=()=>{if(serial===ticket){stop();status('La voix locale n’a pas pu lire ce texte.')}};
     synth.speak(speech);
   }
   next()
 };
 const languages={fr:'Français',en:'Anglais',de:'Allemand',es:'Espagnol',it:'Italien',pt:'Portugais',nl:'Néerlandais',pl:'Polonais',ru:'Russe',ja:'Japonais',ko:'Coréen',zh:'Chinois',ar:'Arabe',uk:'Ukrainien',tr:'Turc'};
 for(const id of ['from','to'])for(const [key,name]of Object.entries(languages))$(id).add(new Option(name,key));
 const base=article.lang?.split('-')[0].toLowerCase();
 $('from').value=Object.hasOwn(languages,base)?base:'en';$('to').value=base==='fr'?'en':'fr';
 $('languages').onclick=()=>{
   $('translate').hidden=!$('translate').hidden;
   status($('translate').hidden?'':'La traduction locale dépend des modèles disponibles. Google Traduction demande confirmation avant l’envoi d’un extrait.');
 };
 $('original').onclick=()=>{render(paragraphs,article.lang);status('')};
 $('local').onclick=async()=>{
   const args={sourceLanguage:$('from').value,targetLanguage:$('to').value};
   if(args.sourceLanguage===args.targetLanguage)return status('Choisissez deux langues différentes.');
   let translator;
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),25000);
   try{
     $('local').disabled=true;
     if(!globalThis.Translator||await Translator.availability(args)==='unavailable')throw Error();
     status('Préparation de la traduction locale…');
     translator=await Translator.create({...args,signal:controller.signal});
     clearTimeout(timeout);
     const translated=[];
     for(const [tag,value]of paragraphs){
        translated.push([tag,await translator.translate(value)]);
        status('Traduction · '+translated.length+' / '+paragraphs.length);
     }
     render(translated,args.targetLanguage);status('Traduction locale terminée.');
   }catch{status(controller.signal.aborted?'Le chargement du modèle a dépassé 25 secondes. Réessayez ou utilisez Google Traduction.':'Traduction locale indisponible. Vous pouvez traduire un extrait avec Google Traduction.')}
   finally{clearTimeout(timeout);translator?.destroy();$('local').disabled=false}
 };
 $('external').onmousedown=e=>e.preventDefault();
 $('external').onclick=()=>{
    const chosen=window.getSelection();
    const excerpt=(chosen?.rangeCount&&text.contains(chosen.anchorNode)?chosen.toString():'')||paragraphs.map(v=>v[1]).join('\n');
    const review=prompt('Vérifiez cet extrait avant de l’envoyer à Google Traduction. Limite de 1 800 caractères.',excerpt.slice(0,1800));
    if(!review?.trim())return;
    if(review.length>1800)return status('Sélectionnez un texte de 1 800 caractères maximum.');
    const params=new URLSearchParams({sl:$('from').value,tl:$('to').value,text:review,op:'translate'});
    chrome.tabs.create({url:'https://translate.google.com/?'+params});
 };
}
open().catch(e=>status(e.message));
