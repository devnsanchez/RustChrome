// node tests/compat.cjs [dist/RustChrome]
// Chromium seul, profil temporaire Playwright, sans extension RustChrome,
// microphone réel, caméra réelle, compte ou licence de diffusion.
const {chromium} = require('../.cache/node_modules/playwright-core');
const {createCanvas, loadImage} = require('../.cache/node_modules/@napi-rs/canvas');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {once} = require('node:events');
const root = path.resolve(process.argv[2] || '.');
const executablePath = path.join(root, 'engine/Chrome-bin/RustChrome.exe');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function icon(size) {
  const canvas = createCanvas(size, size), ctx = canvas.getContext('2d');
  ctx.fillStyle = '#086558';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#edffec';
  ctx.fillRect(size / 4, size / 4, size / 2, size / 2);
  return canvas.toBuffer('image/png');
}

function fixture() {
  const manifest = {
    name: 'RustChrome • Test hors ligne', short_name: 'Test local', id: '/pwa/',
    scope: '/pwa/', start_url: '/pwa/index.html', display: 'standalone',
    theme_color: '#086558', background_color: '#edffec',
    icons: [192, 512].map(size => ({src: size + '.png', sizes: size + 'x' + size, type: 'image/png'})),
  };
  const worker = [
    'self.addEventListener("install", e=>e.waitUntil(self.skipWaiting()));',
    'self.addEventListener("activate", e=>e.waitUntil(self.clients.claim()));',
    'self.addEventListener("fetch", e=>e.respondWith(caches.match(e.request).then(hit=>hit || fetch(e.request))));',
  ].join('\n');
  const pages = new Map([
    ['/', ['text/html', '<!doctype html><meta charset=utf-8><title>RustChrome QA</title><p>Essai local</p>']],
    ['/pwa/index.html', ['text/html', '<!doctype html><meta charset=utf-8><title>RustChrome hors ligne</title>' +
      '<link rel="manifest" href="manifest.webmanifest"><h1>Disponible hors ligne</h1>']],
    ['/pwa/manifest.webmanifest', ['application/manifest+json', JSON.stringify(manifest)]],
    ['/pwa/192.png', ['image/png', icon(192)]],
    ['/pwa/512.png', ['image/png', icon(512)]],
    ['/pwa/sw.js', ['text/javascript', worker]],
    ['/print', ['text/html', '<!doctype html><meta charset=utf-8><title>Impression</title>' +
      '<style>body{margin:50px}div{width:320px;height:120px;background:#d637a8;print-color-adjust:exact}</style>' +
      '<h1>RustChrome PDF</h1><div></div><p>Vérification du rendu du document.</p>']],
  ]);
  const server = http.createServer((req, res) => {
    const item = pages.get(req.url);
    if (!item) { res.writeHead(404); res.end(); return; }
    const [mime, body] = item;
    res.setHeader('Cache-Control', 'no-transform');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:");
    res.setHeader('Content-Type', mime + (mime.startsWith('text/') ? '; charset=utf-8' : ''));
    if (mime === 'application/pdf') res.setHeader('Content-Disposition', 'inline; filename="RustChrome.pdf"');
    res.end(body);
  });
  return {server, pages};
}

async function codecs(page) {
  const matrix = await page.evaluate(async () => {
    const formats = {
      vp8: 'video/webm; codecs="vp8"', vp9: 'video/webm; codecs="vp9"',
      opus: 'audio/webm; codecs="opus"', av1: 'video/mp4; codecs="av01.0.05M.08"',
      avc: 'video/mp4; codecs="avc1.42E01E"', aac: 'audio/mp4; codecs="mp4a.40.2"',
      hevc: 'video/mp4; codecs="hvc1.1.6.L93.B0"', mp3: 'audio/mpeg', flac: 'audio/flac',
    };
    const video = document.createElement('video');
    const support = Object.fromEntries(Object.entries(formats).map(([name, mime]) => [
      name, {lecture: video.canPlayType(mime) || 'non', MediaSource: MediaSource.isTypeSupported(mime)},
    ]));
    const eme = async system => {
      if (!navigator.requestMediaKeySystemAccess) return 'API absente';
      // Interroger la disponibilité sans créer de session, sans serveur de
      // licences et sans déchiffrer ou lire de média protégé.
      const request = navigator.requestMediaKeySystemAccess(system, ['vp8', 'avc'].map(key => ({
        initDataTypes: [key === 'vp8' ? 'webm' : 'cenc'],
        videoCapabilities: [{contentType: formats[key]}],
        distinctiveIdentifier: 'not-allowed', persistentState: 'not-allowed', sessionTypes: ['temporary'],
      }))).then(access => access.keySystem, error => error.name);
      return Promise.race([request, new Promise(resolve => setTimeout(() => resolve('délai dépassé'), 6000))]);
    };
    const [clearKey, widevine] = await Promise.all([eme('org.w3.clearkey'), eme('com.widevine.alpha')]);
    return {support, clearKey, widevine};
  });
  console.table(matrix.support);
  console.log('EME • disponibilité déclarée, sans licence ni lecture protégée', matrix.clearKey, matrix.widevine);
  assert.notEqual(matrix.support.opus.lecture, 'non');
  assert.notEqual(matrix.support.vp8.lecture, 'non');
}

