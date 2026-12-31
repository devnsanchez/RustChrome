// The native omnibox enters this mode only on explicit keyword activation.
// No network suggestions, history reads or user input in the destination URL.
const commands=[
 ['menu','Tous les outils','menu'],
 ['espaces','Mes espaces','spaces'],
 ['lecture','Liste de lecture','reading'],
 ['personnaliser','Personnaliser l’accueil','customize'],
 ['profil','Mon profil','profiles']
];

export function installFjordCommands(api){
 const box=api.omnibox;
 if(!box)return;
 const matches=text=>commands.filter(([key,label])=>
   (key+' '+label).toLowerCase().includes(text.trim().toLowerCase()));
 const choice=text=>matches(text)[0]||commands[0];
 const show=text=>box.setDefaultSuggestion({description:'RustChrome · '+choice(text)[1]});
 box.onInputStarted.addListener(()=>show(''));
 box.onInputChanged.addListener((text,suggest)=>{
   show(text);
   suggest(matches(text).slice(1).map(([content,description])=>({content,description})));
 });
 box.onInputEntered.addListener((text,disposition)=>{
   const url='chrome://newtab/#'+choice(text)[2];
   if(disposition==='currentTab')return api.tabs.update({url});
   return api.tabs.create({url,active:disposition!=='newBackgroundTab'});
 });
}
