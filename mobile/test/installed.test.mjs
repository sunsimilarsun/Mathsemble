import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {unzipSync} from 'fflate';
import {buildMobile} from '../build.mjs';
import {buildUnified} from '../unified-package.mjs';
import chromium from '../../tests/helpers/run-chromium.cjs';
import {runCases} from './obsidian-host.mjs';
import {runA4Cases} from './a4-cases.mjs';
import {runArchiveCases} from './archive-cases.mjs';
import {desktopHandoutFixture,runHandoutCases} from './handout-cases.mjs';

test('installable mobile package in a browser with only the Obsidian module', async t => {
  const dir = await mkdtemp(join(tmpdir(),'mathsemble-mobile-test-'));
  t.after(() => rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const chrome = [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    .find(file => file && existsSync(file));
  assert.ok(chrome,'Set CHROME_PATH to run the installed-package checks with real DOM and IndexedDB.');
  const extraCases = [runA4Cases,runArchiveCases].map(run => 'await (' + run.toString() + ')(suite);').join('') +
    'await (' + runHandoutCases.toString() + ')(suite,' + JSON.stringify(desktopHandoutFixture()) + ');';
  async function verifyPackage(group,bundle,manifest) {
    assert.equal(manifest.isDesktopOnly,false);
    const html = '<!doctype html><meta charset="utf-8"><body><script type="module">' +
      'const done = value => { const e = document.createElement("pre"); e.id="mwb-test-results"; e.textContent=JSON.stringify(value); document.body.append(e); };' +
      '(' + runCases.toString() + ')(async suite => {' + extraCases + '},' + JSON.stringify(manifest) + ')' +
      '.then(done, error => done([{name:"browser harness",error:String(error.stack || error)}]));</script>';
    const server = createServer((req,res) => {
      if (req.url === '/main.js') res.writeHead(200,{'Content-Type':'text/javascript'}).end(bundle);
      else if (req.url === '/') res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);
      else res.writeHead(404).end();
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    group.after(() => new Promise(resolve => server.close(resolve)));
    const rows = await chromium.runChromeDocument(chrome,null,join(dir,'profile-'+manifest.id),{
      // One browser page runs the entire 30-case installation suite.
      // Keep the individual DOM, rendering and operation deadlines unchanged.
      suiteTimeoutMs:125000,
      url:'http://127.0.0.1:' + server.address().port
    });
    for (const row of rows) await group.test(row.name,() => assert.ifError(row.error && Error(row.error)));
    assert.equal(rows.length,30);
  }
  await t.test('Android pilot installation',async group=>{
    const out=await buildMobile(join(dir,'pilot'));
    assert.deepEqual((await readdir(out)).sort(),['main.js','manifest.json','styles.css']);
    const manifest=JSON.parse(await readFile(join(out,'manifest.json'),'utf8'));
    assert.equal(manifest.id,'mathsemble-mobile');
    await verifyPackage(group,await readFile(join(out,'main.js'),'utf8'),manifest);
  });
  await t.test('unified installation ZIP on Android',async group=>{
    const {zip}=await buildUnified(join(dir,'unified'));
    const archive=unzipSync(await readFile(zip));
    const manifest=JSON.parse(new TextDecoder().decode(archive['mathsemble/manifest.json']));
    assert.equal(manifest.id,'mathsemble');
    await verifyPackage(group,new TextDecoder().decode(archive['mathsemble/main.js']),manifest);
  });
});
