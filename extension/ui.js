import {glyphs,brands} from "./glyphs.js";
export const $=id=>document.getElementById(id);
export function el(tag,cls='',text){
 const node=document.createElement(tag);node.className=cls;
 if(text!==undefined)node.textContent=text;
 return node;
}
export function icon(name){
 const node=document.createElementNS("http://www.w3.org/2000/svg","svg");
 node.setAttribute("viewBox","0 0 24 24");node.setAttribute("aria-hidden","true");
 if(glyphs[name]){
   node.setAttribute("fill","none");node.setAttribute("stroke","currentColor");node.setAttribute("stroke-width","1.8");
   node.setAttribute("stroke-linecap","round");node.setAttribute("stroke-linejoin","round");
   node.innerHTML=glyphs[name];
 }else if(brands[name]){node.setAttribute("fill","currentColor");node.innerHTML=brands[name]}
 return node;
}
export function btn(label,ico,fn,cls='',bare=false){
 const b=el('button',cls);b.type="button";b.title=label;b.setAttribute("aria-label",label);
 if(ico)b.append(icon(ico));
 if(!bare)b.append(el("span","",label));
 b.onclick=fn;
 return b;
}
export const panel=$("panel"),content=$("content"),ask=$("ask");
// Reader, capture and popup use their tools immediately. On the home page
// the corresponding paths are loaded with the first panel.
if(!panel)await import('./tools-glyphs.js');
export function sheet(title){
 $("panelTitle").textContent=title;content.replaceChildren();
 if(!panel.open)panel.showModal();content.scrollTop=0;return content;
}
export function row(text,child,sub=''){
 const e=el('div','row'),s=el('span','',text);
 if(sub)s.append(el('small','',sub));e.append(s,child);return e;
}
export function checkbox(on,fn){
 const box=el('input');box.type='checkbox';box.checked=on;box.onchange=()=>fn(box.checked);return box;
}
export function choice(list,val,fn){
 const select=el('select');for(const [id,title] of Object.entries(list))select.add(new Option(title,id));
 select.value=val;select.onchange=()=>fn(select.value);return select;
}
export function openBrowser(path){return chrome.tabs.create({url:'chrome://'+path})}
export function link(text,ico,path){return btn(text,ico,()=>openBrowser(path),'wide')}
let timer;
export function flash(message){
 const t=$("toast");
 (ask.open?ask:panel.open?panel:document.body).append(t);
 t.textContent=message;t.hidden=false;
 clearTimeout(timer);timer=setTimeout(()=>{t.hidden=true;document.body.append(t)},4300);
}
export function promptBox(title,description,fields=[],action="Confirmer",remove=false){
 return new Promise(resolve=>{
   $("question").textContent=title;$("context").textContent=description;$("ok").textContent=action;
   const body=$("fields");body.replaceChildren();
   const inputs=fields.map(([name,value='',limit=80,secret=false,optional=false])=>{
     const label=el('label','',name),ctl=el('input');
     ctl.required=!optional;ctl.autocomplete='off';ctl.maxLength=limit;ctl.value=value;
     if(secret)ctl.type="password";label.append(ctl);body.append(label);return ctl;
   });
   let result=null;
   if(remove)body.append(btn('Supprimer','trash-2',()=>{result='remove';ask.close()},'danger'));
   $("askform").onsubmit=e=>{e.preventDefault();result=inputs.map(i=>i.value.trim());ask.close()};
   $("cancel").onclick=()=>ask.close();
   ask.onclose=()=>{body.replaceChildren();$('context').textContent='';resolve(result)};
   ask.showModal();if(inputs[0]){inputs[0].focus();inputs[0].select()}else $('cancel').focus()
 });
}
export async function native(op,params={}){
 const response=await chrome.runtime.sendMessage({...params,op});
 if(!response)throw Error('Ouvrez une fenêtre de navigation normale.');
 if(response.error)throw Error(response.error);
 return response.data;
}
export function safeUrl(s){
 if(typeof s!=='string')return null;
 try{const u=new URL(s);return ['http:','https:'].includes(u.protocol)&&!u.password&&!u.username?u.href:null}catch{return null}
}
export const heading=t=>el('h3','',t), note=t=>el('p','',t);
for(const button of document.querySelectorAll('[data-icon]')){
 button.prepend(icon(button.dataset.icon));if(button.title)button.setAttribute("aria-label",button.title);
}
if(panel)$("close").onclick=()=>panel.close();
if(panel)panel.onclick=e=>{if(e.target===panel && e.clientX<panel.getBoundingClientRect().left)panel.close()};
for(const button of document.querySelectorAll('[data-open]'))button.onclick=()=>openBrowser(button.dataset.open+'/');
if(panel)window.addEventListener('unhandledrejection',e=>{console.warn(e.reason?.message);flash(e.reason?.message||"Impossible de terminer cette action.")});
