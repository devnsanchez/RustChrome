const fs=require('fs');
const out={},brands={};
for(const name of "star history download settings panels-top-left plus arrow-right chevron-down x pencil trash-2 check search circle-user-round arrow-left rotate-ccw external-link monitor lock shield-check cloud bookmark square-pen folder-open puzzle menu ellipsis square-arrow-out-up-right clock-3 user-round moon sun palette refresh-cw key-round globe arrow-up-right list-restart panel-right-open library list-checks link-2 folder-plus circle-help incognito book-open book-open-check leaf camera qr-code share-2 printer languages minus volume-x volume-2 copy wand-sparkles bookshelf link play pause square crop contrast image book-marked text-select file-text".split(" ")){
 const path='.cache/node_modules/lucide-static/icons/'+name+'.svg';
 if(fs.existsSync(path))out[name]=fs.readFileSync(path,'utf8').replace(/^[\s\S]*?<svg[^>]*>/,'').replace('</svg>','').trim()
}
for(const name of "youtube gmail wikipedia twitch github discord reddit google duckduckgo qwant brave ecosia googlemaps netflix spotify".split(" ")){
 const path='.cache/node_modules/simple-icons/icons/'+name+'.svg';
 if(fs.existsSync(path))brands[name]=fs.readFileSync(path,'utf8').match(/<path[^>]+>/g).join('');
}
// Keep the initial icon set limited to the home page and search controls.
const required=new Set(['plus','chevron-down','ellipsis','check','search']);
for(const match of fs.readFileSync('extension/index.html','utf8').matchAll(/data-icon="([^"]+)"/g))required.add(match[1]);
for(const key of required)if(!out[key])throw Error('Missing home icon '+key);
const home={},tools={};
for(const [name,value] of Object.entries(out))(required.has(name)?home:tools)[name]=value;
const header='// Lucide (ISC) and Simple Icons (CC0), see licenses.\n';
fs.writeFileSync('extension/glyphs.js',header+'export const glyphs='+JSON.stringify(home)+';\nexport const brands='+JSON.stringify(brands)+';');
fs.writeFileSync('extension/tools-glyphs.js',header+'import {glyphs} from "./glyphs.js";\nObject.assign(glyphs,'+JSON.stringify(tools)+');\n');
fs.mkdirSync("extension/licenses",{recursive:true});
fs.copyFileSync('.cache/node_modules/lucide-static/LICENSE','extension/licenses/lucide.txt');
fs.copyFileSync('.cache/node_modules/simple-icons/LICENSE.md','extension/licenses/simple-icons.txt');
fs.copyFileSync('.cache/node_modules/simple-icons/DISCLAIMER.md','extension/licenses/brands.md');
