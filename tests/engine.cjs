const path=require("node:path"),{chromium}=require("../.cache/node_modules/playwright-core");
(async()=>{let b=await chromium.launchPersistentContext(path.resolve(".cache/engine-check"),{
  executablePath:path.resolve("dist/RustChrome/engine/Chrome-bin/RustChrome.exe"),headless:true,
  ignoreDefaultArgs:["--disable-extensions","--disable-default-apps","--disable-component-extensions-with-background-pages","--no-sandbox"],chromiumSandbox:true,
  args:["--load-extension="+path.resolve("extension"),"--lang=fr","--no-first-run"]
});
try{let page=b.pages()[0];await page.goto("chrome://newtab/");await page.waitForTimeout(1000);
console.log(await page.evaluate(async()=>chrome.runtime.sendNativeMessage('fr.sillage.browser',{op:'hello',profile:crypto.randomUUID()})));
console.log(page.url(),await page.title(),b.serviceWorkers().map(s=>s.url()),(await page.locator("body").innerText()).slice(0,200));
}finally{await b.close()}})().catch(e=>{console.error(e);process.exit(1)})
