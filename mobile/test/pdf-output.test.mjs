import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {parseAst} from 'rollup/parseAst';
import chromium from '../../tests/helpers/run-chromium.cjs';
import mathjax from '../../tests/helpers/mathjax-fixture.cjs';

const read = path => readFile(new URL(path,import.meta.url),'utf8');
const embed = (module, names) => '(() => {\n' +
  module.replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'') +
  '\nreturn {' + names.join(',') + '};\n})()';

test('Android A4 PDF retains MathJax 4 font mappings and inline media', async () => {
  const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    .find(path => path && existsSync(path));
  assert.ok(chrome,'Set CHROME_PATH to run the Android PDF checks.');
  const [source, offlineSource, rasterSource, writerSource] = await Promise.all([
    read('../../src/plugin.js'), read('../offline-html.mjs'), read('../pdf-page-images.mjs'), read('../pdf-writer.mjs')
  ]);
  const helpers = new Set(['mwbBeforeDeadline','mwbRenderAbortError','mwbThrowIfRenderAborted']);
  const timing = parseAst(source).body.filter(node => node.type === 'FunctionDeclaration' && helpers.has(node.id.name))
    .map(node => source.slice(node.start,node.end)).join('\n');
  const script = `${timing}
    const {serializeOfflineHtml}=${embed(offlineSource,['serializeOfflineHtml'])};
    const {renderPdfPageImages}=${embed(rasterSource,['renderPdfPageImages'])};
    const {writeRasterA4Pdf}=${embed(writerSource,['writeRasterA4Pdf'])};
    (${browserCase.toString()})();`;
  const profile = await mkdtemp(join(tmpdir(),'mwb-mobile-pdf-'));
  const fixture = await mathjax.createMathJaxFixture();
  try {
    fixture.setHtml('<!doctype html><meta charset="utf-8"><body>' + fixture.bootstrap +
      '<script>' + script.replace(/<\/script/gi,'<\\/script') + '</script>');
    const result = await chromium.runChromeDocument(chrome,null,profile,{url:fixture.url});
    assert.ifError(result.error && Error(result.error));
    assert.deepEqual(result.editions, [{name:'student',pages:2},{name:'teacher',pages:2}]);
    assert.equal(result.abort,'AbortError');
    assert.equal(result.invalidImageRejected,true);
    assert.equal(result.remainingFrames,0);
    fixture.assertAssets();
  } finally {
    await fixture.close();
    await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

async function browserCase() {
  const result = {editions:[]};
  function check(value,message) { if(!value) throw new Error(message); }
  const css = '.mwb-paper{box-sizing:border-box;width:210mm;height:297mm;padding:16mm;position:relative;font:21pt sans-serif}' +
    '.figures{display:flex;gap:24px}.figures>*{width:56px;height:56px}.answer{background:#db2777;color:white}' +
    '.math{color:#7025bd}.page-number{position:absolute;bottom:8mm;left:48%}';
  const pngCanvas = document.createElement('canvas');
  pngCanvas.width = pngCanvas.height = 10;
  const pngPaint = pngCanvas.getContext('2d');
  pngPaint.fillStyle = '#22c55e'; pngPaint.fillRect(0,0,10,10);
  const png = pngCanvas.toDataURL();
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svg = 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="${svgNamespace}" viewBox="0 0 10 10"><path fill="#f97316" d="M0 0H10V10H0Z"/></svg>`);
  const defs = document.createElementNS(svgNamespace,'svg');
  defs.setAttribute('width','0'); defs.setAttribute('height','0');
  defs.innerHTML = '<defs><path id="MJX-TEST" d="M0 0H10V10H0Z"/></defs>';
  document.body.append(defs);

  try {
    await MathJax.startup.promise;
    const formula = await MathJax.tex2chtmlPromise('\\int_0^1 x^2 \\, dx = \\frac13');
    document.head.append(MathJax.chtmlStylesheet());
    let sampleHtml;
    for (const name of ['student','teacher']) {
      const root = document.createElement('main');
      root.className = 'mwb-export-doc';
      for (const number of [1,2]) {
        const page = document.createElement('section');
        page.className = 'mwb-paper';
        page.innerHTML = `<div class="mwb-paper-body"><h2>初中数学 · 计算定积分</h2><div class="math"></div>
           <div class="figures"><img src="${png}"><img src="${svg}"><svg viewBox="0 0 10 10" fill="#2563eb"><path d="M0 0H10V10H0Z"/></svg>
           <mjx-container><svg width="56" height="56" viewBox="0 0 10 10" fill="#0891b2"><use href="#MJX-TEST"/></svg></mjx-container></div>
           ${name === 'teacher' ? '<p class="answer">教师答案</p>' : '<p>学生答题区</p>'}</div>
           <footer class="page-number">${number} / 2</footer>`;
        page.querySelector('.math').append(formula.cloneNode(true));
        root.append(page);
      }
      document.body.append(root);
      await document.fonts.ready;
      const html = await serializeOfflineHtml(root,{title:'初中数学',css});
      sampleHtml = html;
      root.remove();
      for (const variant of ['N','LO']) {
        const fontRule = new RegExp('\\.TEX-' + variant + '\\s*\\{[^}]*font-family:[^}]*MJX-TEX-' + variant);
        check(fontRule.test(html),'Missing MathJax font-mapping rule for TEX-' + variant);
      }
      check(html.includes('data:font/') && html.includes('id="MJX-TEST"'),'Portable formula assets missing');
      let pages = 0;
      async function* verifyImages() {
        for await (const page of renderPdfPageImages(html,{expectedPages:2})) {
          check(page.width === 1488 && page.height === 2105,'Wrong 180 DPI A4 raster size');
          const bitmap = await createImageBitmap(new Blob([page.bytes],{type:'image/jpeg'}));
          const sample = document.createElement('canvas'); sample.width = 200; sample.height = 283;
          const paint = sample.getContext('2d'); paint.drawImage(bitmap,0,0,200,283); bitmap.close();
          const pixels = paint.getImageData(0,0,200,283).data;
          const count = {green:0,orange:0,blue:0,cyan:0,answer:0,math:0};
          for (let i=0;i<pixels.length;i+=4) {
            const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
            if (g>135 && g-r>65 && g-b>55) count.green++;
            if (r>210 && g>90 && g<165 && b<75) count.orange++;
            if (b>160 && r<90 && g<125) count.blue++;
            if (r<75 && g>100 && b>140 && b-g<70) count.cyan++;
            if (r>170 && g<85 && b>70 && b<170) count.answer++;
            if (r>80 && r-g>30 && b-g>75 && b-r>30) count.math++;
          }
          for (const key of ['green','orange','blue','cyan','math']) check(count[key]>3,'Missing page pixels for ' + key);
          check(name === 'teacher' ? count.answer>50 : count.answer===0,'Wrong edition marker in raster');
          pages++;
          yield page;
        }
      }
      const pdf = await writeRasterA4Pdf(verifyImages(),{expectedPages:2,title:'初中数学'});
      const raw = new TextDecoder().decode(pdf);
      check(raw.startsWith('%PDF-1.4') && raw.includes('/MediaBox [0 0 595.275591 841.889764]') &&
        raw.includes('/Count 2 ') && raw.endsWith('%%EOF\n'),'Incorrect PDF document structure');
      result.editions.push({name,pages});
    }

    const bad = `<!doctype html><html><head><style>${css}</style></head><body>
      <main class="mwb-export-doc"><section class="mwb-paper"><div class="mwb-paper-body"><img src="data:image/png;base64,YWJj"></div></section></main></body></html>`;
    try { await writeRasterA4Pdf(renderPdfPageImages(bad)); }
    catch (error) { result.invalidImageRejected = /第 1 页无法生成 PDF/.test(error.message); }
    const controller = new AbortController();
    const interrupted = renderPdfPageImages(sampleHtml,{signal:controller.signal,expectedPages:2});
    check((await interrupted.next()).value.pageNumber===1,'First page was not ready before cancellation');
    controller.abort();
    try { await interrupted.next(); }
    catch (error) { result.abort = error.name; }
    result.remainingFrames = document.querySelectorAll('iframe').length;
  } catch(error) {
    result.error = String(error.stack || error);
  }
  const output = document.createElement('pre');
  output.id = 'mwb-test-results'; output.textContent = JSON.stringify(result);
  document.body.append(output);
}
