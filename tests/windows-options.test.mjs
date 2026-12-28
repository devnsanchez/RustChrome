import test from 'node:test';
import assert from 'node:assert/strict';

// In-memory fixture only. No browser process, Windows settings or input events.
test('Windows options persist independently and revert unconfirmed changes',async t=>{
 const element=()=>({
   isConnected:true,children:[],setAttribute(){},showModal(){this.open=true},
   append(...items){this.children.push(...items)},
   replaceChildren(...items){this.children=items}
 });
 const fields=new Map();
 function get(id){
   if(!fields.has(id))fields.set(id,element());
   return fields.get(id);
 }
 const calls=[];
 const settings={startup:true,tray:false};
 let denied=false;
 const globals={
   document:{getElementById:get,createElement:element,createElementNS:element,querySelectorAll:()=>[]},
   chrome:{runtime:{async sendMessage(message){
     calls.push(message);
     if(message.op==='windowsOptions')return {data:{...settings}};
     if(denied)return {error:'Accès refusé'};
     settings[message.key]=message.enabled;
     return {data:message.enabled};
   }}},
   window:new EventTarget()
 };
 Object.assign(globalThis,globals);
 t.after(()=>{for(const key of Object.keys(globals))delete globalThis[key]});
 const {windowsOptions}=await import('../extension/windows-options.js');
 await windowsOptions();
 const rows=()=>get('content').children[0].children;
 const startup=rows()[1].children[1],tray=rows()[2].children[1];
 assert.equal(startup.checked,true);
 assert.equal(tray.checked,false);
 assert.match(rows()[3].textContent,/privées/);
 tray.checked=true;
 await tray.onchange();
 assert.deepEqual(calls.at(-1),{op:'setWindowsOption',key:'tray',enabled:true});
 assert.deepEqual(settings,{startup:true,tray:true});
 denied=true;
 startup.checked=false;
 await startup.onchange();
 assert.equal(startup.checked,true);
 assert.equal(startup.disabled,false);
 assert.equal(rows()[4].textContent,'Accès refusé');
 settings.startup=null;
 settings.startupError='Déjà utilisé';
 await windowsOptions();
 assert.equal(rows()[1].children[1].disabled,true);
 assert.equal(rows()[2].children[1].disabled,false);
 assert.equal(rows()[2].children[1].checked,true);
});
