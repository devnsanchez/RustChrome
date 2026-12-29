// Runs at document_start in the YouTube page, without extension APIs or a
// message bridge. Leave the video streams, playback status and controls alone.
(()=>{
  'use strict';
  const keys=['adPlacements','adSlots','playerAds'];
  const parse=JSON.parse,stringify=JSON.stringify;

  function player(data){
    if(!data || typeof data!=='object')return false;
    let changed=false;
    for(const key of keys){
      if(Object.hasOwn(data,key)&&Reflect.deleteProperty(data,key))changed=true;
    }
    return changed;
  }
  function clean(value){
    let changed=false;
    for(const item of Array.isArray(value)?value:[value]){
      if(!item||typeof item!=='object')continue;
      const prefetch=item.endpoint?.watchEndpoint?.unserializedPrefetchData;
      for(const data of [item,item.playerResponse,item.response?.playerResponse,prefetch?.playerResponse]){
        if(player(data))changed=true;
      }
      const sequence=item.reelWatchSequenceResponse??item;
      if(!Array.isArray(sequence.entries))continue;
      const entries=sequence.entries.filter(entry=>entry?.command?.reelWatchEndpoint?.adClientParams?.isAd!==true);
      if(entries.length!==sequence.entries.length){
        sequence.entries=entries;
        changed=true;
      }
    }
    return changed;
  }

  // The initial HTML often assigns the player data directly, before any API
  // call. Keep the original value and identity on subsequent assignments.
  const key='ytInitialPlayerResponse';
  const descriptor=Object.getOwnPropertyDescriptor(window,key);
  if(!descriptor || (descriptor.configurable && descriptor.writable)){
    let current=window[key];
    player(current);
    Object.defineProperty(window,key,{
      configurable:true,enumerable:true,
      get(){return current},
      set(value){current=value;player(value)}
    });
  }

  // Later navigations reuse the same document. Filter only known player
  // endpoints when the site reads a response, without cloning media bodies.
  function relevant(url){
    if(!url)return false;
    const {hostname,pathname}=new URL(url);
    return /(^|\.)youtube(-nocookie)?\.com$/.test(hostname)||hostname==='youtubei.googleapis.com'
      ? /^\/(?:watch|playlist|youtubei\/v1\/(?:player|get_watch|navigation\/resolve_url|reel\/reel_(?:watch_sequence|item_watch)))\/?$/.test(pathname)
      : false;
  }
  function filtered(body){
    if(typeof body!=='string'){
      clean(body);
      return body;
    }
    if(!/"(?:adPlacements|adSlots|playerAds|adClientParams)"/.test(body))return body;
    // Some responses have an anti-XSSI prefix. Leave malformed, non-JSON
    // and unchanged responses byte-for-byte intact.
    const prefix=body.match(/^\)\]\}'(?:\r?\n)*/)?.[0]??'';
    try{
      const value=parse(body.slice(prefix.length));
      if(clean(value))return prefix+stringify(value);
    }catch{}
    return body;
  }
  for(const name of ['json','text']){
    const read=Response.prototype[name];
    Response.prototype[name]=function(...args){
      const result=Reflect.apply(read,this,args);
      return relevant(this.url)?result.then(filtered):result;
    };
  }
  for(const name of ['response','responseText']){
    const proto=XMLHttpRequest.prototype;
    const property=Object.getOwnPropertyDescriptor(proto,name);
    if(!property?.configurable||!property.get)continue;
    Object.defineProperty(proto,name,{...property,get(){
      const result=property.get.call(this);
      if(this.readyState!==4 || !['','text','json'].includes(this.responseType))return result;
      return relevant(this.responseURL)?filtered(result):result;
    }});
  }
})();
