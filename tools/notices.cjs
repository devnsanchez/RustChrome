const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const graph=JSON.parse(cp.execFileSync('cargo',['metadata','--locked','--format-version','1','--filter-platform',process.env.RUSTUP_TOOLCHAIN?.endsWith('-gnu')?'x86_64-pc-windows-gnu':'x86_64-pc-windows-msvc'],{maxBuffer:12*1024*1024}));
const notices=['RustChrome · Bibliothèques Rust · Windows x64','Les composants du moteur figurent sur chrome://credits/.'];
for(const p of graph.packages.filter(x=>x.source).sort((a,b)=>a.name.localeCompare(b.name))){
 const dir=path.dirname(p.manifest_path);
 const files=fs.readdirSync(dir).filter(name=>/^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(name)&&fs.statSync(path.join(dir,name)).isFile());
 notices.push('\n'+'='.repeat(78),p.name+' '+p.version+'   '+(p.license||''),p.repository||'https://crates.io/crates/'+p.name+'/'+p.version);
 for(const name of files)notices.push('\n'+name,fs.readFileSync(path.join(dir,name),'utf8'));
 if(!files.length && p.name==='winapi-x86_64-pc-windows-gnu'){
   const base=graph.packages.find(pkg=>pkg.name==='winapi'&&pkg.repository===p.repository);
   if(base){notices.push('Dépôt winapi-rs. Voir les textes de licence du paquet winapi ci-dessus.');continue}
 }
 if(!files.length)console.warn('Notice à vérifier : '+p.name);
}
fs.writeFileSync(process.argv[2],notices.join('\r\n'));
