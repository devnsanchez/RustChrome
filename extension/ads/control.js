// Only the extension worker changes the two Chromium filters. Keep the profile
// preference across upgrades, which can reset the enabled static rulesets.
const script={
  id:'youtube-ads',world:'MAIN',runAt:'document_start',allFrames:true,
  persistAcrossSessions:true,
  matches:[
    'https://youtube.com/*','https://www.youtube.com/*','https://m.youtube.com/*',
    'https://music.youtube.com/*','https://www.youtube-nocookie.com/*','https://youtube-nocookie.com/*'
  ],
  js:['ads/youtube.js'],css:['ads/youtube.css']
};
const filter={ids:[script.id]};
let pending=Promise.resolve();

async function state(){
  const [prefs,rules,scripts]=await Promise.all([
    chrome.storage.local.get('adBlock'),
    chrome.declarativeNetRequest.getEnabledRulesets(),
    chrome.scripting.getRegisteredContentScripts(filter)
  ]);
  return {adBlock:prefs.adBlock!==false,adBlockNetwork:rules.includes('ads'),adBlockYouTube:scripts.length>0};
}

export async function adBlockStatus(){
  await pending;
  return state();
}

async function apply(current,enabled){
  if(current.adBlockYouTube!==enabled){
    if(enabled)await chrome.scripting.registerContentScripts([script]);
    else await chrome.scripting.unregisterContentScripts(filter);
  }
  if(current.adBlockNetwork!==enabled){
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      enabled?{enableRulesetIds:['ads']}:{disableRulesetIds:['ads']});
  }
}

// Serialize startup, changes from the menu and changes from RustPilot.
export function configureAdBlock(value){
  const result=pending.then(async()=>{
    const before=await state();
    const enabled=value===undefined?before.adBlock:value;
    if(typeof enabled!=='boolean')throw Error('Choix du bloqueur invalide.');
    if(before.adBlock===enabled&&before.adBlockNetwork===enabled&&before.adBlockYouTube===enabled)return before;
    try{
      await apply(before,enabled);
      const actual=await state();
      if(actual.adBlockNetwork!==enabled||actual.adBlockYouTube!==enabled){
        throw Error('Le navigateur n’a pas confirmé le changement des filtres.');
      }
      if(before.adBlock!==enabled)await chrome.storage.local.set({adBlock:enabled});
      return {...actual,adBlock:enabled};
    }catch(error){
      await state().then(now=>apply(now,before.adBlock)).catch(()=>{});
      throw error;
    }
  });
  pending=result.catch(()=>{});
  return result;
}
