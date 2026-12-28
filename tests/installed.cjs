// The first upgrade keeps the installed extension path and the local Google client.
const path = require('node:path');
const programs = path.join(process.env.LOCALAPPDATA, 'Programs');
const fresh = path.join(programs, 'RustChrome');
module.exports = require('node:fs').existsSync(path.join(fresh, 'RustChrome.exe'))
  ? fresh : path.join(programs, 'Sillage');
