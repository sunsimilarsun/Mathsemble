'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {runChromeDocument} = require('./helpers/run-chromium.cjs');

test('real Chromium: document title and contents in A4 preview and isolated PDF pagination', async t => {
  const chrome = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')]
    .find(candidate => candidate && fs.existsSync(candidate));
  if (!chrome) {
    if (process.env.CI) throw Error('CI requires Chrome/Chromium to check PDF document options');
    return t.skip('Set CHROME_PATH to run PDF pagination checks');
  }
  const source = fs.readFileSync(path.resolve(__dirname, '../src/plugin.js'), 'utf8');
  const css = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
  const obsidian = {Plugin:class {}, Modal:class {}, Notice:class {}, MarkdownRenderer:{}, MarkdownView:class {}};
  const context = {module:{exports:{}}, require:name => name === 'obsidian' ? obsidian : require(name), Buffer, console};
  vm.runInNewContext(source + '\nglobalThis.api = {paginatePreviewDocument, typographyCss};', context);
  // PDF rendering receives only the serialized paginator and the print stylesheet.
  const script = `const paginate = ${context.api.paginatePreviewDocument.toString()};\n` +
    `(${cases.toString()})(${JSON.stringify(css)},${JSON.stringify(context.api.typographyCss)});`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mathsemble-document-options-'));
  try {
    const input = path.join(dir, 'cases.html');
    fs.writeFileSync(input, '<!doctype html><html><head><meta charset="utf-8"></head><body><script>' +
      script.replace(/<\/script/gi, '<\\/script') + '</script></body></html>');
    const results = await runChromeDocument(chrome, input, path.join(dir, 'profile'));
    for (const row of results) await t.test(row.name, () => assert.equal(row.error, undefined, row.error));
  } finally {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:10, retryDelay:100});
  }
});

