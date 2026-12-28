// Execute inside the isolated world. Only a fixed vocabulary of text blocks
// leaves the tab. Do not retain any site HTML, styles, form values or images.
(()=>{
 const doc=document.implementation.createHTMLDocument('');
 doc.replaceChild(doc.importNode(document.documentElement,true),doc.documentElement);
 doc.querySelectorAll('input,textarea,select,button,script,style,noscript,iframe,object,embed,[contenteditable],[hidden],[aria-hidden=true]').forEach(n=>n.remove());
 const base=doc.createElement('base');base.href=location.href;doc.head.prepend(base);
 const result=new Readability(doc,{maxElemsToParse:70000,serializer:node=>node}).parse();
 if(!result)return null;
 const blocks=[];
 let size=0;
 function append(tag,text){
    text=text.trim();
    if(!text)return;
    size+=text.length;if(size>400000||blocks.length>3500)throw Error('Article trop long.');
    blocks.push([tag,text]);
 }
 for(const node of result.content.querySelectorAll('p,h1,h2,h3,h4,pre,li,blockquote,figcaption')){
    if(node.parentElement?.closest('p,h1,h2,h3,h4,pre,li,blockquote,figcaption'))continue;
    append(node.localName,node.textContent);
 }
 if(!blocks.length)append('p',result.textContent);
 const title=(result.title||document.title).slice(0,512);
 if(blocks.length>1&&blocks[0][1]===title)blocks.shift();
 return {title,byline:(result.byline||'').slice(0,300),lang:document.documentElement.lang.slice(0,32),blocks,url:location.href};
})();
