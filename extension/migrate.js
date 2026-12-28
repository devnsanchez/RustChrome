import {btn, checkbox, choice, el, flash, heading, native, note, panel, promptBox, row, sheet} from './ui.js';

const destination='Importés de Chrome';
const fileLimit=24*1024*1024;
const pageSize=30;
const key=({path,url})=>JSON.stringify([path,url]);
const folderKey=path=>JSON.stringify(path);
const noSecrets=/^(code|authcode|token|accesstoken|refreshtoken|idtoken|oauthtoken|password|passwd|clientsecret|apikey|xamzsignature|xgoogsignature|authorization|signature|sig|sessionid|samlresponse|codeverifier|auth)$/i;
const authHost=/(^|\.)(accounts\.google\.com|login\.live\.com|login\.microsoftonline\.com|login\.microsoft\.com)$/i;
const authPath=/(^|\/)(oauth2?|auth|authorize|signin|sign-in|login|callback|sso|reset-password|password-reset)(\/|$)/i;
const titleOf=(value,max=256)=>typeof value==='string'
  ? Array.from(value.slice(0,max*2).toWellFormed().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim()).slice(0,max).join('')
  : '';

function address(value){
  if(typeof value!=='string'||value.length>8192||!/^(https?):\/\/[^/\\\s]/i.test(value)||/[\u0000-\u001f\\\u007f]/.test(value))return null;
  try{
    const url=new URL(value);
    if(url.href.length>8192||url.username||url.password||authHost.test(url.hostname.replace(/\.$/,''))||
        authPath.test(decodeURIComponent(url.pathname)))return null;
    for(const part of [url.search,...url.hash.slice(1).split('?')]){
      for(const field of new URLSearchParams(part).keys()){
        if(noSecrets.test(field.replace(/[_-]/g,'')))return null;
      }
    }
    return url.href;
  }catch{return null}
}

class ImportError extends Error {}
function invalid(){throw new ImportError('Format non reconnu. Choisissez un export de favoris ou une liste d’onglets.')}
function sensitive(){throw new ImportError('Ce fichier semble contenir des identifiants. Utilisez l’import de mots de passe dédié.')}
const listKeys=['tabs','Tabs','Open Tabs','open_tabs','openTabs','Onglets','Onglets ouverts','windows','Windows','sessions','Sessions','devices','Devices','items','bookmarks','Bookmarks','children'];

// Only known containers are traversed. A session's navigation stack is not a
// list of open tabs: select only the entry identified by the current index.
function readJSON(data,add,folder){
  let kind='tabs';
  function visit(item,path=[],depth=0){
    if(depth>64)invalid();
    const next=(node,branch=path)=>visit(node,branch,depth+1);
    if(typeof item==='string')return add(path,'',item);
    if(Array.isArray(item)){for(const child of item)next(child);return}
    if(!item||typeof item!=='object')return;
    if(item.incognito||item.private)return;
    if(Object.hasOwn(item,'password')||Object.hasOwn(item,'username'))sensitive();
    if(item.tab&&typeof item.tab==='object')return next(item.tab);
    if(item.session&&typeof item.session==='object')return next(item.session);
    if(Array.isArray(item.navigation)){
      const index=item.current_navigation_index??item.currentNavigationIndex??(item.navigation.length===1?0:-1);
      const entry=/^\d+$/.test(String(index))?item.navigation[Number(index)]:null;
      return add(path,entry?.title,entry?.virtual_url??entry?.virtualUrl??entry?.url);
    }
    if(Array.isArray(item.children)){
      kind='bookmarks';
      const branch=[...path,titleOf(item.name??item.title)||'Sans titre'];
      if(!item.children.length)folder(branch);
      return next(item.children,branch);
    }
    if(item.url!==undefined||item.virtual_url!==undefined||item.virtualUrl!==undefined){
      if(item.path!==undefined&&!Array.isArray(item.path))invalid();
      return add(item.path??path,item.title??item.name,item.url??item.virtual_url??item.virtualUrl);
    }
    for(const name of listKeys){
      if(!Array.isArray(item[name]))continue;
      if(name==='bookmarks'||name==='Bookmarks')kind='bookmarks';
      return next(item[name]);
    }
  }
  if(data?.format==='sillage-transfer-1'){
    const categories=['tabs','bookmarks'].filter(k=>Array.isArray(data[k])&&data[k].length);
    if(categories.length!==1)invalid();
    kind=categories[0];visit(data[kind]);
  }else if(data?.roots){
    kind='bookmarks';
    for(const root of Object.values(data.roots))visit(root);
  }else visit(data);
  return kind;
}

