// Node 24. Extraire la racine de l'archive WebKit/Speedometer release/3.1 dans
// .cache/speedometer31/site (index.html et resources/). Aucun navigateur lancé.
// https://github.com/WebKit/Speedometer/tree/1386415be8fef2f6b6bbdbe1828872471c5d802a
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const site = path.resolve(__dirname, '../.cache/speedometer31/site');
const mime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.mjs':'text/javascript',
  '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.json':'application/json',
  '.csv':'text/csv', '.tsv':'text/tab-separated-values', '.txt':'text/plain'
};

// Ajout en mémoire à la seule page d'entrée. Pas de minuterie ni d'interception
// des mesures. Speedometer crée son export JSON avant d'afficher le résumé.
function reportOnSummary(endpoint) {
  let visible = !document.hidden;
  document.addEventListener('visibilitychange', () => { if (document.hidden) visible = false });
  window.addEventListener('hashchange', async function onSummary() {
    if (location.hash !== '#summary') return;
    window.removeEventListener('hashchange', onSummary);
    const report = {width:innerWidth, height:innerHeight, visible, focused:document.hasFocus(),
      adguard:!!document.querySelector('script[src*="local.adguard.org"]'),
      suites:window.benchmarkClient?.suitesCount};
    try {
      if (!document.querySelector('#summary.valid')) throw Error('Score Speedometer invalide');
      const link = document.querySelector('#download-classic-json');
      const values = await (await fetch(link.href)).json();
      report.iterations = values.map(v => v.score);
      report.score = Number(document.querySelector('#result-number').textContent);
      report.confidence = Number(document.querySelector('#confidence-number').textContent.replace('±', '').trim());
    } catch (error) {
      report.error = error.message;
    }
    await fetch(endpoint, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(report)});
  });
}

module.exports = async function serveSpeedometer() {
  const endpoint = '/result/' + randomUUID();
  const script = '<script>(' + reportOnSummary.toString() + ')(' + JSON.stringify(endpoint) + ')</script>';
  const home = fs.readFileSync(path.join(site, 'index.html'), 'utf8').replace('</body>', script + '</body>');
  // Ne servir que les fichiers présents dans les ressources officielles.
  const files = new Map();
  const assets = path.join(site, 'resources');
  for (const entry of fs.readdirSync(assets, {recursive:true, withFileTypes:true})) {
    if (!entry.isFile() || !mime[path.extname(entry.name)]) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set('/' + path.relative(site, file).split(path.sep).join('/'), file);
  }
  const {promise:result, resolve, reject} = Promise.withResolvers();
  let origin;
  const server = http.createServer(async (req, res) => {
    const end = status => res.writeHead(status).end();
    if ('http://' + req.headers.host !== origin) return end(403);
    if (req.method === 'POST' && req.url === endpoint) {
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return end(403);
      try {
        let body = '';
        for await (const chunk of req.setEncoding('utf8')) {
          body += chunk;
          if (body.length > 4096) return end(413);
        }
        const data = JSON.parse(body);
        const {iterations, score, confidence, width, height, visible} = data;
        if (data.error) reject(Error(data.error));
        else if (!Array.isArray(iterations) || iterations.length !== 10 ||
            ![...iterations, score, width, height].every(x => Number.isFinite(x) && x > 0) ||
            !Number.isFinite(confidence) || confidence < 0 || typeof visible !== 'boolean')
          reject(Error('Résultats Speedometer incomplets'));
        else resolve(data);
        return end(204);
      } catch {
        return end(400);
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405);
    let url;
    try { url = decodeURIComponent(new URL(req.url, origin).pathname) }
    catch { return end(400) }
    if (url.endsWith('/')) url += 'index.html';
    if (url === '/index.html') {
      res.writeHead(200, {'Content-Type':mime['.html'], 'Cache-Control':'no-store, no-transform'});
      return res.end(home);
    }
    const file = files.get(url);
    if (!file) return end(404);
    res.setHeader('Content-Type', mime[path.extname(file)]);
    res.setHeader('Cache-Control', 'max-age=3600, no-transform');
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    url:origin + '/?startAutomatically=1', result,
    close() {
      const closed = new Promise(done => server.close(done));
      server.closeAllConnections();
      return closed;
    }
  };
};
