'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Report the failure without copying personal paths into release logs.
function check(bytes) {
  const normalize = value => value.replaceAll('\\', '/').toLowerCase();
  const roots = [process.env.USERPROFILE, process.env.CARGO_HOME, process.env.RUSTUP_HOME,
    path.resolve(__dirname, '..')].filter(p => p && path.isAbsolute(p)).map(normalize);
  for (const text of [bytes.toString('utf8'), bytes.toString('utf16le'),
    bytes.subarray(1).toString('utf16le')]) {
    const data = normalize(text);
    if (roots.some(root => data.includes(root)) ||
        /[a-z]:\/users\/[^/\x00-\x1f]+\/|\/\.cargo\/registry\/|\/documents\/chatgpt\//.test(data)) {
      throw new Error('Local build path detected. Rebuild before distribution.');
    }
  }
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file || !fs.statSync(file).isFile()) throw new Error('Expected a release executable.');
  check(fs.readFileSync(file));
}
module.exports = check;
