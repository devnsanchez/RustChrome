// The native process owns the PKCE verifier, callback listener and credentials.
// Keep the port open across the two native frames (launch, then result).
const targets={
 google:'https://accounts.google.com/o/oauth2/v2/auth',
 microsoft:'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize'
};
let pending;
export function cancelLogin(tabId){
 if(pending?.owner===tabId)pending.stop();
}
export function authorize(host,profile,provider,tab){
 if(pending)throw Error('Une connexion est déjà en cours.');
 if(!tab||tab.incognito||!Object.hasOwn(targets,provider))throw Error('Ouvrez une fenêtre de navigation normale.');
 return new Promise((resolve,reject)=>{
  const port=chrome.runtime.connectNative(host);
  let launch,redirect,done=false;
  async function finish(result,error){
   if(done)return;
   done=true;pending=null;
   chrome.tabs.onRemoved.removeListener(removed);
   if(error){
    try{port.postMessage({op:'cancel'})}catch{/* Already disconnected. */}
   }
   port.disconnect();
   if(error)reject(Error(error));else resolve(result);
   try{
    if(!launch)return;
    const t=await chrome.tabs.get(launch.id),url=new URL(t.url);
    // Never close a tab the user repurposed during authorization.
    if(url.origin+url.pathname!==redirect||!url.searchParams.has('state'))return;
    if(t.active)await chrome.tabs.update(tab.id,{active:true});
    await chrome.tabs.remove(t.id);
   }catch{/* The tab may already be gone. */}
  }
  function removed(id){if(id===tab.id||id===launch?.id)finish(null,'Connexion annulée.')}
  pending={owner:tab.id,stop:()=>finish(null,'Connexion annulée.')};
  chrome.tabs.onRemoved.addListener(removed);
  port.onDisconnect.addListener(()=>{
   void chrome.runtime.lastError;
   finish(null,'La liaison avec RustChrome a été interrompue.');
  });
  port.onMessage.addListener(async frame=>{
   if(done)return;
   if(frame?.event!=='openOAuth'){
    if(!frame?.ok||!launch)return finish(null,frame?.error||'Le fournisseur n’a pas confirmé votre connexion.');
    return finish(frame.data);
   }
   try{
    const url=new URL(frame.url);
    const callback=new URL(url.searchParams.get('redirect_uri'));
    if(redirect||url.username||url.password||url.hash||url.origin+url.pathname!==targets[provider]||
       callback.protocol!=='http:'||callback.hostname!==(provider==='google'?'127.0.0.1':'localhost')||
       !callback.port||callback.href!==callback.origin+'/'||url.searchParams.get('code_challenge_method')!=='S256')
       throw Error();
    redirect=callback.href;
    launch=await chrome.tabs.create({windowId:tab.windowId,url:url.href,active:true,openerTabId:tab.id});
   }catch{finish(null,'Impossible d’ouvrir l’autorisation officielle dans ce profil.')}
  });
  port.postMessage({op:'connect',profile,provider});
 });
}