function readHTML(source,add,folder){
  // Template contents remain inert. Never insert an imported node in the live
  // document, follow a link, load an icon, or resolve a relative URL.
  const template=document.createElement('template');
  template.innerHTML=source;
  const paths=new Map();
  for(const node of template.content.querySelectorAll('dl,a[href]')){
    const parent=node.parentElement?.closest('dl');
    let path=paths.get(parent)??[];
    if(node.localName==='a'){
      add(path,node.textContent,node.getAttribute('href')?.trim());
      continue;
    }
    let title=node.previousElementSibling;
    if(title?.localName==='dt')title=title.querySelector('h3');
    if(title?.localName==='h3'){
      path=[...path,titleOf(title.textContent)||'Sans titre'];
      if(path.length>64)invalid();
      if(!node.querySelector('dl,a[href]'))folder(path);
    }
    paths.set(node,path);
  }
  return 'bookmarks';
}

function readLines(source,add){
  const first=source.split(/\r?\n/,1)[0].trim();
  if(/^https?:\/\//i.test(first)||!/[;,\t]/.test(first)){
    for(const line of source.split(/\r?\n/))if(line.trim())add([],'',line.trim());
    return 'tabs';
  }
  const separator=first.includes('\t')?'\t':first.includes(';')?';':',';
  let quoted=false,fields=[],value='',header,link,title,folder;
  for(let i=0;i<=source.length;i++){
    const c=source[i]??'\n';
    if(c==='"'&&quoted&&source[i+1]==='"'){value+='"';i++;continue}
    if(c==='"'){quoted=!quoted;continue}
    if(!quoted&&(c===separator||c==='\n'||c==='\r')){
      fields.push(value.trim());value='';
      if(fields.length>128)invalid();
      if(c===separator)continue;
      if(fields.some(Boolean)){
        if(!header){
          header=fields.map(s=>s.toLowerCase().replace(/[\s_-]/g,''));
          if(header.some(s=>['password','username','motdepasse','identifiant'].includes(s)))sensitive();
          link=header.findIndex(s=>['url','adresse','lien','href'].includes(s));
          title=header.findIndex(s=>['title','titre','name','nom'].includes(s));
          folder=header.findIndex(s=>['folder','dossier','path','chemin'].includes(s));
          if(link<0)invalid();
        }else add(fields[folder]?.split('/').filter(Boolean)??[],fields[title],fields[link]);
      }
      fields=[];
    }else value+=c;
  }
  if(quoted)invalid();
  return folder>=0?'bookmarks':'tabs';
}

function parse(source){
  const rows=[],seen=new Set();
  let ignored=0,duplicates=0;
  function record(path,title,url){
    if(!Array.isArray(path)||path.length>64||path.some(s=>typeof s!=='string'))invalid();
    path=path.map(s=>titleOf(s)||'Sans titre');
    if(path.join('/').length>2048)invalid();
    const item={path,title:titleOf(title)||titleOf(url),url};
    const id=key(item);
    if(seen.has(id)){duplicates++;return}
    if(rows.length>=25000)throw new ImportError('Séparez ce fichier en listes de 25 000 éléments maximum.');
    seen.add(id);rows.push(item);
  }
  function add(path,title,value){
    const url=address(value);
    if(!url){ignored++;return}
    record(path,title,url);
  }
  const folder=path=>record(path,path.at(-1),null);
  let kind;
  if(typeof source!=='string'){
    if(!Array.isArray(source?.items))invalid();
    readJSON(source.items,add,folder);kind='bookmarks';
  }else{
    source=source.trim();
    if(source.startsWith('{')||source.startsWith('[')){
      let data;
      try{data=JSON.parse(source)}catch{invalid()}
      kind=readJSON(data,add,folder);
    }else if(source.startsWith('<'))kind=readHTML(source,add,folder);
    else kind=readLines(source,add);
  }
  if(!rows.length)throw new ImportError('Aucun lien web compatible. Utilisez un export HTML, JSON, CSV ou un fichier texte contenant une URL par ligne.');
  return {rows,kind,ignored,duplicates};
}

