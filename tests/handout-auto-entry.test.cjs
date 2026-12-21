'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../src/plugin.js'), 'utf8');
const handoutCommand = 'preview-current-markdown-document';

function emitter() {
  const listeners = new Set();
  return {
    on(event, callback) { const ref = {event, callback}; listeners.add(ref); return ref; },
    offref(ref) { listeners.delete(ref); },
    emit(event, ...args) { for (const ref of [...listeners]) if (ref.event === event) ref.callback(...args); },
    count() { return listeners.size; }
  };
}

// Stop at Modal.open. Use the registered callbacks, snapshot expansion, modal
// constructor and source guards without requiring a DOM or a personal vault.
async function fixture() {
  const commands = new Map(), files = new Map(), opened = [], links = [], reads = [], notices = [];
  function note(path, body) {
    const file = {path, basename:path.split('/').pop().slice(0,-3), extension:'md', body,
      stat:{size:body.length, mtime:100, ctime:100}};
    files.set(path, file);
    return file;
  }
  const lesson = note('讲义/A.md', '# 测试\n\n![[Q]]');
  const card = note('题库/Q.md', '---\n{"object_type":"question","question_type":"fill_blank"}\n---\n题干 12\n\n> [!answer]-\n> SECRET_34');
  const other = note('题库/其他.md', '普通笔记');
  const vault = {...emitter(), getAbstractFileByPath:p=>files.get(p), getMarkdownFiles:()=>[...files.values()],
    async read(file) { reads.push(file.path); return file.body; }};
  const workspace = {...emitter(), active:lesson, getActiveViewOfType:()=>({file:workspace.active}),
    getLeavesOfType:()=>[], openLinkText:async (...args)=>links.push(args)};
  const app = {vault, workspace, metadataCache:{getFirstLinkpathDest:name =>
    [...files.values()].find(file=>file.basename === name || file.path === name) || null}};
  class Plugin {
    constructor() { this.app = app; this.manifest = {id:'mathsemble', version:'test'}; }
    addCommand(command) { commands.set(command.id, command); }
    register() {} registerEvent() {} registerView() {} addRibbonIcon() {}
    registerMarkdownPostProcessor() {} registerEditorExtension() {}
  }
  class Modal {
    constructor(app) { this.app = app; this.contentEl = {empty(){}}; }
    open() { opened.push(this); this.startSourceWatch(); }
  }
  const obsidian = {Plugin, Modal, Component:class {}, ItemView:class {}, MarkdownView:class {},
    Notice:class { constructor(text) { notices.push(text); } }, parseYaml:JSON.parse};
  const cm = {WidgetType:class {}, ViewPlugin:{fromClass(){return {}; }}, Decoration:{}};
  const context = {module:{exports:{}}, require:name=>name === 'obsidian' ? obsidian :
    name === '@codemirror/view' ? cm : require(name), performance, setTimeout, clearTimeout, AbortController, Buffer, console};
  const api = vm.runInNewContext(source + '\n({PreviewModal,documentPreviewLimit,core:mwbAssemblyCore})', context);
  const plugin = new context.module.exports();
  await plugin.onload();
  async function run(id = handoutCommand) {
    const before = opened.length;
    await commands.get(id).callback();
    assert.equal(opened.length, before + 1, notices.join('\n'));
    return opened.at(-1);
  }
  return {api, app, plugin, commands, run, note, lesson, card, other, vault, workspace, opened, reads, links};
}

test('only the current handout A4 command opts into a student-first paired preview', async () => {
  const f = await fixture();
  f.workspace.emit('file-open', f.other);
  f.workspace.emit('file-open', f.lesson);
  assert.equal(f.opened.length, 0);
  assert.equal(f.reads.length, 0);
  assert.equal(f.commands.get(handoutCommand).name, '当前讲义：A4 排版与导出');
  const preview = await f.run();
  assert.equal(preview.documentMode, true);
  assert.equal(preview.mode, 'student');
  assert.equal(preview.autoPrepare, true);
  assert.equal(preview.sourceSnapshot.entries[1].live, f.card);
  assert.match(preview.markdown, /题干 12/);
  preview.onClose();
});

