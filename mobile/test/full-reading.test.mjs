import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {unzipSync} from 'fflate';
import {buildMobile} from '../build.mjs';
import {buildUnified} from '../unified-package.mjs';
import chromium from '../../tests/helpers/run-chromium.cjs';
import {runCases} from './obsidian-host.mjs';

async function readingOnly({run,ok,until}) {
  let renders=0;
  await run('Android reading action uses one projected source and scales after measuring', {
    reading:true,renderMarkdown:async(_app,source,root)=>{
      renders++;
      ok(Math.abs(root.getBoundingClientRect().width-178*96/25.4)<0.25,'phone width leaked into layout');
      ok(source.includes('[!answer]+') && !source.includes('OMIT') &&
        source.includes('mwb-teacher-fill-slot') && source.includes('mwb-answer-revealed'),'wrong visible source');
      root.innerHTML='<p>题干</p>'.repeat(160)+'<div class="callout" data-callout="answer">'+
        '<div class="callout-title">答案</div><div class="callout-content"><p>保留</p></div></div>';
    }
  },async h=>{
    const mount=h.reader.containerEl;
    mount.style.cssText='position:relative;width:354px;height:640px';
    document.body.appendChild(mount);
    try {
      h.reader.file=h.file('题库/全文.md','题干（!{A}）?{文字}\n\n> [!answer]- 答案\n> 保留\n\n> [!solution]- OMIT\n> OMIT');
      const action=mount.querySelector('.mwb-reading-full-toggle');
      ok(action && action.textContent==='全文渲染' && !renders && !h.reads.length,'not click-only');
      action.click();
      await until(()=>mount.querySelector('.mwb-reading-full-status')?.textContent.includes('全文已就绪'),
        'continuous mobile reading did not settle',6000);
      const root=mount.querySelector('.mwb-reading-full-flow');
      const status=mount.querySelector('.mwb-reading-full-status');
      ok(status.textContent.includes('161 块') && renders===1 && root?.textContent.includes('保留'),'missing mobile blocks');
      ok(root.getBoundingClientRect().width<354 && Math.abs(parseFloat(getComputedStyle(root).width)-178*96/25.4)<0.25,
         'Android visual scaling changed the intrinsic width');
      ok(!mount.querySelector('.mwb-paper,.mwb-answer-space,.mwb-paper-footer'),'mobile touched a paginated path');
      action.click();
      ok(!mount.querySelector('.mwb-reading-full') && !mount.querySelector('.markdown-preview-view').inert,'close cleanup');
      h.instance.unload();
      ok(!mount.querySelector('.mwb-reading-full-toggle'),'action was not removed');
    } finally {mount.remove();}
  });
}

test('continuous reader in both Android bundles, simulated host only',async t=>{
  const chrome=[process.env.CHROME_PATH,'/usr/bin/chromium','/usr/bin/google-chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    .find(x=>x&&existsSync(x));
  if(!chrome){if(process.env.CI)throw Error('Chrome required in CI');t.skip('Set CHROME_PATH');return;}
  const dir=await mkdtemp(join(tmpdir(),'mathsemble-android-reading-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const standalone=await buildMobile(join(dir,'pilot'));
  const {zip}=await buildUnified(join(dir,'unified'));
  const files=unzipSync(await readFile(zip));
  for(const [name,read] of [['pilot',file=>readFile(join(standalone,file))],
    ['unified',file=>Buffer.from(files['mathsemble/'+file])]]) await t.test(name,async group=>{
    const manifest=JSON.parse(await read('manifest.json'));
    const code=await read('main.js'), css=await read('styles.css');
    const html='<!doctype html><meta charset="utf-8"><style>'+css+'</style><body class="is-mobile"><script type="module">'+
      'const done=x=>{const n=document.createElement("pre");n.id="mwb-test-results";n.textContent=JSON.stringify(x);document.body.append(n);};'+
      '('+runCases.toString()+')('+readingOnly.toString()+','+JSON.stringify(manifest)+',{onlyExtra:true})'+
      '.then(done,e=>done([{error:e.stack}]));</script>';
    const server=createServer((req,res)=>{
      if(req.url==='/main.js') res.writeHead(200,{'Content-Type':'text/javascript'}).end(code);
      else if(req.url==='/') res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);
      else res.writeHead(404).end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    group.after(()=>new Promise(resolve=>server.close(resolve)));
    const rows=await chromium.runChromeDocument(chrome,null,join(dir,'profile-'+name),
      {url:'http://127.0.0.1:'+server.address().port});
    assert.equal(rows.length,1);
    assert.ok(!rows[0].error,rows[0].error);
  });
});