// Look only inside the import destination. A URL may intentionally be stored
// in two different folders. Reimporting the same folder never renames a link.
async function bookmarkIndex(){
  const roots=(await chrome.bookmarks.getChildren('0')).filter(n=>!n.unmodifiable&&n.folderType!=='managed'&&!n.url);
  const parent=roots.find(n=>n.folderType==='other')??roots.find(n=>n.id==='2')??roots[0];
  if(!parent)throw new ImportError('Aucun dossier de favoris modifiable dans ce profil.');
  const top=(await chrome.bookmarks.getChildren(parent.id)).find(n=>!n.url&&!n.unmodifiable&&n.title===destination);
  const folders=new Map(),existing=new Set();
  function index(node,path){
    if(path.length>64)return;
    folders.set(folderKey(path),node.id);
    existing.add(key({path,url:null}));
    for(const child of node.children??[]){
      if(child.url)existing.add(key({path,url:child.url}));
      else if(!child.unmodifiable)index(child,[...path,child.title]);
    }
  }
  if(top)index((await chrome.bookmarks.getSubTree(top.id))[0],[]);
  return {folders,existing,parent};
}

async function saveBookmarks(selection){
  const {folders,existing,parent}=await bookmarkIndex();
  async function ensureFolder(path){
    const id=folderKey(path);
    if(!folders.has(id)){
      const parentId=path.length?await ensureFolder(path.slice(0,-1)):parent.id;
      const folder=await chrome.bookmarks.create({parentId,title:path.at(-1)??destination});
      folders.set(id,folder.id);
    }
    return folders.get(id);
  }
  let added=0;
  for(const item of selection){
    if(existing.has(key(item)))continue;
    const parentId=await ensureFolder(item.path);
    if(item.url)await chrome.bookmarks.create({parentId,title:item.title,url:item.url});
    added++;
  }
  return added;
}

async function saveGroup(selection,name){
  const group={id:0,title:name,color:'blue',collapsed:false};
  const tabs=selection.map(({url,title},i)=>({url,title,group,window:0,active:i===0}));
  const spaces=await native('spaces');
  if(spaces.some(s=>s.name===name&&s.tabs.length===tabs.length&&s.tabs.every((t,i)=>t.url===tabs[i].url)))return 0;
  await native('saveSpace',{name,tabs,dedupe:true});
  return tabs.length;
}

const elements=n=>n+' élément'+(n>1?'s':'');
function complete(section,isSpace,added){
  if(!section.isConnected||!panel.open)return;
  section.replaceChildren(heading(added?'Import terminé':'Déjà importé'));
  if(isSpace){
    section.append(note(added?elements(added)+' dans le nouvel espace. Aucune page n’a été ouverte.':'Un espace identique existe déjà.'),
      btn('Voir mes espaces','panels-top-left',async()=>{const {spaces}=await import('./spaces.js');await spaces()},'wide'));
  }else{
    section.append(note(elements(added)+' dans « '+destination+' ». Les favoris existants sont conservés.'),
      btn('Voir mes favoris','star',()=>chrome.tabs.create({url:'chrome://bookmarks/'}),'wide'));
  }
  section.append(btn('Importer un autre fichier','folder-open',migrate,'wide'));
}