test('question, folder, direct document and saved assembly choices stay independent', async () => {
  const f = await fixture();
  f.workspace.active = f.card;
  for (const id of ['preview-current-question', 'preview-current-folder-exam']) {
    const preview = await f.run(id);
    assert.equal(preview.documentMode, false);
    assert.ok(!preview.autoPrepare);
    preview.onClose();
  }
  const direct = new f.api.PreviewModal(f.app, f.plugin, f.lesson, '正文', null, {documentMode:true});
  assert.equal(direct.mode, 'document');
  assert.ok(!direct.autoPrepare);
  const plan = f.api.core.createPlan('组卷');
  plan.output.mode = 'teacher';
  const generated = new f.api.PreviewModal(f.app, f.plugin, f.lesson, '正文', null, {
    documentMode:true, generatedHandout:true, planSettings:plan
  });
  assert.equal(generated.mode, 'teacher');
  assert.ok(!generated.autoPrepare);
});

test('declared chapter directory opens before automatic preparation for oversized handouts', async () => {
  const f = await fixture();
  f.note('分章.md', '# 章节');
  const metadata = '---\n{"mathsemble_export_index":"分章#目录"}\n---\n';
  f.lesson.body = metadata + '甲'.repeat(f.api.documentPreviewLimit + 1);
  await f.commands.get(handoutCommand).callback();
  assert.deepEqual(f.links, [['分章#目录', f.lesson.path, true]]);
  assert.equal(f.opened.length, 0);
  f.lesson.body = metadata + '短讲义';
  await f.run();
  assert.equal(f.links.length, 1);
});

test('the active handout watches its embedded card, ignores unrelated notes and releases listeners', async () => {
  const f = await fixture();
  const initial = f.vault.count();
  const preview = await f.run();
  for (const event of ['create', 'modify', 'rename', 'delete']) f.vault.emit(event, f.other, '题库/无关.md');
  assert.equal(preview.sourceDirty, false);
  await preview.assertSourceCurrent();
  f.vault.emit('modify', f.card);
  assert.equal(preview.sourceDirty, true);
  await assert.rejects(preview.assertSourceCurrent(), {code:'MWB_SOURCE_STALE'});
  preview.onClose();
  assert.equal(f.vault.count(), initial);
  const next = await f.run();
  f.vault.emit('rename', {path:'题库/新题.md'}, f.card.path);
  assert.equal(next.sourceDirty, true);
  next.onClose();
  assert.equal(f.vault.count(), initial);
});

for (const which of ['lesson','card']) {
  test('pre-save validation detects a silent same-size edit in ' + which, async () => {
    const f = await fixture();
    const preview = await f.run();
    const file = f[which];
    const before = file.body;
    file.body = which === 'card' ? before.replace('12', '21') : before.replace('测试', '改动');
    assert.notEqual(file.body, before);
    assert.equal(file.body.length, file.stat.size);
    await assert.rejects(preview.assertSourceCurrent(), {code:'MWB_SOURCE_STALE'});
    assert.equal(preview.sourceDirty, true);
    preview.onClose();
  });
}

test('replacing a card at the same path invalidates even an identical text snapshot', async () => {
  const f = await fixture();
  const preview = await f.run();
  f.note(f.card.path, f.card.body);
  await assert.rejects(preview.assertSourceCurrent(), {code:'MWB_SOURCE_STALE'});
  assert.equal(preview.sourceDirty, true);
  preview.onClose();
});

// Replace only the costly renderer and print engine. Intentionally let the
// simulated native print resolve after cancellation to exercise late results.
async function holdFirstPrint(preview) {
  const started = [];
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  preview.createDualExportWorker = () => ({
    worker:{ready:true, renderWarnings:[], previewPaginationReport:{pages:1}, modalEl:{remove(){}},
      renderMode:async mode=>started.push(mode), preparePrintHtml:async ()=>'synthetic HTML', cancelPreview(){}},
    dispose(){}
  });
  preview.buildPdfBuffer = () => pending;
  preview.prepareHandout();
  const student = preview.preparation.tasks.get('student');
  const teacher = preview.preparation.tasks.get('teacher');
  await student.preview;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(student.state, 'printing');
  assert.equal(teacher.state, 'queued');
  return {started, student, teacher, async settle() {
    finish(Buffer.from('%PDF-synthetic'));
    await Promise.all([student.done, teacher.done]);
  }};
}

