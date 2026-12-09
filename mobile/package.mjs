import {strict as assert} from 'node:assert';
import {createHash, randomUUID} from 'node:crypto';
import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {unzipSync, zipSync} from 'fflate';
import {buildMobile} from './build.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const install = await buildMobile();
const dist = dirname(install);
const assets = {};
const checksums = {};
for (const name of ['main.js','manifest.json','styles.css']) {
  const entry = 'mathsemble-mobile/' + name;
  assets[entry] = await readFile(join(install,name));
  checksums[entry] = digest(assets[entry]);
}
// ZIP stores a local wall time. Give every host the same DOS date fields.
const archive = zipSync(assets,{level:9,mtime:new Date(2000,0,1,0,0,0)});
const archiveHash = digest(archive);
const pendingZip = join(dist,'.package-' + randomUUID() + '.zip');
const pendingReceipt = pendingZip + '.txt';
try {
  await writeFile(pendingZip,archive,{flag:'wx'});
  const written = await readFile(pendingZip);
  assert.equal(digest(written),archiveHash,'ZIP was not written intact');
  const members = [];
  const contents = unzipSync(written,{filter(entry) {members.push(entry.name);return true;}});
  assert.deepEqual(members,Object.keys(assets),'Unexpected installation ZIP entries');
  for (const [name,hash] of Object.entries(checksums)) {
    assert.equal(digest(contents[name]),hash,'ZIP content differs from the build: ' + name);
  }
  const manifest = JSON.parse(new TextDecoder().decode(contents['mathsemble-mobile/manifest.json']));
  assert.equal(manifest.id,'mathsemble-mobile');
  assert.equal(manifest.isDesktopOnly,false);
  assert.match(manifest.version,/^\d+\.\d+\.\d+$/);
  const filename = manifest.id + '-' + manifest.version + '-' + archiveHash.slice(0,12) + '.zip';
  const destination = join(dist,filename);
  const receipt = destination + '.sha256';
  const rows = [[filename,archiveHash],...Object.entries(checksums)];
  await writeFile(pendingReceipt,rows.map(([name,hash]) => hash + '  ' + name).join('\n') + '\n',{flag:'wx'});
  await rename(pendingZip,destination);
  await rename(pendingReceipt,receipt);
  console.log(JSON.stringify({zip:destination,sha256:archiveHash,receipt:basename(receipt),assets:checksums},null,2));
} finally {
  await rm(pendingZip,{force:true});
  await rm(pendingReceipt,{force:true});
}
