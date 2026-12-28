// Offline Windows smoke test. Run only the packaged engine, in headless mode,
// with an empty disposable profile. No extension, desktop or registered host.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const bundle = path.resolve(process.argv[2] || 'dist/RustChrome');
const launcher = path.join(bundle, 'RustChrome.exe');
const engine = path.join(bundle, 'engine/Chrome-bin/RustChrome.exe');
const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');

function processes(pid) {
  const command = `
    $ErrorActionPreference = 'Stop'
    $id = [int]$env:TEST_ENGINE_PID
    $root = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
    if ($root.ExecutablePath -ne $env:TEST_ENGINE) { throw 'Unexpected engine path' }
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$id"
    @($root) + @($children) | ForEach-Object {
      $kind = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
      [pscustomobject]@{ name=$_.Name; kind=$kind }
    } | ConvertTo-Json -Compress
  `;
  return JSON.parse(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 30000,
    env: { ...process.env, TEST_ENGINE_PID: String(pid), TEST_ENGINE: engine }
  }));
}

async function check() {
  assert.ok(fs.statSync(engine).isFile());
  assert.equal(fs.existsSync(path.join(path.dirname(engine), 'chrome.exe')), false);
  if (!process.argv.includes('--engine-only')) {
    assert.ok(fs.statSync(launcher).isFile());
    const manifest = JSON.parse(fs.readFileSync(path.join(bundle,'extension/manifest.json'), 'utf8'));
    assert.equal(manifest.name, 'RustChrome');
  }
  const work = fs.mkdtempSync(path.resolve('.cache/engine-test-'));
  const request = '/' + randomUUID();
  const server = http.createServer((req, res) => {
    if (req.url !== request) return res.writeHead(404).end();
    // Keep the first render in progress until Windows has enumerated the children.
    try { rows = processes(child.pid); } catch (e) { failure = e; }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>RustChrome</title><p>local-probe</p>');
  });
  let rows, child, failure;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    child = spawn(engine, [
      '--headless', '--dump-dom', '--user-data-dir=' + work, '--lang=fr',
      '--disable-extensions', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-background-mode', '--noerrdialogs',
      'http://127.0.0.1:' + server.address().port + request
    ], { windowsHide: true, timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
    let html = '', errors = '';
    child.stdout.on('data', data => html += data);
    child.stderr.on('data', data => errors += data);
    const [exit] = await once(child, 'close');
    if (failure) throw failure;
    assert.equal(exit, 0, errors.slice(-800));
    assert.match(html, /local-probe/);
    assert.ok(Array.isArray(rows) && rows.some(p => p.kind === 'renderer'), JSON.stringify(rows));
    for (const p of rows) assert.equal(p.name, 'RustChrome.exe');
    console.log(JSON.stringify(rows));
  } finally {
    server.close();
    assert.equal(path.dirname(fs.realpathSync(work)), fs.realpathSync('.cache'));
    assert.match(path.basename(work), /^engine-test-[a-zA-Z0-9]+$/);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
