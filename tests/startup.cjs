// An isolated first launch, unmodified startup arguments apart from the
// ephemeral local test transport, the test profile and test window size.
const fs=require("fs"),path=require("path"),cp=require("child_process"),{chromium}=require("../.cache/node_modules/playwright-core");
const base=path.resolve(process.env.SILLAGE_BUNDLE||".");
const profile=path.resolve(".cache/start-"+Date.now()),delay=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 const portFile=path.join(profile,'DevToolsActivePort');
 if(fs.existsSync(portFile))fs.unlinkSync(portFile);
 const child=cp.spawn(path.join(base,"engine/Chrome-bin/RustChrome.exe"),["--user-data-dir="+profile,"--load-extension="+path.join(base,"extension"),"--no-first-run","--no-default-browser-check","--lang=fr","--class=RustChrome","--disable-background-mode","--process-per-site","--renderer-process-limit=4","--window-size=1280,790","--remote-debugging-port=0",...process.argv.slice(2)],{windowsHide:true,stdio:'ignore'});
 let b;
 try{
   const proof=path.join(profile,"DevToolsActivePort");
   for(let j=0;j<90&&!fs.existsSync(proof);j++)await delay(100);
   const endpoint=fs.readFileSync(proof,'utf8').split('\n');
   b=await chromium.connectOverCDP("ws://127.0.0.1:"+endpoint[0].trim()+endpoint[1].trim());
   await delay(2400);
   const ctx=b.contexts()[0];
   for(let p of ctx.pages())console.log('First page',p.url(),await p.title());
   for(let sw of ctx.serviceWorkers())if(sw.url().includes('gdgfboee'))console.log('RustChrome sees',await sw.evaluate(async()=>{return (await chrome.tabs.query({})).map(({id,url,pendingUrl,status})=>({id,url,pendingUrl,status}))}));
   if(!ctx.pages().some(p=>p.url().includes('gdgfboee')))process.exitCode=2;
 } finally {
   if(b){const s=await b.newBrowserCDPSession();await s.send('Browser.close').catch(()=>{});await b.close()}
   else child.kill();
 }
}
run().then(()=>delay(800)).then(run).catch(e=>{console.error(e);process.exit(1)})
