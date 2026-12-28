import {sheet,el,btn,note,safeUrl,heading,row,flash,promptBox} from './ui.js';
import {articles,deleteArticle} from './offline.js';
export async function library(){
 const target=el('section');sheet('Liste de lecture').append(target);
 const filter=el('input');filter.type='search';filter.style.width='100%';
 filter.ariaLabel=filter.placeholder='Rechercher un titre ou un site';
 target.append(filter);
 const [saved,entries]=await Promise.all([articles(),chrome.readingList.query({})]);
 const cards=[];
 function add(title,url,action,extra){
   if(!safeUrl(url))return;
   const box=el('div','box'),name=btn(title||url,'book-open',action,'wide');
   name.querySelector('span').append(el('small','',new URL(url).hostname));
   box.append(name,extra);target.append(box);cards.push(box);
 }
 target.append(heading('Hors ligne · '+saved.length));
 if(!saved.length)target.append(note('Sur un site, ouvrez les outils avec Alt + Maj + S. Choisissez « Mode lecture », puis « Conserver hors ligne ».'));
 else target.append(note('Ces copies de texte restent sur ce profil jusqu’à leur suppression ici.'));
 for(const {title,url,id,date} of saved.sort((a,b)=>b.date-a.date)){
   const remove=btn('Supprimer la copie','trash-2',async()=>{
      if(await promptBox('Supprimer la copie hors ligne ?',title,[],'Supprimer')){await deleteArticle(id);await library();flash('Copie supprimée.')}
   },'',true);
   add(title,url,()=>chrome.tabs.create({url:chrome.runtime.getURL('reader.html#saved-'+id)}),row(new Date(date).toLocaleDateString('fr-FR'),remove));
 }
 target.append(heading('À lire dans RustChrome · '+entries.length));
 if(!entries.length)target.append(note('Ajoutez un lien à la liste de lecture depuis les outils de la page.'));
 for(const {title,url,hasBeenRead} of entries.sort((a,b)=>a.hasBeenRead-b.hasBeenRead||b.creationTime-a.creationTime)){
   const buttons=el('div','row');
   buttons.append(btn(hasBeenRead?'Marquer non lu':'Marquer comme lu',hasBeenRead?'rotate-ccw':'check',async()=>{
     await chrome.readingList.updateEntry({url,hasBeenRead:!hasBeenRead});await library()
   }),btn('Retirer de la liste','trash-2',async()=>{await chrome.readingList.removeEntry({url});await library()},'',true));
   add(title,url,()=>chrome.tabs.create({url}),buttons);
 }
 filter.oninput=()=>{for(const box of cards)box.hidden=!box.textContent.toLowerCase().includes(filter.value.toLowerCase())};
}