async function rtc(page) {
  const result = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
    const sender = new RTCPeerConnection({iceServers: []});
    const receiver = new RTCPeerConnection({iceServers: []});
    const remote = new MediaStream();
    const channel = sender.createDataChannel('sillage-local');
    const until = async (probe, ms, reason) => {
      const deadline = performance.now() + ms;
      while (!await probe()) {
        if (performance.now() > deadline) throw Error(reason);
        await new Promise(resolve => setTimeout(resolve, 80));
      }
    };
    const player = document.createElement('video');
    player.muted = true;
    player.autoplay = true;
    player.playsInline = true;
    document.body.append(player);
    let url;
    try {
      let echo = false;
      receiver.ontrack = event => remote.addTrack(event.track);
      receiver.ondatachannel = event => {
        const peer = event.channel;
        peer.onmessage = event => peer.send(event.data);
      };
      channel.onmessage = event => { echo = event.data === 'RustChrome'; };
      channel.onopen = () => channel.send('RustChrome');
      stream.getTracks().forEach(track => sender.addTrack(track, stream));
      for (const [a, b] of [[sender, receiver], [receiver, sender]]) {
        await a.setLocalDescription();
        await until(() => a.iceGatheringState === 'complete', 5000, 'Collecte ICE incomplète');
        await b.setRemoteDescription(a.localDescription);
      }
      let audio, video;
      await until(async () => {
        const stats = [...(await receiver.getStats()).values()].filter(s => s.type === 'inbound-rtp');
        audio = stats.find(s => s.kind === 'audio');
        video = stats.find(s => s.kind === 'video');
        return echo && audio?.bytesReceived > 0 && video?.framesDecoded > 0;
      }, 12000, 'Absence de paquets audio, de trames vidéo ou de retour du canal de données');
      player.srcObject = remote;
      await until(() => player.videoWidth && player.currentTime > 0, 5000, 'Rendu WebRTC sans image');
      player.srcObject = null;
      const clips = {};
      for (const mimeType of ['video/webm;codecs=vp8,opus', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2']) {
        if (!MediaRecorder.isTypeSupported(mimeType)) {
          if (mimeType.startsWith('video/webm')) throw Error('Enregistrement WebM indisponible');
          clips[mimeType] = 'Encodeur absent, pas de test de relecture';
          continue;
        }
        const chunks = [];
        const recorder = new MediaRecorder(stream, {mimeType});
        recorder.ondataavailable = event => chunks.push(event.data);
        recorder.start();
        await new Promise(resolve => setTimeout(resolve, 1000));
        recorder.stop();
        await until(() => chunks.length && chunks[0].size, 5000, 'Enregistrement vide • ' + mimeType);
        const blob = new Blob(chunks, {type: mimeType.split(';')[0]});
        url = URL.createObjectURL(blob);
        player.src = url;
        await until(() => player.readyState >= 2 && player.videoWidth && player.currentTime > 0.1 &&
          player.webkitAudioDecodedByteCount > 0 && player.webkitVideoDecodedByteCount > 0,
          5000, 'Décodage audio ou vidéo impossible • ' + mimeType);
        clips[mimeType] = {octets: blob.size, audioDécodé: player.webkitAudioDecodedByteCount,
          vidéoDécodée: player.webkitVideoDecodedByteCount};
        player.pause();
        player.removeAttribute('src');
        player.load();
        URL.revokeObjectURL(url);
        url = null;
      }
      return {audio: audio.bytesReceived, video: video.framesDecoded, echo, clips};
    } finally {
      if (url) URL.revokeObjectURL(url);
      player.remove();
      channel.close();
      sender.close();
      receiver.close();
      for (const track of [...stream.getTracks(), ...remote.getTracks()]) track.stop();
    }
  });
  console.log('WebRTC local • octets audio reçus, trames décodées, aller-retour et clips relus', result);
}

