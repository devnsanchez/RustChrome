import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const load=file=>readFile(new URL('../extension/'+file,import.meta.url),'utf8');
const html=await load('popup.html');
const manifest=JSON.parse(await load('manifest.json'));

// Inspect the actual module's initial state. No browser, input events, network,
// page captures or disk-based profile. Actions are never triggered.
async function menu(t,{tab,preferences,preferredAccount,googleEmail,engineCheck,unavailable=false}){
  const node=tag=>({
    tag,dataset:{},children:[],
    setAttribute(name,value){this[name]=value},
    append(...items){this.children.push(...items)},
    querySelector(tag){return this.children.find(child=>child.tag===tag)}
  });
  const fields=new Map();
  for(const [,tag,id,rest]of html.matchAll(/<(\w+)\b[^>]*?\bid="([^"]+)"([^>]*)>/g)){
    fields.set(id,{...node(tag),hidden:/\bhidden\b/.test(rest),disabled:/\bdisabled\b/.test(rest)});
  }
  const get=id=>fields.get(id)??null;
  const document={documentElement:node('html'),createElement:node,createElementNS:(_,tag)=>node(tag),
    getElementById:get,querySelectorAll:()=>[]};
  const reads=[];
  const chrome={
    storage:{local:{async get(key){
      reads.push(key);
      if(unavailable)throw Error('Storage unavailable');
      return {preferences,preferredAccount,engineCheck};
    }},session:{async get(key){reads.push(key);return {googleEmail}}}},
    tabs:{async query(){return [tab]},async getZoom(){reads.push('zoom');return 1.25}},
    readingList:{async query(){
      reads.push('reading');
      if(unavailable)throw Error('List unavailable');
      return [{}];
    }}
  };
  Object.assign(globalThis,{document,chrome,window:new EventTarget()});
  t.after(()=>{for(const key of ['chrome','window','document'])delete globalThis[key]});
  await import('../extension/popup.js?fixture='+encodeURIComponent(t.name));
  const buttons=id=>get(id).children.filter(child=>child.tag==='button');
  return {get,reads,tone:document.documentElement.dataset.tone,titles:id=>buttons(id).map(b=>b.title)};
}

test('Fjord garde la boussole, le raccourci et les destinations sur une page interne',async t=>{
  assert.equal(manifest.action.default_popup,'popup.html');
  assert.equal(manifest.commands._execute_action.suggested_key.default,'Alt+Shift+S');
  assert.match(html,/src="mark\.svg"/);
  assert.doesNotMatch(html,/Tous les outils|id="menu"/);
  const {get,reads,tone,titles}=await menu(t,{tab:{url:'chrome://newtab/'},preferences:{theme:'dark',engine:'Qwant'}});
  assert.equal(tone,'dark');
  assert.equal(get('provider').textContent,'Recherche avec Qwant');
  assert.equal(get('go').disabled,false);
  assert.equal(typeof get('navigate').onsubmit,'function');
  assert.equal(get('signin').hidden,true);
  assert.equal(typeof get('profile').onclick,'function');
  assert.equal(get('initial').hidden,true);
  assert.equal(get('compass').hidden,false);
  assert.deepEqual(titles('quick'),['Favoris','Liste de lecture','Historique','Téléchargements','Extensions']);
  assert.deepEqual(titles('shortcuts'),['Mes espaces','Personnaliser RustChrome']);
  const customize=get('shortcuts').children[1];
  assert.equal(customize.querySelector('span').textContent,'Personnaliser RustChrome');
  assert.equal(customize['aria-label'],'Personnaliser RustChrome');
  assert.equal(typeof customize.onclick,'function');
  assert.deepEqual(titles('browser'),['Nouvel onglet','Nouvelle fenêtre']);
  assert.deepEqual(titles('windows'),['Fenêtre privée','Fenêtre invité']);
  assert.deepEqual(titles('groups'),['Outils de la page','Profil et confidentialité','Réglages']);
  assert.deepEqual(get('groups').children.map(b=>b['aria-controls']),['page-actions','privacy','settings']);
  for(const id of ['page-actions','privacy','settings','share','vault'])assert.ok(get(id).hidden,id);
  for(const id of ['page-back','privacy-back','settings-back'])assert.equal(typeof get(id).onclick,'function');
  assert.equal(get('browser').children[0].dataset.key,'Ctrl + T');
  assert.equal(get('windows').children[0].dataset.key,'Ctrl + Maj + N');
  assert.deepEqual(titles('tools'),[]);
  assert.equal(get('zoom').hidden,true);
  assert.deepEqual(reads,[['preferences','engineCheck','preferredAccount']]);
  const {glyphs}=await import('../extension/glyphs.js');
  for(const [,name]of html.matchAll(/data-icon="([^"]+)"/g))assert.ok(glyphs[name],name);
});