for (const change of ['card', 'image', 'close']) {
  test('command preview drops a late PDF and queued teacher task on ' + change, async () => {
    const f = await fixture();
    const image = {path:'assets/chart.png', extension:'png'};
    const resolve = f.app.metadataCache.getFirstLinkpathDest;
    f.app.metadataCache.getFirstLinkpathDest = name => name === 'chart.png' ? image : resolve(name);
    f.lesson.body += '\n\n![[chart.png]]';
    const initial = f.vault.count();
    const preview = await f.run();
    const job = await holdFirstPrint(preview);
    f.vault.emit('modify', f.other);
    assert.equal(job.student.controller.signal.aborted, false);
    if (change === 'close') preview.onClose();
    else f.vault.emit('modify', change === 'image' ? image : f.card);
    await job.settle();
    assert.deepEqual(job.started, ['student']);
    for (const task of [job.student, job.teacher]) {
      assert.equal(task.controller.signal.aborted, true);
      assert.ok(!task.result);
    }
    if (change !== 'close') preview.onClose();
    assert.equal(f.vault.count(), initial);
  });
}

test('a changed image resolution invalidates the prepared handout without a vault event', async () => {
  const f = await fixture();
  let image = {path:'assets/chart.png', extension:'png'};
  const resolve = f.app.metadataCache.getFirstLinkpathDest;
  f.app.metadataCache.getFirstLinkpathDest = name => name === 'chart.png' ? image : resolve(name);
  f.lesson.body += '\n\n![[chart.png]]';
  const preview = await f.run();
  const job = await holdFirstPrint(preview);
  image = {path:'讲义/chart.png', extension:'png'};
  await job.settle();
  assert.equal(preview.sourceDirty, true);
  assert.ok(!job.student.result);
  assert.deepEqual(job.started, ['student']);
  preview.onClose();
});

test('the command preview detects changed image bytes at the same path, even without an event', async () => {
  const f = await fixture();
  const preview = await f.run();
  const {createResourceSession} = require('../src/export-resources.cjs');
  let bytes = Buffer.from('1111');
  preview.mediaSession = createResourceSession({resolveLocal:()=> 'assets/chart.png',
    mimeForLocal:()=> 'image/png', readLocal:async ()=>bytes});
  await preview.mediaSession.read('app://mock/assets/chart.png');
  await preview.assertSourceCurrent();
  bytes = Buffer.from('2222');
  await assert.rejects(preview.assertSourceCurrent(), {code:'RESOURCE_LOCAL_CHANGED'});
  assert.equal(preview.sourceDirty, true);
  preview.onClose();
});

// Run the production scheduler, export mutex, save callbacks and source
// checks. Instrument the two expensive backends so duplicate work is visible.
async function printingFixture({paint,print,write}={}) {
  const f = await fixture();
  const view = await f.run();
  const calls = [], writes = [];
  f.vault.createFolder = async path => f.note(path,'').children = [];
  f.vault.createBinary = async (path,bytes) => {
    writes.push({path,bytes:Buffer.from(bytes).toString()});
    await write?.(view,writes);
  };
  f.vault.create = async (path,text) => writes.push({path,text});
  view.status = {setText(){}};
  view.preparationStatus = {dataset:{},style:{},setText(text){this.text=text;}};
  view.preparationButton = {style:{},setText(text){this.text=text;}};
  view.createDualExportWorker = input => ({
    worker:{ready:true, renderWarnings:[], previewPaginationReport:{pages:1}, modalEl:{remove(){}},
      async renderMode(edition){
        this.edition = edition;
        calls.push('render:'+edition);
        await paint?.(this,edition);
      },
      preparePrintHtml:async function(){return this.edition;},
      cancelPreview(){}},
    dispose(){}
  });
  view.buildPdfBuffer = async (edition,opts) => {
    calls.push('print:'+edition);
    await print?.(edition,opts.signal);
    const pdf = Buffer.from('%PDF-'+edition);
    pdf.mwbPrintReport = {pages:1};
    return pdf;
  };
  view.generateDualEdition = async ()=>assert.fail('should have joined the shared worker');
  view.preparePrintHtml = async ()=>assert.fail('should have joined the shared worker');
  view.prepareHandout();
  return {view,writes,calls,f};
}

const nextTurn = () => new Promise(resolve=>setImmediate(resolve));
const pairCalls = ['render:student','print:student','render:teacher','print:teacher'];

