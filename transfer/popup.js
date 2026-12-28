'use strict';
const tabs=document.getElementById('tabs');
const bookmarks=document.getElementById('bookmarks');
const scope=document.getElementById('scope');
const result=document.getElementById('result');
const secret=/^(code|authcode|token|accesstoken|refreshtoken|idtoken|oauthtoken|password|passwd|clientsecret|apikey|xamzsignature|xgoogsignature|authorization|signature|sig|sessionid|samlresponse|codeverifier|auth)$/i;
const authHost=/(^|\.)(accounts\.google\.com|login\.live\.com|login\.microsoftonline\.com|login\.microsoft\.com)$/i;
const authPath=/(^|\/)(oauth2?|auth|authorize|signin|sign-in|login|callback|sso|reset-password|password-reset)(\/|$)/i;
function webLink(value){
  if(typeof value!=='string'||value.length>8192||!/^https?:\/\/[^/\\\s]/i.test(value)||/[\u0000-\u001f\\\u007f]/.test(value))return null;
  try{
    const url=new URL(value);
    if(url.href.length>8192||url.username||url.password||authHost.test(url.hostname.replace(/\.$/,''))||
        authPath.test(decodeURIComponent(url.pathname)))return null;
    for(const part of [url.search,...url.hash.slice(1).split('?')]){
      for(const field of new URLSearchParams(part).keys())if(secret.test(field.replace(/[_-]/g,'')))return null;
    }
    return url.href;
  }catch{return null}
}
function label(value,fallback){
  const clean=String(value||'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
  return Array.from(clean||fallback).slice(0,256).join('');
}
async function exportLinks(kind){
  if(chrome.extension.inIncognitoContext)return;
  const isTabs=kind==='tabs',rows=[],seen=new Set();
  let omitted=0;
  function add(record,path){
    const url=webLink(record.url);
    if(!url){omitted++;return}
    const id=JSON.stringify([path,url]);
    if(seen.has(id)){omitted++;return}
    seen.add(id);
    const title=label(record.title,new URL(url).host);
    rows.push(isTabs?{title,url}:{path,title,url});
  }
  function visit(node,path){
    if(node.unmodifiable||node.folderType==='managed'){omitted++;return}
    if(node.url){add(node,path);return}
    const nested=[...path,label(node.title,'Sans titre')];
    if(nested.length>64||nested.join('/').length>2048){omitted++;return}
    for(const child of node.children??[])visit(child,nested);
  }
  result.textContent='Préparation du fichier…';
  tabs.disabled=bookmarks.disabled=scope.disabled=true;
  try{
    if(isTabs){
      const filter={windowType:'normal'};
      if(scope.value==='current')filter.currentWindow=true;
      for(const tab of await chrome.tabs.query(filter))if(!tab.incognito)add(tab,[]);
    }else{
      const [root]=await chrome.bookmarks.getTree();
      for(const child of root.children)visit(child,[]);
    }
    if(!rows.length){result.textContent='Aucun lien web compatible à exporter.';return}
    const payload={format:'sillage-transfer-1',[kind]:rows};
    const file=new Blob([JSON.stringify(payload)],{type:'application/json'});
    if(rows.length>25000||file.size>24*1024*1024){
      result.textContent='Fichier trop volumineux. Exportez une seule fenêtre ou utilisez des fichiers de favoris plus petits.';
      return;
    }
    const link=document.createElement('a');
    const url=URL.createObjectURL(file);
    try{
      link.href=url;link.download='RustChrome-'+(isTabs?'onglets':'favoris')+'-'+new Date().toISOString().slice(0,10)+'.json';
      document.body.append(link);link.click();
    }finally{
      link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }
    result.textContent='Téléchargement demandé pour '+rows.length+' lien'+(rows.length>1?'s':'')+'.'+
      (omitted?' '+omitted+' élément'+(omitted>1?'s écartés.':' écarté.'):'');
  }catch{
    result.textContent='Export impossible. Vérifiez les autorisations accordées à cette extension.';
  }finally{tabs.disabled=bookmarks.disabled=scope.disabled=false}
}
tabs.onclick=()=>exportLinks('tabs');
bookmarks.onclick=()=>exportLinks('bookmarks');