test('Le menu reprend les rubriques de l’accueil sans nécessiter le service natif',async t=>{
  const {titles}=await menu(t,{tab:undefined,unavailable:true});
  assert.deepEqual(titles('privacy-items'),['Coffre RustChrome',
    'Bloqueur de publicités','Mots de passe','Confidentialité et sécurité','Droits des sites',
    'Effacer les données de navigation']);
  assert.deepEqual(titles('settings-items'),['Tous les paramètres','Démarrage et fermeture','Au démarrage',
    'Mémoire et performances','Importer des favoris et paramètres','Raccourcis des extensions',
    'Langues','Accessibilité','À propos et mises à jour']);
});

test('Seule l’initiale du compte de session actif est affichée',async t=>{
  const {get,reads}=await menu(t,{tab:{url:'chrome://newtab/'},preferredAccount:'google',googleEmail:'exemple@profile.invalid'});
  assert.equal(get('initial').textContent,'E');
  assert.equal(get('initial').hidden,false);
  assert.equal(get('compass').hidden,true);
  assert.equal(get('profile-detail').textContent,'Compte Google');
  assert.equal(get('signin').textContent,'Google');
  assert.equal(get('signin').title,'Gérer mon compte Google');
  assert.deepEqual(reads,[['preferences','engineCheck','preferredAccount'],'googleEmail']);
});

test('Le raccourci Microsoft et les alertes du moteur restent accessibles dans Fjord',async t=>{
  const {get,reads,titles}=await menu(t,{tab:{url:'chrome://newtab/'},preferredAccount:'microsoft',engineCheck:{newer:true}});
  assert.equal(get('signin').hidden,false);
  assert.equal(get('signin').textContent,'Microsoft');
  assert.equal(get('signin').title,'Se connecter à Microsoft');
  assert.equal(typeof get('signin').onclick,'function');
  assert.equal(titles('groups').at(-1),'Réglages · Mise à jour disponible');
  assert.equal(titles('settings-items').at(-1),'À propos et mises à jour · Mise à jour disponible');
  assert.deepEqual(reads,[['preferences','engineCheck','preferredAccount']]);
});

test('Le menu privé ne consulte aucun compte',async t=>{
  const {get,reads,titles}=await menu(t,{tab:{url:'https://test.invalid/',incognito:true},
    preferredAccount:'google',googleEmail:'exemple@profile.invalid'});
  assert.deepEqual(reads,[['preferences','engineCheck']]);
  assert.equal(get('signin').hidden,true);
  assert.equal(get('initial').hidden,true);
  assert.deepEqual(titles('tools'),[]);
});

test('Une page web expose les huit outils, le son et le zoom sans afficher son chemin',async t=>{
  const {get,titles}=await menu(t,{tab:{id:5,url:'https://test.invalid/page?q=exemple',mutedInfo:{muted:true}}});
  assert.equal(get('site').textContent,'test.invalid');
  assert.deepEqual(titles('tools'),['Mode lecture','Retirer de la liste de lecture','Capturer la partie visible',
    'Traduire la page','Créer un code QR','Copier le lien','Remplir depuis le coffre','Imprimer la page']);
  assert.equal(get('zoom').hidden,false);
  assert.deepEqual(titles('zoom'),['Réduire','Zoom par défaut','Agrandir','Réactiver le son']);
  assert.equal(get('zoom').children.find(b=>b.id==='zoom-value').textContent,'125 %');
});

test('Une préférence ou une liste indisponible ne bloque pas les outils locaux',async t=>{
  const {get,titles}=await menu(t,{tab:{id:7,url:'http://localhost:9000/'},unavailable:true});
  assert.equal(get('provider').textContent,'Adresses web uniquement');
  assert.deepEqual(titles('tools'),['Mode lecture','Liste indisponible','Capturer la partie visible',
    'Créer un code QR','Copier le lien','Imprimer la page']);
  assert.equal(get('tools').children[1].disabled,true);
  assert.equal(get('zoom').hidden,false);
});

test('L’accueil et le menu partagent les six moteurs et refusent les adresses sensibles',async t=>{
  await menu(t,{tab:{incognito:true,url:'https://test.invalid/'}});
  const {destination,providers}=await import('../extension/search.js');
  assert.equal(Object.keys(providers).length,6);
  for(const [engine,base]of Object.entries(providers)){
    assert.equal(destination('  météo & fjord  ',engine),base+'m%C3%A9t%C3%A9o%20%26%20fjord');
  }
  assert.equal(destination('test.invalid/route?x=1#test',null),'https://test.invalid/route?x=1#test');
  assert.equal(destination('localhost:8080/a'),'http://localhost:8080/a');
  assert.equal(destination('localhost.test.invalid'),'https://localhost.test.invalid/');
  assert.equal(destination('127.0.0.1:8080'),'http://127.0.0.1:8080/');
  for(const term of ['','javascript:void(0)','chrome://settings/','file:///test','data:text/plain,test',
    '//test.invalid','../test','https://user:test@test.invalid','user@test.invalid','user:test@test.invalid','test.invalid:99999']){
    assert.equal(destination(term,'Qwant'),null,term);
  }
  for(const engine of ['constructor','__proto__','Unknown',null])assert.equal(destination('un fjord',engine),null);
});
