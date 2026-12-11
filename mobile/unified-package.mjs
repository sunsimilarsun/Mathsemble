import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {unzipSync, zipSync} from 'fflate';
import postcss from 'postcss';
import {buildMobile} from './build.mjs';

const here = fileURLToPath(new URL('.',import.meta.url));
const root = resolve(here,'..');
const run = promisify(execFile);
const names = ['main.js','manifest.json','styles.css'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function desktopStyles(css) {
  // Anchor on the document element so body theme classes, pseudo-elements and
  // Obsidian pop-out documents all keep the original desktop selector semantics.
  const scope = ':where(html:has(> body:not(.is-mobile, .mathsemble-mobile-active)))';
  const sheet = postcss.parse(css);
  sheet.walkAtRules(rule => {
    if (!['media','container','supports','layer'].includes(rule.name))
      throw new Error('Unified CSS needs an explicit desktop scope for @' + rule.name);
  });
  sheet.walkRules(rule => {rule.selectors = rule.selectors.map(selector => scope + ' ' + selector);});
  return sheet.toString();
}

export async function buildUnified(outDir = resolve(here,'dist/unified')) {
  // Verify the tracked desktop build and all its embedded modules without
  // modifying them. Independent mobile tests can build into their own folders.
  await run(process.execPath,[join(root,'scripts/verify.mjs')]);
  const dist = resolve(outDir);
  await mkdir(dist,{recursive:true});
  const staging = await mkdtemp(join(dist,'.unified-'));
  try {
    const mobile = await buildMobile(join(staging,'android'));
    const [template,desktopJs,mobileJs,desktopCss,mobileCss,desktopManifest,mobileManifest] = await Promise.all([
      readFile(join(here,'unified-entry.cjs'),'utf8'),readFile(join(root,'main.js'),'utf8'),readFile(join(mobile,'main.js'),'utf8'),
      readFile(join(root,'styles.css'),'utf8'),readFile(join(mobile,'styles.css'),'utf8'),
      readFile(join(root,'manifest.json'),'utf8'),readFile(join(mobile,'manifest.json'),'utf8')
    ]);
    const manifest = JSON.parse(desktopManifest), android = JSON.parse(mobileManifest);
    assert.equal(manifest.id,'mathsemble');
    assert.equal(android.id,'mathsemble-mobile');
    manifest.isDesktopOnly = false;
    manifest.minAppVersion = android.minAppVersion;
    const markers = /\/\* UNIFIED_(DESKTOP|ANDROID)_BUNDLE \*\//g;
    assert.deepEqual([...template.matchAll(markers)].map(match=>match[1]),['DESKTOP','ANDROID']);
    const assets = {
      'main.js':Buffer.from(template.replace(markers,(_,platform) => platform === 'DESKTOP' ? desktopJs : mobileJs)),
      'manifest.json':Buffer.from(JSON.stringify(manifest,null,2)+'\n'),
      'styles.css':Buffer.from(desktopStyles(desktopCss)+'\n'+mobileCss)
    };
    const files = {}, entries = {};
    for (const name of names) {
      files[name] = digest(assets[name]);
      entries[manifest.id+'/'+name] = assets[name];
      await writeFile(join(staging,name),assets[name]);
    }
    const archive = zipSync(entries,{level:9,mtime:new Date(2000,0,1,0,0,0)});
    const sha256 = digest(archive);
    const filename = manifest.id+'-'+manifest.version+'-'+sha256.slice(0,12)+'.zip';
    const stagedZip = join(staging,filename);
    await writeFile(stagedZip,archive);
    const written = await readFile(stagedZip);
    assert.equal(digest(written),sha256);
    const members = [];
    const extracted = unzipSync(written,{filter:entry => {members.push(entry.name);return true;}});
    assert.deepEqual(members,Object.keys(entries));
    const rows = [[filename,sha256]];
    for (const name of names) {
      const path = manifest.id+'/'+name;
      assert.equal(digest(extracted[path]),files[name],path);
      rows.push([path,files[name]]);
    }
    const receipt = rows.map(([name,hash]) => hash+'  '+name).join('\n')+'\n';
    const stagedChecksums = stagedZip+'.sha256';
    await writeFile(stagedChecksums,receipt);
    const dir = join(dist,manifest.id), zip = join(dist,filename), checksums = zip+'.sha256';
    await mkdir(dir,{recursive:true});
    for (const name of names) await rename(join(staging,name),join(dir,name));
    await rename(stagedChecksums,checksums);
    await rename(stagedZip,zip);
    return {dir,zip,checksums,sha256,files};
  } finally {
    await rm(staging,{recursive:true,force:true,maxRetries:3});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await run(process.execPath,[join(root,'scripts/build.mjs')]);
  console.log(JSON.stringify(await buildUnified(process.argv[2]),null,2));
}
