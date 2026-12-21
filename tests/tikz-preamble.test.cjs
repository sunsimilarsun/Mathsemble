'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname,'../src/plugin.js'),'utf8');
const context = {module:{exports:{}},Buffer,performance,setTimeout,clearTimeout,console,
 require: n=>n==='obsidian'? {Plugin:class{},Modal:class{},PluginSettingTab:class{},ItemView:class{},SuggestModal:class{}} : require(n)};
vm.runInNewContext(source+'\nglobalThis.qa={mwbTikzPreamble,exportHtml,typographyCss}',context);
const {mwbTikzPreamble:fix,exportHtml,typographyCss}=context.qa;
const fence='```', picture=['\\usepackage{tikz}', '\\usetikzlibrary{arrows.meta}', '\\begin{tikzpicture}[>=Stealth]', '\\draw (0,0)--(1,1);', '\\end{tikzpicture}'];
const block=(prefix='', body=picture)=>[fence+'tikz',...body,fence].map(t=>prefix+t).join('\n');
test('quoted and plain fragments gain only document boundaries, once',()=>{
 for(const prefix of ['', '> ', '> > ']) {
  const src=block(prefix);
  const expected=block(prefix,[...picture.slice(0,2),'\\begin{document}',...picture.slice(2),'\\end{document}']);
  assert.equal(fix(src),expected);
  assert.equal(fix(expected),expected);
  assert.equal(fix(src+'\n'+src),expected+'\n'+expected);
 }
});
test('no broad rewriting, raw SVG handling, or repair of invalid markup',()=>{
 const input=block();
 for(const src of [picture.join('\n'),input.replace('tikz\n','text\n'), input.slice(0,-3),fence+'`md\n'+input+'\n'+fence+'`',
  input.replace('arrows.meta','other'),input.replace('\\draw','\\begin{document}\\draw'),
  block('',picture.concat(picture)), '<svg/><svg/>','<svg>','<svg onload="blocked()"><script>blocked()</script></svg>'])
  assert.equal(fix(src),src);
});
test('print CSS restores white fill and stroke markers',()=>{
 assert.match(typographyCss,/\.tz-paper-fill \{ fill: #fff; \}/);
 assert.match(typographyCss,/\.tz-paper-stroke \{ stroke: #fff; \}/);
});
test('a retained TikZ error or placeholder blocks HTML before PDF, even with partial image approval',async()=>{
 for (const selected of ['.tikzjax-error','.tikzjax-placeholder']) {
  const clone={attributes:[],querySelectorAll:()=>[],querySelector:s=>s.split(', ').includes(selected)?{}:null,hasAttribute:()=>false,removeAttribute:()=>{}};
  const body={cloneNode:()=>clone,querySelectorAll:()=>[]};
  await assert.rejects(exportHtml(body,'QA','',{}, {allowIncompleteImages:true}),/TikZ 图形未就绪/);
 }
});

test('a recovered TikZ SVG with a TeX compilation warning blocks HTML even with partial image approval',async()=>{
 const warning='.tikzjax-figure-wrapper > .tikzjax-warning-chip[title^="TeX reported: "]';
 const clone={attributes:[],querySelectorAll:()=>[],querySelector:s=>s===warning?{}:null,hasAttribute:()=>false,removeAttribute:()=>{}};
 const body={cloneNode:()=>clone,querySelectorAll:()=>[]};
 for (const allowIncompleteImages of [false,true]) {
  await assert.rejects(exportHtml(body,'QA','',{}, {allowIncompleteImages}),/TikZ 编译报告错误/);
 }
});
