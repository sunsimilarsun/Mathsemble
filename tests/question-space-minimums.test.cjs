'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {runChromeDocument} = require('./helpers/run-chromium.cjs');

test('question writing space controls, physical sheets and dual workers share one snapshot', async t => {
  const chrome = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/google-chrome', process.env.PROGRAMFILES &&
      path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe')].find(value => value && fs.existsSync(value));
  if (!chrome) {
    if (process.env.CI) throw Error('Set CHROME_PATH to an available browser');
    t.skip('Chrome unavailable'); return;
  }
  const root = path.resolve(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'src/plugin.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const stub = 'const module={exports:{}},obs={Plugin:class{},Notice:class{},Modal:class{constructor(app){this.app=app}},MarkdownRenderer:{}};function require(n){return n==="obsidian"?obs:{}};';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwb-question-space-'));
  try {
    const input = path.join(dir, 'controls.html');
    const script = stub + '\n' + source + '\n(' + browserTest.toString() + ')().then(() => publish("ok"), e => publish(String(e.stack || e)));' +
      'function publish(result){const el=document.createElement("pre");el.id="mwb-test-results";el.textContent=JSON.stringify(result);document.body.append(el)}';
    fs.writeFileSync(input, '<!doctype html><meta charset="utf-8"><style>' + css + '</style><body><script>' +
      script.replace(/<\/script/gi, '<\\/script') + '</script>');
    assert.equal(await runChromeDocument(chrome, input, path.join(dir, 'profile')), 'ok');
  } finally {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:10, retryDelay:100});
  }
});