for (const kind of ['single','dual']) {
  test(kind+' clicked before first paint joins one serial pair and later saves exactly those bytes',async()=>{
    let finishPaint, finishPrint;
    const painting = new Promise(resolve=>{ finishPaint = resolve; });
    const printing = new Promise(resolve=>{ finishPrint = resolve; });
    const {view,writes,calls} = await printingFixture({
      paint:(_,edition)=>edition === 'student' ? painting : undefined,
      print:edition=>edition === 'student' ? printing : undefined
    });
    view.renderBusy = true;
    const request = kind === 'single' ? view.exportPdf() : view.exportBothPdf();
    await nextTurn();
    assert.deepEqual(calls,['render:student']);
    assert.equal(view.preparationStatus.dataset.student,'rendering');
    finishPaint();
    await nextTurn();
    assert.deepEqual(calls,pairCalls.slice(0,2));
    assert.equal(view.preparationStatus.dataset.student,'printing');
    assert.equal(view.preparation.tasks.get('student').result,undefined);
    assert.equal(view.preparationStatus.dataset.teacher,'queued');
    assert.equal(writes.length,0);
    view.ready = true;
    view.renderBusy = false;
    finishPrint();
    await request;
    await view.preparationTail;
    assert.equal(view.mode,'student');
    assert.deepEqual(calls,pairCalls);
    assert.deepEqual(writes.filter(x=>x.bytes).map(x=>x.bytes),
      kind === 'dual' ? ['%PDF-student','%PDF-teacher'] : ['%PDF-student']);
    assert.equal(view.preparationStatus.dataset.teacher,'ready');
    view.mode = 'teacher';
    await view.exportPdf();
    assert.equal(writes.filter(x=>x.bytes).at(-1).bytes,'%PDF-teacher');
    assert.deepEqual(calls,pairCalls);
    assert.equal(view.exportJob,null);
    view.onClose();
  });
}

for (const issue of ['missing','error','cancel']) {
  test(issue+' in teacher edition keeps student PDF, allows targeted retry, never writes a half-pair',async()=>{
    let first = true;
    const {view,writes,calls} = await printingFixture({
      paint:(worker,edition)=>{
        if (first && edition === 'teacher' && issue === 'missing')
          worker.renderWarnings.push('存在未加载或加载失败的图片');
      },
      print:edition=>{
        if (first && edition === 'teacher') {
          const error = new Error('native printer failed');
          if (issue === 'cancel') error.name = 'AbortError';
          throw error;
        }
      }
    });
    view.ready = true;
    await view.preparationTail;
    const student = view.preparation.tasks.get('student').result;
    assert.equal(view.preparationStatus.dataset.student,'ready');
    assert.equal(view.preparationStatus.dataset.teacher,issue === 'cancel' ? 'cancelled':'failed');
    assert.equal(writes.length,0);
    await view.exportBothPdf();
    assert.equal(writes.filter(x=>x.bytes).length,0);
    await view.exportPdf();
    assert.equal(writes.filter(x=>x.bytes).at(-1)?.bytes,'%PDF-student');
    first = false;
    assert.equal(view.preparationButton.text,'重试准备');
    view.preparationButton.onclick();
    await view.preparationTail;
    assert.equal(view.preparation.tasks.get('student').result,student);
    assert.equal(view.preparationStatus.dataset.teacher,'ready');
    assert.equal(calls.filter(name=>name==='print:student').length,1);
    assert.equal((await view.exportBothPdf()).outcome,'complete');
    view.onClose();
  });
}

test('student error does not stop teacher preparation or independent save',async()=>{
  const {view,writes} = await printingFixture({print:edition=>{
    if (edition === 'student') throw Error('student failure');
  }});
  await view.preparationTail;
  assert.equal(view.preparationStatus.dataset.student,'failed');
  assert.equal(view.preparationStatus.dataset.teacher,'ready');
  view.mode = 'teacher';
  view.ready = true;
  await view.exportPdf();
  assert.equal(writes.filter(x=>x.bytes).at(-1).bytes,'%PDF-teacher');
  view.onClose();
});

