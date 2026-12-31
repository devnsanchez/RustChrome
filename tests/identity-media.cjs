'use strict';
// Optional Windows packaging test. FFmpeg generates two small in-memory
// fixtures. No microphone, speakers, screen input or network access.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {chromium} = require('../.cache/node_modules/playwright-core');
const cache = path.resolve(__dirname,'../.cache');
const bundle = path.resolve(process.argv[2]||'');
assert.equal(path.dirname(bundle),cache);
assert.match(path.basename(bundle),/^rc\d+-extracted$/);

function fixture(source,codec){
  return execFileSync('ffmpeg.exe',['-hide_banner','-loglevel','error','-nostdin',
    '-f','lavfi','-i',source,'-t','0.5','-threads','1',...codec,
    '-movflags','empty_moov+frag_keyframe','-f','mp4','pipe:1'],
    {windowsHide:true,timeout:30000}).toString('base64');
}

async function check(){
  const video=fixture('color=c=0x192e45:s=96x64:r=12',['-c:v','libx264','-pix_fmt','yuv420p']);
  const audio=fixture('anullsrc=r=48000:cl=stereo',['-c:a','aac']);
  for(const dir of ['engine/Chrome-bin','engine/Fjord/Chrome-bin']){
    const executablePath=path.join(bundle,dir,'RustChrome.exe');
    assert.equal(fs.realpathSync.native(executablePath),executablePath);
    const profile=fs.mkdtempSync(path.join(cache,'test-media-'));
    const context=await chromium.launchPersistentContext(profile,{
      executablePath,headless:true,offline:true,chromiumSandbox:true,
      ignoreDefaultArgs:['--no-sandbox'],args:['--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-mode','--no-first-run']
    });
    try {
      const page=context.pages()[0];
      const result=await page.evaluate(async({video,audio})=>{
        const el=document.createElement('video');
        el.muted=true;
        const finished=new Promise((resolve,reject)=>{
          el.onended=resolve;
          el.onerror=()=>reject(Error('Video decode failed'));
          setTimeout(()=>reject(Error('Decode timeout')),15000);
        });
        el.src='data:video/mp4;base64,'+video;
        await Promise.all([el.play(),finished]);
        const offline=new OfflineAudioContext(2,48000,48000);
        const samples=await offline.decodeAudioData(Uint8Array.from(atob(audio),c=>c.charCodeAt(0)).buffer);
        return {width:el.videoWidth,height:el.videoHeight,
          frames:el.getVideoPlaybackQuality().totalVideoFrames,
          channels:samples.numberOfChannels,samples:samples.length};
      },{video,audio});
      assert.equal(result.width,96);
      assert.equal(result.height,64);
      assert.ok(result.frames>=1);
      assert.equal(result.channels,2);
      assert.ok(result.samples>=22000);
      console.log(dir,'H.264 and AAC decoded',result);
    } finally {await context.close()}
  }
}
check().catch(error=>{console.error(error.message);process.exitCode=1});
