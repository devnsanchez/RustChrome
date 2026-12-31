import {safeUrl} from './ui.js';

// The home page and the toolbar use the same local choice. No suggestions,
// network activity or write to the profile while resolving a destination.
export const defaultEngine='Google';
export const providers=Object.freeze({
 Google:'https://www.google.com/search?q=',
 Bing:'https://www.bing.com/search?q=',
 DuckDuckGo:'https://duckduckgo.com/?q=',
 Qwant:'https://www.qwant.com/?q=',
 Ecosia:'https://www.ecosia.org/search?q=',
 Brave:'https://search.brave.com/search?q='
});

export function destination(raw,engine=defaultEngine){
 const term=raw.trim();
 if(!term||/[\x00-\x1f\x7f]/.test(term))return null;
 const url=safeUrl(term);
 if(url)return url;
 // Never turn rejected links, credentials, or local paths into a web search.
 if(/^(?:[\\/]|\.{1,2}[\\/])/.test(term)||/^[^\s/?#]+@/.test(term))return null;
 if(!/\s/.test(term)&&/^(?:[^:\/]+\.[^:\/.]+|localhost|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(term)){
   const loopback=/^(?:localhost|127(?:\.\d+){1,3}|\[::1\])(?=[:/?#]|$)/i.test(term);
   return safeUrl((loopback?'http':'https')+'://'+term);
 }
 if(/^[a-z][a-z\d+.-]*:/i.test(term)||typeof engine!=='string'||!Object.hasOwn(providers,engine))return null;
 return providers[engine]+encodeURIComponent(term);
}
