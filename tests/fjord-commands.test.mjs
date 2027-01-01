import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {installFjordCommands} from '../extension/fjord-commands.js';

test('Fjord uses only known local routes from the address bar',async()=>{
 const manifest=JSON.parse(await readFile(new URL('../extension/manifest.json',import.meta.url)));
 assert.equal(manifest.omnibox.keyword,'fjord');
 const callbacks={},track=name=>({addListener:f=>callbacks[name]=f});
 let label,items;
 installFjordCommands({
   omnibox:{onInputStarted:track('start'),onInputChanged:track('change'),
     onInputEntered:track('enter'),setDefaultSuggestion:s=>label=s.description},
   tabs:{create:b=>b,update:b=>b}
 });
 callbacks.start();
 assert.match(label,/Menu Fjord/);
 callbacks.change('',rows=>items=rows);
 assert.deepEqual(items.map(i=>i.content),['espaces','lecture','personnaliser','profil']);
 callbacks.change('lec',rows=>items=rows);
 assert.match(label,/Liste de lecture/);
 assert.deepEqual(callbacks.enter('lec','currentTab'),{url:'chrome://newtab/#reading'});
 callbacks.change('perso',rows=>items=rows);
 assert.match(label,/Personnaliser RustChrome/);
 assert.deepEqual(callbacks.enter('perso','currentTab'),{url:'chrome://newtab/#customize'});
 assert.deepEqual(callbacks.enter('ESPACES','newBackgroundTab'),{url:'chrome://newtab/#spaces',active:false});
 assert.deepEqual(callbacks.enter('https://example.test/','newForegroundTab'),{url:'chrome://newtab/#menu',active:true});
});
