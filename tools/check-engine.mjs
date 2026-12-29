import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {strict as assert} from 'node:assert';

export function verify(pin, release) {
  assert.equal(release.draft,false);
  assert.equal(release.prerelease,false);
  assert.match(pin.tag,/^v[0-9]+(?:[.][0-9]+){3}-r[0-9]+$/);
  assert.match(pin.sha256,/^[a-f0-9]{64}$/);
  assert.equal(release.tag_name,pin.tag,'Le moteur stable a changé. Réviser le moteur épinglé.');
  assert.equal(release.published_at.slice(0,10),pin.published);
  const archives=release.assets.filter(x=>x.name==='chrome.7z');
  assert.equal(archives.length,1);
  assert.equal(archives[0].digest,'sha256:'+pin.sha256,'Archive stable différente');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pin=JSON.parse(await readFile(new URL('../engine-release.json',import.meta.url)));
  const response=await fetch('https://api.github.com/repos/Hibbiki/chromium-win64/releases/latest',
    {redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error('Contrôle moteur indisponible, statut '+response.status);
  verify(pin,await response.json());
  console.log('Version stable, date et empreinte du moteur vérifiées.');
}
