// Called only by the extension popup, on demand. No capture of form values.
export async function fillRequest(msg,native){
 const [tab]=await chrome.tabs.query({currentWindow:true,active:true});
 const origin=tab?.url?.startsWith('https://')?new URL(tab.url).origin:null;
 const kind=msg.kind,login=kind==='passwords';
 if(!origin||tab.incognito||tab.pendingUrl||origin!==msg.origin||tab.id!==msg.tabId||
    (!login&&kind!=='autofill'))throw Error('Site non autorisé ou onglet modifié.');
 if(msg.op==='suggest'){
    const rows=await native({op:'vaultList',kind});
    return rows.filter(r=>!login||r.url===origin).map(({title,id})=>({title,id}));
 }
 if(msg.op!=='fill'||typeof msg.id!=='string')throw Error('Opération de remplissage inconnue.');
 const [current]=await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},func:()=>location.origin});
 if(!current?.documentId||current.result!==origin)throw Error('Le site a changé.');
 const row=await native({op:'vaultRead',id:msg.id,kind});
 if(row.id!==msg.id||login&&row.url!==origin)throw Error('Fiche incompatible avec le site.');
 const entry=login?{username:row.username,'current-password':row.password}:{
   'given-name':row.firstName,'family-name':row.lastName,name:[row.firstName,row.lastName].filter(Boolean).join(' '),
   'street-address':row.address,'address-line1':row.address?.split('\n')[0],'address-level2':row.city,
   'postal-code':row.postcode,'country-name':row.country,tel:row.phone,email:row.email
 };
 const fresh=await chrome.tabs.get(tab.id);
 if(!fresh.active||fresh.pendingUrl||fresh.url!==tab.url)throw Error('Onglet modifié. Recommencez sur le site.');
 const [reply]=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[current.documentId]},func:insert,args:[origin,entry,login]});
 if(!reply?.result)throw Error('Aucun formulaire compatible. Les champs masqués, inconnus, déjà remplis ou destinés à un autre site sont exclus.');
 return reply.result;
}

function insert(origin,entry,login){
 if(self!==top||!isSecureContext||location.origin!==origin||document.visibilityState!=='visible')return 0;
 const permitted=el=>!el.disabled&&!el.readOnly&&!el.closest('[inert],[hidden],[aria-hidden=true]')&&
    el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&el.offsetWidth>=20&&el.offsetHeight>=10;
 const purpose=el=>el.autocomplete?.trim().toLowerCase().split(/\s+/).pop();
 const fields=form=>[...form.querySelectorAll('input,textarea')].filter(el=>el.form===form&&permitted(el));
 function sameSite(form){
   try{return new URL(form.action,document.baseURI).origin===origin&&
     [...form.elements].every(el=>!el.hasAttribute('formaction')||new URL(el.formAction,document.baseURI).origin===origin)}
   catch{return false}
 }
 const forms=[...document.forms].filter(sameSite).map(form=>{
   const cells=fields(form),ready=[];
   if(login){
      if(form.method.toLowerCase()!=='post')return [];
      const passwords=cells.filter(el=>el.type==='password');
      if(passwords.length!==1||!['current-password','','on'].includes(purpose(passwords[0]))||passwords[0].value)return [];
      const users=cells.filter(el=>['text','email','tel'].includes(el.type)&&['username','email'].includes(purpose(el)));
      if(users.length>1)return [];
      if(users[0]){
        if(users[0].value&&users[0].value!==entry.username)return [];
        if(!users[0].value&&entry.username)ready.push([users[0],entry.username]);
      }
      ready.push([passwords[0],entry['current-password']]);
   }else{
      const used=new Set();
      for(const field of cells){
        const key=purpose(field);
        if(!['text','tel','textarea','email'].includes(field.type)||!Object.hasOwn(entry,key)||!entry[key]||used.has(key)||field.value)continue;
        ready.push([field,entry[key]]);used.add(key);
      }
   }
   return ready;
 }).filter(list=>list.length);
 if(forms.length!==1)return 0;
 const chosen=forms[0];
 for(const [field,value]of chosen){
   const proto=field instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
   Object.getOwnPropertyDescriptor(proto,'value').set.call(field,value);
 }
 for(const [field]of chosen){
   field.dispatchEvent(new Event('input',{bubbles:true}));
   field.dispatchEvent(new Event('change',{bubbles:true}));
 }
 return chosen.length;
}