function preview(section,{rows,kind,ignored,duplicates},existing){
  const paths=new Map();
  for(const item of rows){
    for(let i=item.path.length;i>0;i--){
      const path=item.path.slice(0,i),id=folderKey(path);
      if(paths.has(id))break;
      if(paths.size>=5000)throw new ImportError('Divisez l’export en fichiers de 5 000 dossiers maximum.');
      paths.set(id,path);
    }
  }
  const chosen=new Set(rows);
  const mode=choice({bookmarks:'Favoris',tabs:'Espace d’onglets'},kind,()=>refresh());
  mode.setAttribute('aria-label','Importer comme');
  const folder=choice({'':'Tous les dossiers'},'',()=>{
    name.value=defaultName();refresh();
  });
  folder.setAttribute('aria-label','Dossier à importer');
  for(const [id,path] of paths)folder.add(new Option(path.join(' › '),id));
  const defaultName=()=>titleOf(paths.get(folder.value)?.at(-1),64)||'Onglets Chrome';
  const name=el('input');name.type='text';name.maxLength=64;name.value=defaultName();
  name.autocomplete='off';name.setAttribute('aria-label','Nom de l’espace');
  const nameRow=row('Nom de l’espace',name),hint=note(''),summary=note('');
  const notice=note(''),list=el('div','mi-list'),actions=el('div','mi-actions');
  const next=btn('Suivants','arrow-right',()=>{page++;draw()},'',true);
  const previous=btn('Précédents','arrow-left',()=>{page--;draw()},'',true);
  const position=el('span'),pagination=el('div','mi-pager');
  const apply=btn('Confirmer la sélection','check',commit,'primary');
  const cancel=btn('Annuler',null,migrate,'secondary');
  let visible=[],page=0,repeat=0,saving=false;
  const isSpace=()=>mode.value==='tabs';
  const selected=()=>visible.filter(item=>chosen.has(item));
  function refresh(){
    const branch=paths.get(folder.value)??[],seen=new Set();
    page=0;repeat=0;
    visible=rows.filter(item=>{
      if(!branch.every((part,i)=>part===item.path[i]))return false;
      if(isSpace()&&!item.url)return false;
      if(isSpace()?seen.has(item.url):existing.has(key(item))){repeat++;return false}
      seen.add(item.url);return true;
    });
    nameRow.hidden=!isSpace();
    hint.textContent=isSpace()?'Un groupe à rouvrir dans Mes espaces, sans ouvrir de page maintenant. Maximum 500 onglets.':
      'Les dossiers seront conservés sous « '+destination+' ». Aucun favori ne sera remplacé.';
    notice.textContent=[
      repeat&&elements(repeat)+(repeat>1?' déjà présents':' déjà présent')+' dans la sélection ou dans RustChrome',
      duplicates&&duplicates+' doublon'+(duplicates>1?'s':'')+' dans le fichier',
      ignored&&ignored+' lien'+(ignored>1?'s incompatibles':' incompatible')
    ].filter(Boolean).join(' · ');
    notice.hidden=!(repeat+duplicates+ignored);
    draw();
  }
  function count(){
    const n=selected().length;
    summary.textContent='Sélection de '+n+' sur '+elements(visible.length);
    apply.disabled=saving||!n||(isSpace()&&(n>500||!name.value.trim()));
  }
  function draw(){
    list.replaceChildren();
    if(!visible.length)list.append(note('Aucun nouvel élément pour cette sélection.'));
    for(const item of visible.slice(page*pageSize,(page+1)*pageSize)){
      const label=el('label','mi-item'),text=el('span','',item.title);
      const box=checkbox(chosen.has(item),on=>{if(on)chosen.add(item);else chosen.delete(item);count()});
      if(item.path.length)text.append(el('small','',item.path.join(' › ')));
      text.append(el('small','mi-url',item.url??'Dossier vide'));
      label.append(box,text);list.append(label);
    }
    position.textContent=(page+1)+' / '+Math.ceil(visible.length/pageSize);
    pagination.hidden=visible.length<=pageSize;
    previous.disabled=!page;next.disabled=(page+1)*pageSize>=visible.length;
    list.scrollTop=0;count();
  }
  async function commit(){
    if(saving||apply.disabled)return;
    const selection=selected(),space=isSpace(),title=space?name.value.trim():destination;
    const description=elements(selection.length)+' dans « '+title+' ». '+
      (space?'Les sites resteront fermés.':'Les favoris existants seront conservés.');
    if(!await promptBox(space?'Enregistrer cet espace ?':'Ajouter aux favoris ?',description,[],'Importer'))return;
    saving=true;section.inert=true;summary.textContent='Import en cours…';apply.disabled=true;
    try{
      const n=await navigator.locks.request('sillage-import-chrome',()=>space?saveGroup(selection,title):saveBookmarks(selection));
      complete(section,space,n);
    }catch{
      flash(space?'Enregistrement impossible. Vérifiez la liaison Windows et la capacité de vos espaces.':
        'Import interrompu. Relancez-le pour ajouter uniquement les éléments manquants.');
    }finally{saving=false;section.inert=false;count()}
  }
  name.oninput=count;summary.setAttribute('aria-live','polite');
  actions.append(btn('Tout sélectionner',null,()=>{for(const t of visible)chosen.add(t);draw()}),
    btn('Tout désélectionner',null,()=>{for(const t of visible)chosen.delete(t);draw()}));
  pagination.append(previous,position,next);
  const controls=el('div','controls');controls.append(cancel,apply);
  section.replaceChildren(heading(kind==='bookmarks'?'Aperçu des favoris':'Aperçu des onglets'),row('Importer comme',mode));
  if(paths.size)section.append(row('Dossier',folder));
  section.append(nameRow,hint,notice,actions,list,pagination,summary,controls);
  refresh();
}

