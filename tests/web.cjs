// Public HTTPS smoke test. Never uses the Windows user's existing browser profile.
const {chromium}=require('../.cache/node_modules/playwright-core');
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]||"dist/RustChrome");
async function run(){
 const ctx=await chromium.launchPersistentContext(path.resolve(".cache/web-"+Date.now()),{
  executablePath:path.join(root,'engine/Chrome-bin/RustChrome.exe'),headless:true,
  ignoreDefaultArgs:["--disable-extensions","--disable-default-apps","--disable-component-extensions-with-background-pages","--no-sandbox"],chromiumSandbox:true,
  args:["--load-extension="+path.join(root,"extension"),"--lang=fr","--no-first-run"],acceptDownloads:true
 });
 const server=http.createServer((req,res)=>{
   if(req.url==='/test.txt'){res.setHeader("Content-disposition",'attachment; filename="Sillage-test.txt"');res.end("Sillage QA");return}
   res.setHeader("Content-Type","text/html");res.end('<title>QA</title><a href="/test.txt">Test</a>');
 });
 try{
   await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
   const page=ctx.pages()[0],url='http://127.0.0.1:'+server.address().port;
   await page.goto(url);const download=page.waitForEvent('download',{timeout:4000});
   await page.click("a");const item=await download;
   assert.equal(fs.readFileSync(await item.path(),'utf8'),'Sillage QA');console.log("Téléchargement identique.");
   const pdf=await page.pdf({format:'A4'});assert.equal(pdf.subarray(0,4).toString(),'%PDF');console.log("Impression PDF de "+pdf.length+' octets.');
   await page.goto("chrome://newtab/");await page.locator('#query').waitFor();
   for(const v of ['https://membre:exemple@example.com/','file:///C:/test.txt','javascript:alert(1)']){
     await page.fill('#query',v);await page.press('#query','Enter');await page.locator('#toast').waitFor({timeout:2000});assert.ok(page.url().startsWith("chrome-extension://"));
   }
   console.log("Adresses refusées sans recherche.");
   const cdp=await ctx.newCDPSession(page);
   const normal=(await cdp.send('Target.getTargetInfo')).targetInfo;
   await page.evaluate(async()=>{await chrome.windows.create({incognito:true,url:'about:blank'})});
   await page.waitForTimeout(500);
   const after=await cdp.send('Target.getTargets');
   const privateTab=after.targetInfos.find(t=>t.type==='page' && t.url==='about:blank' && t.browserContextId!==normal.browserContextId);
   console.log("Fenêtre privée vérifiée dans un contexte distinct",!!privateTab);if(!privateTab)process.exitCode=2;
   for(const dest of ['https://example.com/','https://www.rust-lang.org/fr/','https://chromewebstore.google.com/']){
     try{
       const p=await ctx.newPage();const reply=await p.goto(dest,{waitUntil:'domcontentloaded',timeout:12000});
       console.log(dest,reply.status(),await p.title());if(reply.status()!==200)process.exitCode=2;await p.close();
     }catch(e){console.log(dest,String(e).slice(0,130));process.exitCode=2}
   }
 } finally {server.close();await ctx.close()}
}
run().catch(e=>{console.error(e);process.exit(1)})