async function offline(page, context, origin) {
  const url = origin + '/pwa/index.html';
  await page.goto(url);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('./sw.js');
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  // La page propose la lecture hors ligne après activation du service worker.
  const cached = await page.evaluate(async () => {
    const cache = await caches.open('sillage-test');
    await cache.addAll(['index.html', 'manifest.webmanifest', '192.png', '512.png']);
    return (await cache.keys()).length;
  });
  assert.equal(cached, 4);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.enable');
  const app = await cdp.send('Page.getAppManifest');
  assert.equal(app.url, origin + '/pwa/manifest.webmanifest');
  assert.equal(JSON.parse(app.data).start_url, '/pwa/index.html');
  const {installabilityErrors} = await cdp.send('Page.getInstallabilityErrors');
  console.log('PWA • contrôle de compatibilité pour l’installation, sans installer', installabilityErrors);
  assert.deepEqual(installabilityErrors, []);
  await cdp.detach();
  await context.setOffline(true);
  try {
    const response = await page.reload({waitUntil:'domcontentloaded'});
    assert.ok(response.fromServiceWorker());
    assert.equal(await page.locator('h1').innerText(), 'Disponible hors ligne');
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.equal(await page.evaluate(() => fetch('/absent').then(() => true, () => false)), false);
    console.log('PWA • page servie par le service worker hors connexion, requête non mise en cache refusée.');
  } finally { await context.setOffline(false); }
}

async function pdf(page, origin, pages) {
  await page.goto(origin + '/print');
  const bytes = await page.pdf({printBackground: true, format:'A4'});
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  pages.set('/document.pdf', ['application/pdf', bytes]);
  // Effacer la page source avant le contrôle des pixels propres au document.
  await page.goto('about:blank');
  const response = await page.goto(origin + '/document.pdf', {waitUntil:'commit'});
  assert.equal(response.headers()['content-type'], 'application/pdf');
  let pixels = 0;
  for (let retry = 0; retry < 24 && pixels < 500; retry++) {
    await pause(250);
    const image = await loadImage(await page.screenshot());
    const ctx = createCanvas(image.width, image.height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
    pixels = 0;
    for (let i=0; i<rgba.length; i+=4) {
      if (Math.abs(rgba[i]-214)<9 && Math.abs(rgba[i+1]-55)<9 && Math.abs(rgba[i+2]-168)<9) pixels++;
    }
  }
  assert.ok(pixels >= 500, 'Le repère imprimé ne figure pas dans le rendu PDF du navigateur.');
  console.log('PDF • impression et rendu dans la visionneuse intégrée', {octets:bytes.length,pixels});
}

async function run() {
  assert.ok(fs.existsSync(executablePath), 'Moteur absent dans le dossier spécifié.');
  const {server, pages} = fixture();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let context;
  try {
    context = await chromium.launchPersistentContext('', {
      executablePath, headless: true, chromiumSandbox: true, viewport: {width: 1240, height: 850},
      ignoreDefaultArgs: ['--no-sandbox'],
      args: ['--lang=fr', '--no-first-run', '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream', '--mute-audio', '--disable-background-networking'],
    });
    console.log('RustChrome', context.browser().version(), '• profil temporaire, médias simulés');
    await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    context.setDefaultTimeout(9000);
    for (const [name, check] of [
      ['Formats et EME', p => codecs(p)],
      ['WebRTC et MediaRecorder', p => rtc(p)],
      ['PWA', p => offline(p, context, origin)],
      ['PDF', p => pdf(p, origin, pages)],
    ]) {
      const page = await context.newPage();
      let timer;
      try {
        await page.goto(origin);
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Délai de contrôle dépassé')), 40000);
        });
        await Promise.race([check(page), timeout]);
      } catch (error) {
        console.error(name, error.message);
        process.exitCode = 1;
      } finally {
        clearTimeout(timer);
        await page.close();
      }
    }
  } finally {
    await context?.close();
    server.close();
    server.closeAllConnections();
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