test('source identity, layout, numbering, embedded fields, spacing, title, TOC, version and media guard reuse',async()=>{
  const {view} = await printingFixture();
  await view.preparationTail;
  const input = view.preparation.input;
  for (const [owner,key,value] of [
    [view,'sourceRevision',1],[view,'sourceSnapshot',{...view.sourceSnapshot}],
    [view,'markdown',view.markdown+'!'],[view,'file',{...view.file}],[view,'mediaSession',{}],
    [view,'layout','two-column'],[view,'showQuestionNumbers',false],[view,'includeTitle',false],
    [view,'includeToc',true],[view,'questionSpaceMinimums',{a:9}],[view.trialDetails,'teacher','A'],
    [view.spaceSettings,'ratio',27],[view.embeddedCardDisplay,'showTitle',false],
    [view.solutionOptions,'teacherVisibleCallouts',['solution']],[view.plugin.manifest,'version','new']
  ]) {
    const old = owner[key];
    assert.equal(view.preparationMatches(input),true);
    owner[key] = value;
    assert.equal(view.preparationMatches(input),false,key);
    owner[key] = old;
  }
  view.ready = true;
  for (const [kind,mode,partial,omit] of [
    ['pdf','student',true,false],['pdf','student',false,true],['pdf','document',false,false],
    ['print','student',false,false],['html','teacher',false,false]
  ]) {
    Object.assign(view,{mode,partialExportApproved:partial,overflowOmissionEnabled:omit});
    const job = view.beginExport(kind);
    assert.ok(job);
    assert.ok(!job.prepared);
    view.finishExport(job);
  }
  view.onClose();
});

test('layout changes during printing discard late bytes and serialize replacement',async()=>{
  let release;
  const pending = new Promise(resolve=>{release=resolve;});
  const {view,calls} = await printingFixture({print:()=>pending});
  await nextTurn();
  const old = view.preparation.tasks.get('student');
  view.layout = 'trial';
  view.prepareHandout();
  assert.ok(old.controller.signal.aborted);
  await nextTurn();
  assert.deepEqual(calls,pairCalls.slice(0,2));
  release();
  await view.preparationTail;
  assert.ok(!old.result);
  assert.deepEqual(calls,[...pairCalls.slice(0,2),...pairCalls]);
  assert.equal(view.preparationStatus.dataset.teacher,'ready');
  view.onClose();
});

test('close during a native print cancels waiting save, with no record or archive writes',async()=>{
  let release;
  const pending = new Promise(resolve=>{release=resolve;});
  const {view,writes} = await printingFixture({print:()=>pending});
  view.ready = true;
  view.archiveRequested = true;
  const request = view.exportBothPdf();
  await nextTurn();
  assert.ok(view.exportJob);
  view.onClose();
  await request;
  release();
  await view.preparationTail;
  assert.deepEqual(writes,[]);
  assert.equal(view.preparation,null);
});

test('close during first committed write does not start a second PDF, archive or record',async()=>{
  const {view,writes} = await printingFixture({write:modal=>modal.onClose()});
  await view.preparationTail;
  view.ready = true;
  view.archiveRequested = true;
  const report = await view.exportBothPdf();
  assert.equal(report.outcome,'partial');
  assert.deepEqual(writes.map(w=>w.bytes),['%PDF-student']);
});

test('temporary overflow sheets are removed without hiding the original continuous page on return',async()=>{
  const f = await fixture(), preview = await f.run();
  const parked = [], worker = {contentEl:{appendChild:page=>parked.push(page)},previewPages:null};
  let hidden=true, removed=false, aria=true;
  const page={classList:{toggle(cls,value){assert.equal(cls,'mwb-preview-source');hidden=value;}},
    removeAttribute(attr){assert.equal(attr,'aria-hidden');aria=false;}};
  Object.assign(preview,{page,visibleEdition:{context:{worker}},
    handoutPage:{firstElementChild:{}},handoutScroll:{appendChild(){}},
    previewPages:{remove(){removed=true;}}});
  preview.parkEdition();
  assert.deepEqual(parked,[page]);
  assert.equal(removed,true);
  assert.equal(aria,false);
  assert.equal(hidden,false);
});

test('teacher-only broken image warnings become a height hint, student images still require consent',async()=>{
  const f = await fixture(), preview = await f.run();
  preview.preparingEdition = true;
  const warnings = ['存在未加载或加载失败的图片','图片资源未能固定，输出可能不完整：SECRET','公式几何异常'];
  assert.deepEqual(preview.projectRenderWarnings('教师专用块高度测量',warnings),['公式几何异常']);
  assert.equal(preview.estimatedSpace,true);
  assert.equal(preview.projectRenderWarnings('讲义预览',warnings),warnings);
  preview.mode = 'teacher';
  assert.equal(preview.projectRenderWarnings('讲义预览',warnings),warnings);
  preview.onClose();
});