function cases(previewCss, printCss) {
  const results = [];
  const check = (name, action) => {
    try { action(); results.push({name}); }
    catch (error) { results.push({name, error:error.stack || error.message}); }
  };
  const ok = (value, message) => { if (!value) throw Error(message); };
  const same = (actual, expected, label) => ok(JSON.stringify(actual) === JSON.stringify(expected),
    label + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  const br = '<div class="mwb-page-break" data-mwb-page-break="true"></div>';
  const block = (text, mm = 10) => `<p style="margin:0;height:${mm}mm">${text}</p>`;
  const question = (id, body, type = 'handout') => `<section class="mwb-${type}-question" data-mwb-question-id="${id}">` +
    `<div class="mwb-exam-question-content">${body}</div></section>`;
  function layout(html, {title, toc, fallback, numbers, appearance = 'default', preview = false} = {}) {
    const style = document.createElement('style');
    style.textContent = preview ? previewCss : printCss;
    document.head.replaceChildren(style);
    const host = document.createElement('div');
    if (preview) host.className = 'mwb-modal';
    const root = document.createElement('main');
    root.className = 'mwb-typography mwb-print-document mwb-export-doc' + (preview ? ' mwb-preview-pages' : '');
    root.dataset.mwbLayout = appearance;
    root.dataset.mwbQuestionPolicy = 'strict-h5';
    if (title !== undefined) root.dataset.mwbIncludeTitle = String(title);
    if (toc !== undefined) root.dataset.mwbIncludeToc = String(toc);
    if (numbers !== undefined) root.dataset.mwbShowQuestionNumbers = String(numbers);
    if (fallback !== undefined) root.dataset.mwbDocumentTitle = fallback;
    root.innerHTML = html;
    host.appendChild(root);
    document.body.replaceChildren(host);
    const report = paginate(root, false, preview);
    const sheets = [...root.querySelectorAll('.mwb-paper')];
    const contents = sheets.filter(page => page.classList.contains('mwb-toc-page'));
    const pageOf = node => sheets.indexOf(node.closest('.mwb-paper')) + 1;
    same(report.pages, sheets.length, 'physical page count');
    sheets.forEach((page, i) => {
      same(page.querySelector('.mwb-paper-footer')?.textContent, `${i + 1}/${sheets.length}`, 'footer');
      same(page.classList.contains('mwb-toc-page'), i < contents.length, 'contents precede all body pages');
    });
    const entries = contents.flatMap(page => [...page.querySelectorAll('.mwb-toc-entry')]).map(entry => [
      entry.querySelector('.mwb-toc-label').textContent.trim(), Number(entry.querySelector('.mwb-toc-number').textContent)
    ]);
    return {root, sheets, report, contents, pageOf, entries};
  }

  const handout = '<h1>课程讲义</h1><h2>第一节</h2>' + question('Q1', block('题干')) + br +
    '<h2>第二节</h2>' + question('Q2', block('练习'));
  check('default preserves the visible document title without a contents page', () => {
    const {sheets, contents, root} = layout(handout);
    same(sheets.length, 2, 'default sheets');
    same(contents.length, 0, 'default contents');
    same(root.querySelector('h1')?.textContent, '课程讲义', 'default title');
  });
  for (const title of [false, true]) for (const toc of [false, true]) {
    check(`title=${title} and contents=${toc} are independent in both preview and print`, () => {
      for (const preview of [true, false]) {
        const {sheets, report, entries, contents, root} = layout(handout, {title, toc, preview, fallback:'备用标题'});
        const offset = toc ? 1 : 0;
        same(sheets.length, 2 + offset, 'sheet count');
        same(contents.length, offset, 'contents page count');
        same((root.textContent.match(/课程讲义/g) || []).length, Number(title), 'title occurrences');
        same(sheets[0].textContent.includes('课程讲义'), title, 'title on first sheet');
        ok(!root.textContent.includes('备用标题'), 'fallback leaked alongside an authored heading');
        same(entries, toc ? [['第一节',2],['第二节',3]] : [], 'contents');
        same(report.strictQuestionPages.map(q => [q.id,q.startPage,q.endPage,...q.pages,...q.regions.map(r => r.page)]),
          ['Q1','Q2'].map((id,i) => [id,...Array(4).fill(i + 1 + offset)]), 'question audit');
      }
    });
  }
  check('the first H1 can be hidden while subsequent H1–H4 headings remain in document order', () => {
    const html = '<h1>课题</h1><h1>专题</h1><h2>同名</h2><h3>条件</h3><h4>应用</h4>' +
      block('内容') + br + '<h2>同名</h2>' + block('补充');
    const {entries, root} = layout(html, {title:false, toc:true});
    same(entries, [['专题',2],['同名',2],['条件',2],['应用',2],['同名',3]], 'ordered headings');
    ok(!root.textContent.includes('课题'), 'hidden title survived');
  });
  check('a wrapper around the first heading does not trigger a second title or hide the next section', () => {
    const html = '<div><h1>讲义题名</h1></div><div><h2>章节名称</h2></div>' + block('讲义内容');
    for (const title of [false,true]) {
      const {sheets,entries,root} = layout(html,{title,toc:true,fallback:'备用题名'});
      same(sheets[0].textContent.includes('讲义题名'),title,'wrapped document title');
      ok(!sheets[1].textContent.includes('讲义题名'),'wrapped title left in body');
      ok(!root.textContent.includes('备用题名'),'fallback copied next to a wrapped title');
      same(entries,[['章节名称',2]],'wrapped section');
    }
  });
  check('folder exams group the edition with the title and retain every question number', () => {
    const html = '<h1 class="mwb-exam-title">期末卷</h1><div class="mwb-exam-edition">学生版</div>' +
      '<h2 class="mwb-exam-section">选择题</h2>' + question('E1',block('<span class="mwb-question-index">1.</span>题目'),'exam');
    for (const title of [true,false]) {
      const {root, sheets, entries} = layout(html, {title,toc:true});
      for (const text of ['期末卷','学生版']) {
        same(sheets[0].textContent.includes(text),title,'exam heading on first page');
        ok(!sheets[1].textContent.includes(text),'exam heading repeated in body');
      }
      same(entries,[['选择题',2]],'exam section');
      same(root.querySelectorAll('.mwb-question-index').length,1,'question numbers');
    }
  });
  check('contents omit question and callout internals, answer metadata and unprojected labels', () => {
    const html = '<h1>专题</h1><h2><strong>例题</strong>与练习</h2>' +
      '<div class="callout" data-callout="solution"><div class="callout-content"><h3>教师解析</h3></div></div>' +
      question('Q1', '<h5>题卡名称</h5><h3>题内条件</h3>' + block('题干')) +
      '<h2 data-heading="原始答案">小结</h2>' + block('结论');
    const {entries,contents,root} = layout(html,{toc:true});
    same(entries,[['例题与练习',2],['小结',2]],'only document headings');
    ok(!/教师解析|题卡名称|题内条件|原始答案/.test(contents[0].innerHTML),'private text copied into contents');
    ok(root.textContent.includes('题内条件') && root.textContent.includes('教师解析'),'original content lost');
  });
  check('hidden answer text in rendered headings stays out of contents', () => {
    const html = '<h2>函数<span hidden>答案一</span>的<span style="display:none"><b>答案二</b></span>' +
      '<em>图象</em><span style="visibility:hidden">答案三</span></h2>' + block('习题');
    for (const preview of [false,true]) {
      const {entries,contents} = layout(html,{toc:true,preview});
      same(entries,[['函数的图象',2]],'visible heading text');
      ok(!contents[0].innerHTML.includes('答案'),'hidden text leaked in contents markup');
    }
  });
  check('a missing H1 uses plain fallback text and unsectioned notes point to the body', () => {
    const fallback = '复习 <em>教材</em>';
    for (const title of [true,false]) {
      const {sheets,entries} = layout(block('正文材料'),{title,toc:true,fallback});
      same(entries,[['正文',2]],'unsectioned note');
      same(sheets[0].textContent.includes(fallback),title,'fallback title');
      ok(!sheets[0].querySelector('em'),'fallback interpreted as markup');
    }
  });
  check('unsectioned questions get one entry per question, including a question continued over a break', () => {
    const html = question('Q1', block('<span class="mwb-question-index">1.</span>第一题题干') + br + block('续页')) +
      br + question('Q2','<h5>第二题</h5>' + block('第二题题干'));
    const {entries, report, contents} = layout(html, {toc:true});
    same(entries.map(row => row[1]),[2,4],'first occurrence of each question');
    ok(entries[0][0].includes('1') && entries[1][0].includes('第二题'),'question labels missing');
    ok(!contents[0].textContent.includes('题干'),'question body copied into contents');
    const first = report.strictQuestionPages[0];
    same([first.startPage,first.endPage,first.pages,first.regions.map(r => r.page)],[2,3,[2,3],[2,3]],'continued question audit');
  });
  check('hidden numbers stay out of contents and do not affect strict question accounting', () => {
    for (const preview of [true,false]) {
      const first = question('Q1',block('题干'),'exam');
      const second = question('Q2','<h5>【例甲】</h5>'+block('题干'));
      const one = layout(first, {toc:true,numbers:false,preview});
      same(one.entries,[['正文',2]],'no fabricated title');
      const mixed = layout(first+second, {toc:true,numbers:false,preview});
      same(mixed.entries,[['【例甲】',2]],'authored headings');
      same(mixed.report.strictQuestionPages.length,2,'both blocks paginated');
    }
  });
  check('two columns on one physical sheet share a page number in contents and diagnostics', () => {
    const html = '<h2>左栏</h2>' + question('Q1',block('左栏题',170)) +
      '<h2>右栏</h2>' + question('Q2',block('右栏题',145)) + br + '<h2>下一页</h2>' + block('练习');
    const {entries, report} = layout(html, {toc:true,appearance:'two-column'});
    same(entries,[['左栏',2],['右栏',2],['下一页',3]],'physical page numbers');
    same(report.strictQuestionPages.map(q => q.regions.map(r => [r.page,r.column])),[[[2,1]],[[2,2]]],'column audit');
  });
  check('a trial information table stays with the first body page, outside the contents', () => {
    const html = '<header class="mwb-trial-header">试听课信息</header><h1>讲义</h1><h2>导入</h2>' + block('课文');
    const {entries,sheets} = layout(html,{appearance:'trial',toc:true});
    same(entries,[['导入',2]],'trial page number');
    ok(!sheets[0].querySelector('.mwb-trial-header') && sheets[1].querySelector('.mwb-trial-header'),'trial header misplaced');
  });
  check('a multi-page contents uses the final physical page of every heading', () => {
    const html = Array.from({length:100}, (_,i) => `<h2 data-section="${i}">第${i+1}节</h2>` + block('内容')).join('');
    const {root,contents,entries,pageOf} = layout(html,{toc:true});
    ok(contents.length > 1,'fixture must exercise multiple contents sheets');
    for (const page of contents) {
      const body = page.querySelector('.mwb-paper-body');
      ok(body.querySelector('.mwb-toc-entry'),'empty contents page');
      ok(body.scrollHeight <= body.clientHeight + 2,'contents overflow');
    }
    const headings = [...root.querySelectorAll('.mwb-paper:not(.mwb-toc-page) [data-section]')];
    same(headings.length,100,'heading count');
    same(entries,headings.map(node => [node.textContent.trim(),pageOf(node)]),'contents pages');
  });
  const output = document.createElement('pre');
  output.id = 'mwb-test-results';
  output.textContent = JSON.stringify(results);
  document.body.appendChild(output);
}
