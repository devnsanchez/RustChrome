// node tests/oauth-port.cjs dist/RustChrome [--stress]
// A real native host, with a simulated OAuth refusal. The authorization URL
// is inspected locally only. No browser, Google endpoint or account is used.
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const profile = randomUUID();
const provider = 'google';
const origin = 'chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/';
const clientId = '123456789-sillage-fixture.apps.googleusercontent.com';
const clientSecret = 'fixture-' + randomUUID();
let stage = 'bundle';
function check(test) {
  if (!test) throw new Error('Contrôle OAuth incorrect');
}

function deny(port, state) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1', family: 4, port, agent: false,
      path: '/?' + new URLSearchParams({ error: 'access_denied', state }),
      timeout: 3500
    }, response => {
      let output = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { output += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 400 || response.headers['cache-control'] !== 'no-store'
          || output.includes(state) || output.includes(clientSecret)) return reject(new Error());
        resolve(output);
      });
    });
    request.on('timeout', () => request.destroy(new Error()));
    request.on('error', reject);
  });
}

async function denyAuthorization(event) {
  stage = 'validation de la trame d’ouverture';
  check(event.event === 'openOAuth' && Object.keys(event).length === 2);
  const auth = new URL(event.url);
  const params = auth.searchParams;
  check(auth.origin + auth.pathname === 'https://accounts.google.com/o/oauth2/v2/auth');
  check(!auth.username && !auth.password && !auth.hash);
  check(params.get('client_id') === clientId && params.get('response_type') === 'code');
  // Google issues a refresh token for offline access. Exercise the request
  // made by the installed Rust host without authorizing a real account.
  check(params.getAll('access_type').length === 1 && params.get('access_type') === 'offline');
  check(params.get('prompt')?.split(' ').includes('consent'));
  check(params.get('code_challenge_method') === 'S256');
  check(/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge')));
  check(!['client_secret', 'code_verifier', 'code', 'access_token', 'id_token', 'refresh_token']
    .some(field => params.has(field)));
  const scopes = new Set(params.get('scope').split(' '));
  check(scopes.size === 3 && ['openid', 'email', 'https://www.googleapis.com/auth/drive.appdata']
    .every(scope => scopes.has(scope)));
  const state = params.get('state');
  check(/^[A-Za-z0-9_-]{43}$/.test(state));
  const redirect = new URL(params.get('redirect_uri'));
  check(/^http:\/\/127\.0\.0\.1:[0-9]+\/$/.test(redirect.href));
  stage = 'rejet d’un état étranger sur la boucle locale';
  const requests = process.argv[3] === '--stress' ? 30 : 1;
  for (let i = 0; i < requests; i++) {
    check((await deny(redirect.port, randomUUID())).includes('ignorée'));
  }
  stage = 'refus OAuth sur la boucle locale';
  check((await deny(redirect.port, state)).includes('refusée'));
}

async function invoke(exe, env, op, extra = {}, closePort = false) {
  stage = op;
  const child = spawn(exe, [origin], {
    cwd: env.LOCALAPPDATA, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  let bytes = Buffer.alloc(0);
  let failed = false, callback;
  const frames = [];
  const abort = () => { failed = true; child.kill(); };
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  const timer = setTimeout(abort, 15000);
  child.stdin.on('error', err => {
    // On Windows a native host can finish and close its read pipe before
    // the browser releases its write handle. Require a full valid reply below.
    if(op==='connect' && (err.code==='EPIPE'||err.code==='ECONNRESET'))return;
    stage='entrée du processus natif';abort();
  });
  child.stderr.on('data', abort);
  child.stdout.on('data', chunk => {
    try {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 4) {
        const n = bytes.readUInt32LE(0);
        check(n > 0 && n <= 1000000);
        if (bytes.length < n + 4) return;
        const text = bytes.toString('utf8', 4, n + 4);
        bytes = bytes.subarray(n + 4);
        check(!text.includes(clientSecret) && !/client_secret|code_verifier|(?:access|refresh|id)_token/i.test(text));
        const frame = JSON.parse(text);
        frames.push(frame);
        if (frame.event) {
          check(op === 'connect' && frames.length === 1 && !callback);
          if(closePort){
            stage='fermeture du port';
            child.stdin.end();
            callback=Promise.resolve();
          }else callback = denyAuthorization(frame).catch(abort);
        }else if(op==='connect'&&!closePort){
          child.stdin.end();
        }
      }
    } catch { abort(); }
  });
  const request = Buffer.from(JSON.stringify({ op, profile, provider, ...extra }));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(request.length);
  if(op==='connect')child.stdin.write(Buffer.concat([prefix, request]));
  else child.stdin.end(Buffer.concat([prefix, request]));
  try {
    const exit = await finished;
    await callback;
    if(op==='connect'&&!failed)stage=closePort?'réponse à la fermeture':'réponse au refus';
    check(!failed && exit === 0 && !bytes.length);
    check(frames.length === (op === 'connect' ? 2 : 1));
    const result = frames.at(-1);
    check(result.ok === (op !== 'connect'));
    if (op === 'connect') {
      check(callback && result.error.includes(closePort?'annul':'Connexion refusée') && result.data === undefined);
    } else {
      check(!JSON.stringify(result).includes(clientId));
    }
    return result.data;
  } finally { clearTimeout(timer); }
}

async function run() {
  check(process.platform === 'win32' && (process.argv.length === 3 ||
    (process.argv.length === 4 && process.argv[3] === '--stress')));
  const bundle = fs.realpathSync(process.argv[2]);
  const manifest = path.join(bundle, 'extension', 'manifest.json');
  if (fs.existsSync(manifest)) check(JSON.parse(fs.readFileSync(manifest, 'utf8')).version_name === '0.4.10');
  const exe = path.join(bundle, 'RustChrome.exe');
  check(fs.statSync(exe).isFile());
  const cache = path.resolve(__dirname, '..', '.cache');
  fs.mkdirSync(cache, { recursive: true });
  check(!fs.lstatSync(cache).isSymbolicLink());
  const temp = fs.mkdtempSync(path.join(cache, 'oauth-port-'));
  try {
    const env = { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' };
    for (const key of ['TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']) {
      env[key] = path.join(temp, key);
      fs.mkdirSync(env[key]);
    }
    for (const name of Object.keys(env)) {
      if (/^SILLAGE_(GOOGLE|MICROSOFT)_CLIENT_/i.test(name)) delete env[name];
    }
    const native = (op, extra) => invoke(exe, env, op, extra);
    check((await native('hello')).version === '0.4.10');
    const initial = await native('configureOAuth', { clientId, clientSecret });
    check(initial.configured && initial.customClient && !initial.connected);
    const blob = path.join(env.LOCALAPPDATA, 'Sillage', 'sillage-cloud', 'google-' + profile + '.dpapi');
    const encrypted = fs.readFileSync(blob);
    check(encrypted.length && !encrypted.includes(clientSecret) && !encrypted.includes(clientId));
    await native('connect');
    await invoke(exe,env,'connect',{},true);
    const status = await native('status');
    check(!status.connected && !status.hasKey && !status.emailVerified && !status.email && !status.binding);
    check(status.customClient && encrypted.equals(fs.readFileSync(blob)));
    check(!(await native('clearOAuth')).customClient);
    console.log('OK RustChrome 0.4.10 — demande d’accès hors ligne, PKCE, état, refus local et déconnexion vérifiés.');
  } finally {
    check(path.dirname(temp) === cache && /^oauth-port-[a-zA-Z0-9]+$/.test(path.basename(temp)));
    check(!fs.lstatSync(temp).isSymbolicLink());
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

run().catch(() => {
  // Never print native frames, URLs, credentials or profile paths on failure.
  console.error('Échec du test natif OAuth pendant ' + stage + '.');
  process.exitCode = 1;
});