export function migrate(){
  if(!document.getElementById('migrate-style')){
    const css=el('link');css.id='migrate-style';css.rel='stylesheet';
    css.href=new URL('./migrate.css',import.meta.url).href;document.head.append(css);
  }
  const root=sheet('Importer depuis Chrome'),section=el('section','migration');root.append(section);
  if(chrome.extension.inIncognitoContext){
    section.append(note('L’import est réservé aux fenêtres normales.'));return;
  }
  const file=el('input');file.type='file';file.hidden=true;file.setAttribute('aria-label','Fichier à importer');
  const feedback=note('');feedback.setAttribute('role','status');
  async function load(read){
    if(section.inert)return;
    feedback.textContent='Lecture locale en cours…';section.inert=true;
    try{
      const source=await read();
      if(source==null){feedback.textContent='';return}
      const data=parse(source);
      const {existing}=await bookmarkIndex();
      if(section.isConnected&&panel.open){preview(section,data,existing);root.scrollTop=0}
    }catch(error){
      feedback.textContent=error instanceof ImportError?error.message:
        'Lecture impossible. Essayez un fichier exporté depuis Chrome ou relancez RustChrome.exe.';
    }finally{section.inert=false}
  }
  file.onchange=()=>{
    const input=file.files?.[0];file.value='';
    if(!input)return;
    load(async()=>{
      if(!input.size||input.size>fileLimit)throw new ImportError('Choisissez un fichier non vide de 24 Mo maximum.');
      if(/\.zip$/i.test(input.name))throw new ImportError('Décompressez l’archive puis sélectionnez le fichier de favoris ou d’onglets.');
      return input.text();
    });
  };
  const choose=btn('Choisir un fichier','folder-open',()=>file.click(),'primary');
  const bookmarks=btn('Choisir le fichier Bookmarks de Chrome','star',()=>load(()=>native('chromeBookmarks')),'wide');
  const transfer=btn('Ouvrir le dossier de transfert','folder-open',async()=>{
    try{await native('transferFolder')}
    catch{flash('Ouvrez RustChrome.exe ou cherchez le dossier Transfert-Chrome à côté du navigateur.')}
  },'wide');
  const passwords=btn('Importer des mots de passe','key-round',()=>import('./password-import.js').then(m=>m.passwordImport()),'wide');
  const tip=el('div','box');
  tip.append(heading('Retrouver les onglets ouverts'),
    note('Dans Chrome, ouvrez chrome://extensions et activez le mode développeur. Cliquez sur « Charger l’extension non empaquetée » et choisissez le dossier Transfert-Chrome.'),
    transfer,note('Dans « Transfert vers RustChrome », cliquez sur « Exporter les onglets ». Choisissez ensuite le fichier obtenu ici.'),
    heading('Sans extension'),
    note('Dans Chrome, utilisez Ctrl + Maj + D pour enregistrer les onglets dans un dossier. Exportez vos favoris, puis sélectionnez ce dossier et « Espace d’onglets » ici.'));
  section.append(heading('Favoris et onglets'),note('Choisissez un export. Vous pourrez vérifier chaque lien avant de confirmer.'),file,choose,
    note('Favoris HTML, transfert RustChrome, listes JSON d’onglets ou de favoris, y compris les exports compatibles de Google Takeout. Vous pouvez aussi choisir un CSV avec colonne URL ou un fichier texte avec une URL par ligne.'),
    bookmarks,feedback,passwords,tip,heading('Exporter ses favoris dans Chrome'),
    note('Ouvrez le gestionnaire de favoris avec Ctrl + Maj + O. Dans son menu ⋮, choisissez « Exporter les favoris ».'),
    heading('Mes favoris sont sur mon compte Google'),
    note('Dans Google Takeout, désélectionnez tout et choisissez Chrome. Exportez vos favoris, puis décompressez l’archive et sélectionnez le fichier de favoris ici.'),
    btn('Ouvrir Google Takeout','external-link',()=>chrome.tabs.create({url:'https://takeout.google.com/'}),'wide'),
    note('Seuls les liens HTTP et HTTPS compatibles sont retenus. Aucun site n’est ouvert pendant l’import.'));
}
