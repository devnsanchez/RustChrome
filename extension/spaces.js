import {el, btn, sheet, panel, row, checkbox, choice, flash, promptBox, heading, note, native} from './ui.js';
import {getRemoteTabs, webUrl} from './categories.js';

const colors = {
  grey:'Gris', blue:'Bleu', red:'Rouge', yellow:'Jaune', green:'Vert',
  pink:'Rose', purple:'Violet', cyan:'Cyan', orange:'Orange'
};
const plural = (n, name) => n + ' ' + name + (n > 1 ? 's' : '');
const count = pages => plural(pages.length, 'onglet');
const batches = pages => [...Map.groupBy(pages, t => t.window ?? 0).values()];
const layoutLabel = pages => count(pages) + ' · ' + plural(batches(pages).length, 'fenêtre');
const duplicates = pages => pages.length - new Set(pages.map(t => t.url)).size;
const shorten = text => Array.from(text).slice(0, 256).join('');

function webAddress(text) {
  const url = webUrl(text);
  return url && url.length <= 8192 ? url : null;
}

function safeTabs(tabs) {
  return tabs.filter(t => !t.incognito && webAddress(t.url));
}

// Window 0 is the window where the user requested the snapshot. When its
// active tab is the new-tab UI, remember the most recently viewed web page.
async function capture(all) {
  if (chrome.extension.inIncognitoContext) throw Error('Les espaces sont réservés aux fenêtres normales.');
  const current = await chrome.windows.getCurrent({populate:true});
  if (current.incognito) throw Error('La navigation privée est exclue des espaces.');
  const windows = [current];
  if (all) {
    for (const w of await chrome.windows.getAll({populate:true,windowTypes:['normal']})) {
      if (!w.incognito && w.id !== current.id) windows.push(w);
    }
  }
  const pages = [];
  let omitted = 0;
  let window = 0;
  for (const w of windows) {
    const source = w.tabs.filter(t => !t.incognito && /^https?:\/\//i.test(t.url));
    const valid = safeTabs(source).sort((a,b) => a.index - b.index);
    omitted += source.length - valid.length;
    if (!valid.length) continue;
    const groups = new Map();
    if (valid.some(t => t.groupId >= 0)) {
      for (const g of await chrome.tabGroups.query({windowId:w.id})) {
        groups.set(g.id, {id:groups.size, title:shorten(g.title || ''), color:g.color, collapsed:g.collapsed});
      }
    }
    const visible = valid.filter(t => !groups.get(t.groupId)?.collapsed);
    const active = valid.find(t => t.active) ?? (visible.length ? visible : valid)
      .reduce((a,b) => b.lastAccessed > a.lastAccessed ? b : a);
    for (const tab of valid) {
      if (tab.groupId >= 0 && !groups.has(tab.groupId)) {
        throw Error('Un groupe vient de changer. Actualisez la liste des fenêtres.');
      }
      pages.push({
        window, title:shorten(tab.title || tab.url), url:tab.url, active:tab === active,
        pinned:!!tab.pinned, group:groups.get(tab.groupId)
      });
    }
    window++;
  }
  return {pages, omitted};
}

async function restore(pages) {
  const windows = batches(safeTabs(pages));
  if (!windows.length) throw Error('Aucune page web à rouvrir.');
  if (pages.length>500 || windows.length>32) {
    return flash('Réduisez la sélection à 500 onglets et 32 fenêtres au maximum.');
  }
  if (pages.length > 15 || windows.length > 3) {
    if (!await promptBox('Rouvrir cet ensemble ?', layoutLabel(pages) + '. Les fenêtres actuelles resteront ouvertes.', [], 'Rouvrir')) return;
  }
  let first;
  let opened = 0;
  let partial = false;
  for (const entries of windows) {
    let win;
    try {
      win = await chrome.windows.create({url:entries.map(t => t.url), focused:false, incognito:false});
      if (win?.id == null) throw Error();
      first ??= win.id;
      opened++;
      const newTabs = win.tabs || await chrome.tabs.query({windowId:win.id});
      if (newTabs.length !== entries.length) throw Error();
      const ids = newTabs.sort((a,b) => a.index - b.index).map(t => t.id);
      const groups = new Map();
      for (const [i,t] of entries.entries()) {
        if (t.pinned) await chrome.tabs.update(ids[i], {pinned:true});
        if (t.group) {
          if (!groups.has(t.group.id)) groups.set(t.group.id, {info:t.group, ids:[]});
          groups.get(t.group.id).ids.push(ids[i]);
        }
      }
      const active = Math.max(0, entries.findIndex(t => t.active));
      await chrome.tabs.update(ids[active], {active:true});
      for (const {info, ids:tabIds} of groups.values()) {
        const group = await chrome.tabs.group({tabIds, createProperties:{windowId:win.id}});
        await chrome.tabGroups.update(group, {
          title:info.title, color:info.color, collapsed:info.collapsed && !tabIds.includes(ids[active])
        });
      }
    } catch { partial = true; }
  }
  if (first != null) await chrome.windows.update(first, {focused:true}).catch(() => {partial=true;});
  if (partial) flash(plural(opened, 'fenêtre') + ' sur ' + windows.length + '. Restauration partielle, l’espace enregistré reste intact.');
}

function tabButton(tab) {
  const button = btn(tab.title || tab.url, 'globe', () => chrome.tabs.create({url:tab.url}), 'wide sp-tab');
  const label = button.querySelector('span');
  label.append(el('small','', [new URL(tab.url).host, tab.pinned && 'Épinglé', tab.active && 'Actif'].filter(Boolean).join(' · ')));
  button.title = tab.url;
  return button;
}

function groupLabel(g) {
  const label = el('div','sp-group',g.title || 'Groupe sans nom');
  label.dataset.color = g.color;
  if (g.collapsed) label.append(el('small','','Replié'));
  return label;
}

function preview(pages) {
  const details = el('details','sp-details');
  details.append(el('summary','','Voir les pages'));
  // Most spaces stay collapsed. Build their page controls only on first use.
  details.ontoggle = () => {
    if (!details.open) return;
    details.ontoggle = null;
    populatePreview(details, pages);
  };
  return details;
}

function populatePreview(details, pages) {
  for (const [i, tabs] of batches(pages).entries()) {
    const divider = el('div','sp-caption','Fenêtre ' + (i+1));
    divider.append(btn('Ouvrir cette fenêtre','external-link',() => restore(tabs),'',true));
    details.append(divider);
    for (const [j, t] of tabs.entries()) {
      if (t.group && t.group.id !== tabs[j-1]?.group?.id) details.append(groupLabel(t.group));
      details.append(tabButton(t));
    }
  }
}

function markActive(tabs, selected) {
  for (const t of tabs) {
    t.active = t === selected;
    if (t.group && t.group.id === selected.group?.id) t.group.collapsed = false;
  }
}

// Keep the members of each group contiguous, including when a page leaves it.
async function assignGroup(tabs, t, value) {
  const found = tabs.find(a => a.group && String(a.group.id) === value);
  let group = found ? {...found.group} : undefined;
  if (value === 'new') {
    const result = await promptBox('Créer un groupe', '', [['Nom du groupe','',180]],'Créer');
    if (!result) return;
    group = {id:Math.max(-1,...tabs.map(a=>a.group?.id ?? -1))+1,
      title:result[0],color:'blue',collapsed:false};
  }
  tabs.splice(tabs.indexOf(t),1);
  t.group=group;
  const last = group ? tabs.findLastIndex(a=>a.group?.id===group.id) : -1;
  tabs.splice(last<0 ? tabs.length : last+1, 0, t);
  if (t.active) markActive(tabs,t);
}

// Work on a private copy. Nothing reaches the saved space until the user applies.
function editLayout(space) {
  let windows = batches(structuredClone(safeTabs(space.tabs)));
  const root = sheet('Organiser les onglets');
  const body = el('section','sp');
  root.append(body);
  const flatten = () => windows.flatMap((tabs,window) => tabs.map(t => ({...t,window})));
  const refresh = () => {
    const scroll = root.scrollTop;
    windows = windows.filter(tabs => tabs.length);
    for (const tabs of windows) {
      if (!tabs.some(t => t.active)) markActive(tabs, tabs.find(t => !t.group?.collapsed) || tabs[0]);
    }
    body.replaceChildren();
    const actions = el('div','sp-actions');
    const apply = btn('Enregistrer','check',async() => {
      apply.disabled = true;
      try {
        await native('saveSpace',{id:space.id,revision:space.revision,name:space.name,tabs:flatten()});
        if (body.isConnected && panel.open) await spaces();
      } finally { apply.disabled=false; }
    },'primary');
    apply.disabled = !windows.length;
    actions.append(btn('Annuler','arrow-left',spaces),apply);
    body.append(actions,heading(space.name));
    const n = duplicates(flatten());
    if (n) body.append(btn('Retirer ' + plural(n,'doublon'),'list-checks',() => {
      const seen = new Set();
      windows = windows.map(tabs => tabs.filter(t => !seen.has(t.url) && seen.add(t.url)));
      refresh();
    },'wide'));
    if (!windows.length) body.append(note('Conservez au moins un onglet ou annulez les modifications.'));
    for (const [w, tabs] of windows.entries()) {
      const top = el('div','sp-caption','Fenêtre ' + (w+1));
      top.append(btn('Ajouter une page','plus',async() => {
        const values = await promptBox('Ajouter une page','',[['Titre','',180],['Adresse web','https://',2048]]);
        if (!values) return;
        const url = webAddress(values[1]);
        if (!url) return flash('Indiquez une adresse web sans identifiants.');
        tabs.push({title:shorten(values[0]),url});
        refresh();
      },'',true));
      body.append(top);
      for (const [i,t] of tabs.entries()) {
        if (t.group && tabs[i-1]?.group?.id !== t.group.id) {
          const g = t.group, label = groupLabel(g);
          const members = tabs.filter(a => a.group?.id===g.id);
          const setGroup = delta => {for (const tab of members) Object.assign(tab.group,delta);refresh();};
          label.append(btn('Renommer le groupe','pencil',async() => {
            const answer = await promptBox('Renommer le groupe','',[['Nom du groupe',g.title,180]]);
            if (answer) setGroup({title:answer[0]});
          },'',true));
          const color = choice(colors,g.color,color=>setGroup({color}));
          color.ariaLabel='Couleur de '+(g.title||'ce groupe');
          const fold = checkbox(g.collapsed,collapsed=>setGroup({collapsed}));
          fold.ariaLabel='Replier '+(g.title||'ce groupe');
          fold.disabled=members.some(t=>t.active);
          body.append(label,row('Groupe',color),row('Replier',fold,fold.disabled?'Déplacez d’abord l’onglet actif.':''));
        }
        const item = el('details','sp-editor');
        item.append(el('summary','', (t.active?'● ':'') + (t.title || t.url)));
        const line = el('div','sp-tools');
        const move = offset => {
          tabs.splice(i,1);tabs.splice(i+offset,0,t);refresh();
        };
        for (const [delta,title,arrow] of [[-1,'Monter','↑'],[1,'Descendre','↓']]) {
          const neighbour=tabs[i+delta];
          const control=btn(title,null,()=>move(delta),'secondary',true);
          control.textContent=arrow;
          control.disabled=!neighbour || neighbour.group?.id!==t.group?.id || !!neighbour.pinned!==!!t.pinned;
          line.append(control);
        }
        line.append(btn('Modifier la page','pencil',async()=>{
          const answer=await promptBox('Modifier la page','',[['Titre',t.title,256],['Adresse',t.url,8192]]);
          if (!answer) return;
          const url=webAddress(answer[1]);
          if(!url)return flash('Indiquez une adresse web sans identifiants.');
          Object.assign(t,{title:answer[0],url});refresh();
        },'',true),btn('Retirer de cet espace','trash-2',()=>{tabs.splice(i,1);refresh()},'danger',true));
        const active=checkbox(t.active,()=>{markActive(tabs,t);refresh()});
        active.ariaLabel='Onglet actif';active.disabled=!!t.active;
        const pin=checkbox(t.pinned,pinned=>{
          tabs.splice(i,1);t.pinned=pinned;delete t.group;
          tabs.splice(tabs.filter(a=>a.pinned).length,0,t);
          refresh();
        });
        pin.ariaLabel='Épingler';
        const groupOptions={none:'Aucun groupe'};
        for(const a of tabs) {
          if (a.group) groupOptions[a.group.id]=a.group.title || 'Groupe '+(a.group.id+1);
        }
        groupOptions.new='Nouveau groupe';
        const membership=choice(groupOptions,String(t.group?.id ?? 'none'),async value=>{
          await assignGroup(tabs,t,value);refresh();
        });
        membership.ariaLabel='Groupe de cet onglet';
        membership.disabled=!!t.pinned;
        const destinations=Object.fromEntries(windows.map((_,n)=>[n,'Fenêtre '+(n+1)]));
        if(tabs.length>1&&windows.length<32)destinations.new='Nouvelle fenêtre';
        const dest=choice(destinations,String(w),id=>{
          tabs.splice(i,1);
          const target=id==='new'?[]:windows[Number(id)];
          if(id==='new')windows.push(target);
          delete t.group;t.active=!target.length;
          target.splice(t.pinned?target.filter(a=>a.pinned).length:target.length,0,t);
          refresh();
        });
        dest.ariaLabel='Déplacer vers';
        item.append(el('small','sp-url',t.url),line,row('Onglet actif',active),
          row('Épingler',pin,t.group?'Épingler retire la page du groupe.':''),
          row('Groupe',membership,t.pinned?'Désépinglez la page pour la grouper.':''),
          row('Déplacer vers',dest,t.group?'La page quittera son groupe.':''));
        body.append(item);
      }
    }
    root.scrollTop = scroll;
  };
  refresh();
}

async function saveNew(pages, dedupe) {
  const name = await promptBox('Enregistrer un espace',layoutLabel(pages)+' sur ce PC.',[['Nom de l’espace','',64]],'Enregistrer');
  if (!name) return;
  await native('saveSpace',{name:name[0],tabs:pages,dedupe});
  if (panel.open) await spaces();
}

function card(space, tabs) {
  const box=el('div','box sp-space');
  const change=btn('Modifier cet espace','pencil',async()=>{
    const options = {id:space.id,revision:space.revision};
    const answer=await promptBox('Modifier l’espace','',[['Nom',space.name,64]],'Enregistrer',true);
    if(!answer)return;
    if(answer==='remove'){
      if(!await promptBox('Supprimer « '+space.name+' » ?','Les onglets déjà ouverts le resteront.',[],'Supprimer'))return;
      await native('removeSpace',options);
    }else await native('renameSpace',{...options,name:answer[0]});
    if (panel.open) await spaces();
  },'',true);
  box.append(row(space.name,change,layoutLabel(tabs)));
  if(tabs.length!==space.tabs.length)box.append(note('Les liens privés ou sensibles sont exclus de la restauration.'));
  if(!tabs.length)return box;
  const n=batches(tabs).length;
  const actions=el('div','sp-actions');
  const open=btn(n===1?'Ouvrir dans une fenêtre':'Rouvrir les '+n+' fenêtres','external-link',async()=>{
    open.disabled=true;
    try {await restore(tabs)} finally {open.disabled=false}
  },'secondary');
  actions.append(open);
  // Editing only the visible subset would erase hidden entries on save.
  if(tabs.length===space.tabs.length)actions.append(btn('Organiser','list-checks',()=>editLayout(space)));
  box.append(actions,preview(tabs));
  return box;
}

const normalize = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();

function savedSpaces(items, list) {
  const title=el('div','sp-saved-title');
  const status=el('small');
  status.setAttribute('role','status');
  status.textContent=plural(list.length,'espace');
  title.append(heading('Sur ce PC'),status);
  const filter=el('input','sp-search');
  filter.type='search';
  filter.placeholder='Espace ou onglet…';
  filter.ariaLabel='Rechercher un espace ou un onglet';
  const empty=note('Aucun résultat. Essayez un autre mot.');
  empty.hidden=true;
  const entries=list.map(space=>{
    const tabs=safeTabs(space.tabs);
    const box=card(space,tabs);
    const hits=el('div','sp-hits');
    box.append(hits);
    return {box,hits,name:normalize(space.name),tabs};
  });
  filter.oninput=()=>{
    const term=normalize(filter.value.trim());
    let visible=0;
    for (const item of entries) {
      // Local, transient index. Do not retain or search excluded links.
      item.hits.replaceChildren();
      const byName=item.name.includes(term);
      let found=0;
      if (!byName) {
        item.index??=item.tabs.map(tab=>normalize([tab.title,tab.url,tab.group?.title].join(' ')));
        for (const [i,text] of item.index.entries()) {
          if (!text.includes(term)) continue;
          if (++found<=4) item.hits.append(tabButton(item.tabs[i]));
        }
        if (found>4) item.hits.append(note(plural(found,'onglet')+' · Précisez la recherche.'));
      }
      item.box.hidden=!byName&&!found;
      if(!item.box.hidden)visible++;
    }
    empty.hidden=visible!==0;
    status.textContent=term?visible+' sur '+entries.length:plural(entries.length,'espace');
  };
  items.append(title,filter,empty,...entries.map(item=>item.box));
}

function otherDevices(tabs) {
  const view=el('section','sp-remote');
  view.append(heading('Autres appareils'));
  if (!tabs.length) {
    view.append(note('Les onglets reçus par synchronisation apparaîtront ici.'));
    return view;
  }
  const filter=el('input');filter.type='search';filter.placeholder='Rechercher un onglet distant';
  filter.ariaLabel=filter.placeholder;
  const listed=el('div');
  const show=()=>{
    const term=filter.value.trim().toLocaleLowerCase('fr');
    const matches=tabs.filter(t=>(t.title+' '+t.url).toLocaleLowerCase('fr').includes(term));
    listed.replaceChildren();
    if(!matches.length){listed.append(note('Aucun onglet correspondant.'));return}
    const title=el('div','sp-caption',count(matches));
    const actions=el('div','sp-actions');
    actions.append(btn('Tout ouvrir','external-link',()=>restore(matches),'secondary'),
      btn('Enregistrer','folder-plus',()=>saveNew(matches.map(({title,url})=>({title:shorten(title||url),url})),false)));
    listed.append(title,actions,...matches.map(tabButton));
  };
  filter.oninput=show;show();view.append(filter,listed);
  return view;
}

export async function spaces(){
  if(!document.getElementById('spaces-style')){
    const style=el('link');style.rel='stylesheet';style.href=new URL('./spaces.css',import.meta.url).href;
    style.id='spaces-style';document.head.append(style);
  }
  const root=sheet('Mes espaces');
  const body=el('section','sp');
  root.append(body);
  const controls=el('section','sp-capture');
  const scope=choice({here:'Cette fenêtre',all:'Toutes les fenêtres'},'here',previewCapture);
  scope.ariaLabel='Fenêtres à enregistrer';
  const skip=checkbox(false,()=>{});
  skip.ariaLabel='Ignorer les doublons';
  const description=note('Lecture des onglets…');
  description.setAttribute('role','status');
  const save=btn('Enregistrer ces onglets','folder-plus',async()=>{
    const fresh=await capture(scope.value==='all');
    if(!fresh.pages.length)return flash('Aucune page web à enregistrer.');
    await saveNew(fresh.pages,skip.checked);
  },'primary');
  save.disabled=true;
  const duplicateRow=row('Ignorer les doublons',skip,'Conserver la première adresse identique.');
  let snapshot=0;
  async function previewCapture(){
    const token=++snapshot;
    save.disabled=true;
    try {
      const {pages,omitted}=await capture(scope.value==='all');
      if(token!==snapshot)return;
      const n=duplicates(pages);
      duplicateRow.hidden=!n;
      const tooMany=pages.length>500 || batches(pages).length>32;
      description.textContent=tooMany?'Limite de 500 onglets et 32 fenêtres par espace.':
        pages.length?layoutLabel(pages)+(n?' · '+plural(n,'doublon'):''):'Ouvrez un site dans un autre onglet pour créer un espace.';
      if(omitted)description.textContent+=' Liens sensibles ignorés.';
      save.disabled=!pages.length||tooMany;
    } catch {
      if(token!==snapshot)return;
      duplicateRow.hidden=true;
      description.textContent='Onglets indisponibles. Actualisez la liste.';
    }
  }
  duplicateRow.hidden=true;
  const update=btn('Actualiser les fenêtres','refresh-cw',previewCapture,'',true);
  const toolbar=el('div','sp-actions');toolbar.append(scope,update);
  controls.append(toolbar,description,duplicateRow,save);
  const items=el('section');
  const backup=el('details');
  backup.append(el('summary','','Sauvegarde et récupération'),
    note('Seuls vos espaces enregistrés sont inclus. Le fichier est lié à votre compte Windows sur ce PC. Conservez-le hors du dossier du navigateur.'),
    btn('Sauvegarder les espaces','download',async()=>{
      let result;
      try{result=await native('backupSpaces')}catch(e){return flash(e.message)}
      if(result)flash(plural(result.count,'espace')+' dans la sauvegarde protégée.');
    },'wide'),
    btn('Restaurer une sauvegarde','rotate-ccw',async()=>{
      if(!await promptBox('Restaurer mes espaces ?','Le profil doit être vide. Les onglets ne seront pas ouverts. Sélectionnez votre fichier .rustspaces.',[],'Choisir le fichier'))return;
      let result;
      try{result=await native('restoreSpaces')}catch(e){return flash(e.message)}
      if(result){await spaces();flash(plural(result.count,'espace')+' dans ce profil.')}
    },'wide'));
  body.append(controls,items,backup);
  const load=async()=>{
    try {
      const list=await native('spaces');
      if(list.length)savedSpaces(items,list);
    } catch {
      items.append(note('Espaces indisponibles. Relancez RustChrome.exe.'));
    }
  };
  const remote=async()=>{
    try {
      body.append(otherDevices(safeTabs(await getRemoteTabs())));
    } catch {
      body.append(heading('Autres appareils'),note('Onglets indisponibles. Vérifiez la synchronisation.'));
    }
    try {
      const recent=(await chrome.sessions.getRecentlyClosed({maxResults:6})).filter(x=>x.tab&&!x.tab.incognito&&webAddress(x.tab.url));
      if(recent.length)body.append(heading('Récemment fermés'));
      for(const {tab}of recent)body.append(btn(tab.title||tab.url,'rotate-ccw',()=>chrome.sessions.restore(tab.sessionId),'wide'));
    } catch {
      body.append(note('Historique récent indisponible.'));
    }
  };
  await Promise.all([previewCapture(),load(),remote()]);
}