async function browserTest() {
  const check = (condition, message) => { if (!condition) throw Error(message); };
  HTMLElement.prototype.createEl = function(tag, opts = {}) {
    const el = document.createElement(tag);
    if (opts.cls) el.className = opts.cls;
    if (opts.text) el.textContent = opts.text;
    if (opts.type) el.type = opts.type;
    if (opts.value) el.value = opts.value;
    for (const [key,value] of Object.entries(opts.attr || {})) el.setAttribute(key, value);
    this.append(el); return el;
  };
  HTMLElement.prototype.createDiv = function(opts) { return this.createEl('div', opts); };
  HTMLElement.prototype.empty = function() { this.replaceChildren(); };
  HTMLElement.prototype.addClass = function(value) { this.classList.add(value); };
  HTMLElement.prototype.setText = function(value) { this.textContent = value; };
  HTMLElement.prototype.appendText = function(value) { this.append(document.createTextNode(value)); };
  obs.MarkdownRenderer.render = async (_app, markdown, target) => {
    for (const line of markdown.split('\n').filter(line => line.trim())) {
      const heading = /^(#{1,6}) (.*)/.exec(line);
      if (heading) target.createEl('h' + heading[1].length).innerHTML = heading[2];
      else target.createEl('p', {text:line});
    }
  };
  // Use a controlled teacher block height. Projection, question boundaries,
  // chunk layout, page audits, interaction and hidden export workers are real.
  PreviewModal.prototype.measureDocumentSolutions = async count => Array(count).fill(42);
  PreviewModal.prototype.collectRenderWarnings = async () => {};
  let raw = '##### 检测 1\n\n写出理由。\n\n> [!answer]- 答案一\n> 教师专用甲\n\n第二问。\n\n> [!answer]- 答案二\n> 教师专用乙\n\n##### 检测 2\n\n说明原因。\n\n> [!answer]- 答案\n> 教师专用丙\n\n##### 检测 3\n\n口答。';
  const file = {path:'W05.md',basename:'W05',extension:'md'};
  const app = {vault:{getAbstractFileByPath:() => file, read:async () => raw}};
  const scope = {...mwbSourceScope(file),resolveLink:() => null};
  const snapshot = await mwbReadSourceSnapshot(app.vault, scope);
  const modal = new PreviewModal(app, {manifest:{version:'test'}}, file, snapshot.expandedMarkdown, null,
    {documentMode:true,sourceScope:scope,sourceSnapshot:snapshot});
  modal.mode = 'student'; modal.silentRender = true;
  modal.modalEl = document.body.createDiv();
  modal.contentEl = modal.modalEl.createDiv({cls:'modal-content'});
  const heights = view => [...view.rendered.querySelectorAll('.mwb-answer-space')].map(el => Number(el.dataset.mwbSpacePx));
  try {
    modal.onOpen(); await modal.renderQueue;
    check(modal.ready && modal.previewPages, modal.lastRenderError || modal.previewPaginationIssue);
    const {picker,input,apply,reset,locate,summary} = modal.questionSpaceControls;
    check(picker.length === 2 && picker.options[0].text.includes('检测 1'), 'safe source label missing or non-writable question offered');
    const key = picker.value, baseline = heights(modal);
    check(baseline.join(',') === '42,42,42', 'unexpected base geometry');
    input.value = '101'; apply.click();
    check(!Object.hasOwn(modal.questionSpaceMinimums, key), 'out-of-range height accepted');
    input.value = '35'; apply.click(); await modal.renderQueue;
    const adjusted = heights(modal);
    check(modal.ready && adjusted[0] === 42 && adjusted[2] === 42, 'another question or first subanswer was resized');
    check(Math.abs(adjusted[0] + adjusted[1] - 35 * CSS_PX_PER_CM) < 0.01, 'minimum multiplied by number of answer blocks');
    const report = modal.previewPaginationReport;
    check(report.pages >= 2 && Math.abs(report.answerSpaceDeltaPx) < 0.02, 'writing space lost between sheets');
    check(/第 1–2 页，共 \d+ 页/.test(summary.textContent) && summary.textContent.includes('35.0 cm'), summary.textContent);
    const menu = picker.closest('details'); menu.open = true; locate.click();
    check(!menu.open, 'locating the question did not close the menu');
    const settingsKey = JSON.stringify(modal.dualExportSettings());
    const context = modal.createDualExportWorker({file:modal.file, markdown:modal.markdown, documentMode:true,
      sourceScope:scope, sourceSnapshot:snapshot, settingsKey});
    try {
      await context.worker.renderMode('student');
      check(heights(context.worker).join(',') === adjusted.join(','), 'dual student worker lost question override');
      await context.worker.renderMode('teacher');
      check(!heights(context.worker).length && context.worker.rendered.textContent.includes('教师专用甲'), 'teacher output changed');
    } finally { context.dispose(); }
    reset.click(); await modal.renderQueue;
    check(heights(modal).join(',') === baseline.join(',') && picker.value === key, 'reset failed or selection lost');
    input.value = '0.5'; apply.click(); await modal.renderQueue;
    check(heights(modal).join(',') === baseline.join(','), 'a floor below the default shrank a block');
    raw = raw.replace('##### 检测 1', '##### 变式 1');
    check(await modal.reloadSource(), 'could not refresh source');
    check(!Object.keys(modal.questionSpaceMinimums).length && picker.options[0].text.includes('变式 1'), 'stale line setting survived reload');
  } finally { modal.onClose(); modal.modalEl.remove(); }

  const records = ['A','B'].map((id,index) => ({
    file:{path:'题库/' + id + '.md',extension:'md',basename:id},
    markdown:'---\nid: ' + id + '\nquestion_type: 解答题\nknowledge_nodes: [' + (index ? 'A':'B') + ']\n---\n\n求解。\n\n> [!answer]- 答案\n> 教师步骤。'
  }));
  const open = async (view, verify) => {
    view.mode = 'student'; view.silentRender = true;
    view.modalEl = document.body.createDiv();
    view.contentEl = view.modalEl.createDiv({cls:'modal-content'});
    try {
      view.onOpen(); await view.renderQueue;
      check(view.ready && view.previewPages, view.lastRenderError || view.previewPaginationIssue);
      await verify(view);
    } finally { view.onClose(); view.modalEl.remove(); }
  };
  const plugin = {manifest:{version:'test'}};
  const single = new PreviewModal(app, plugin, records[0].file, records[0].markdown);
  single.measureSolutions = async () => [42];
  await open(single, async view => {
    const {picker,input,apply} = view.questionSpaceControls;
    check(picker.value === 'mwb-single', 'single-card owner absent');
    input.value = '8'; apply.click(); await view.renderQueue;
    check(Math.abs(heights(view)[0] - 8 * CSS_PX_PER_CM) < 0.01, 'single-card adjustment lost');
  });
  const exam = collectExamItems(records);
  const folder = new PreviewModal(app, plugin, records[0].file, '', exam);
  folder.measureExamSolutions = async items => new Map(items.map(item => [item.file.path,[42]]));
  await open(folder, async view => {
    const {picker,input,apply,summary} = view.questionSpaceControls;
    check(picker.value === 'card:题库/A.md', 'folder owner missing');
    input.value = '12'; apply.click(); await view.renderQueue;
    const group = view.contentEl.querySelector('[aria-label="分组依据"]');
    group.value = 'knowledge_nodes'; group.dispatchEvent(new Event('change')); await view.renderQueue;
    check(view.exam.items[0].file.path === '题库/B.md' && picker.value === 'card:题库/A.md',
      'regroup did not reverse cards and retain selected source');
    const ordered = heights(view);
    check(ordered[0] === 42 && Math.abs(ordered[1] - 12 * CSS_PX_PER_CM) < 0.01 && /第 \d+ 页/.test(summary.textContent),
      'folder height or page location followed the old ordinal');
  });
  const entries = records.map((record,index) => ({entryId:'test-' + index,kind:'question',title:record.file.basename}));
  let sourceMap;
  const compiled = await mwbAssemblyMarkdown.compileMarkdown({title:'练习',entries}, records.map((record,index) => ({
    entry:entries[index], item:{kind:'question',path:record.file.path,markdown:record.markdown}, status:'ok'}
  )), {onSourceMap:value => { sourceMap = value; }});
  const temporary = new PreviewModal(app, plugin, {path:'Mathsemble/练习.md',basename:'练习'}, compiled, null, {
    documentMode:true, generatedHandout:true, assemblyPreview:{markdown:compiled,sourceMap,
      sources:records.map(record=>({path:record.file.path,live:record.file,markdown:record.markdown})),
      assertCurrent:async () => {}, watch:() => () => {}}});
  await open(temporary, async view => {
    const {picker,input,apply} = view.questionSpaceControls;
    check(picker.length === 2 && view.sourceSnapshot.entries[0].record.file.path === '题库/A.md', 'temporary source map unavailable');
    picker.selectedIndex = 1; picker.dispatchEvent(new Event('change'));
    input.value = '10'; apply.click(); await view.renderQueue;
    check(heights(view)[0] === 42 && Math.abs(heights(view)[1] - 10 * CSS_PX_PER_CM) < 0.01,
      'compiled occurrence selected the wrong question');
  });
}
