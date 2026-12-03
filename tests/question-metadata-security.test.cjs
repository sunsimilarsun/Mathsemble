'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {runChromeDocument} = require('./helpers/run-chromium.cjs');
const {createMathJaxFixture, assertLocalMathJaxResources} = require('./helpers/mathjax-fixture.cjs');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(process.env.MATHSEMBLE_TEST_SOURCE || path.join(root, 'src/plugin.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const chrome = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => p && fs.existsSync(p));
// The desktop host supplies Node Buffer. The browser fixture only needs its
// byte-array/base64 operation, while keeping production resource fetching real.
const stub = `const Buffer={from(input){const bytes=new Uint8Array(input);return {length:bytes.length,toString(encoding){if(encoding!=='base64')throw Error('Unexpected Buffer encoding');let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary);}};}};const module={exports:{}};const stub={Plugin:class{},Modal:class{},Notice:class{},MarkdownRenderer:{},MarkdownView:class{},renderMath:tex=>MathJax.tex2chtml(tex)};function require(n){return n==='obsidian'?stub:{}};`;
const expose = '\nglobalThis.qa={handoutPlan,mwbHandoutQuestionPlan,mwbApplyHandoutQuestions,withEmbeddedCardTitles:mwbAssemblyMarkdown.withEmbeddedCardTitles,exportHtml,paginatePreviewDocument,PreviewModal};';

async function browserCases(realMath, fonts) {
  const results = [];
  let activeMathStyle;
  const loadedMathFonts = new Set();
  let phase = 'MathJax startup', published = false;
  const publish = () => {
    if (published) return;
    published = true; clearTimeout(watchdog);
    const result=document.createElement('pre');result.id='mwb-test-results';
    result.textContent=JSON.stringify(results);document.body.appendChild(result);
  };
  const watchdog = setTimeout(() => {
    results.push({name:'metadata fixture deadline',ok:false,error:'Timed out during '+phase});
    publish();
  },20000);
  const ok = (v, reason) => {if (!v) throw Error(reason);};
  const check = async (name, f) => {phase=name;try {await f(); results.push({name, ok:true});} catch(e) {results.push({name, ok:false, error:String(e.stack || e)});}};
  // A deliberately small H5/plain-paragraph adapter. Projection, grouping,
  // range tooltips, pagination and HTML serialization are production code.
  // The real branch uses pinned MathJax CHTML or an explicit host override.
  async function render(markdown) {
    const root = document.createElement('main');
    root.className = 'mwb-export-doc mwb-typography mwb-print-document';
    document.body.appendChild(root);
    for (const line of markdown.split('\n').filter(Boolean)) {
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      const node = document.createElement(heading ? 'h'+heading[1].length : 'p');
      const html = heading ? heading[2] : line;
      const parts = html.split(/(\$[^$\n]+\$)/g);
      for (const part of parts) {
        if (part.startsWith('$') && part.endsWith('$')) {
          if (realMath) node.appendChild(await MathJax.tex2chtmlPromise(part.slice(1,-1)));
          else {const math=document.createElement('span');math.className='test-tex';math.textContent=part.slice(1,-1);node.appendChild(math);}
        } else node.insertAdjacentHTML('beforeend', part);
      }
      root.appendChild(node);
    }
    if (realMath) {
      const style = MathJax.chtmlStylesheet();
      if (style !== activeMathStyle) {
        activeMathStyle?.remove(); activeMathStyle = style; document.head.append(style);
      }
      for (const style of document.querySelectorAll('style[id^="MJX-"]'))
        style.textContent = style.textContent.replace(/url\(["']?[^)"']*\/([^/()"']+\.woff2?)["']?\)/g,
          (all, name) => fonts[name] ? 'url("'+fonts[name]+'")' : all);
      // Start font loads for the newly inserted adaptive stylesheet before
      // asking for its readiness; the old ready promise can already be settled.
      root.getBoundingClientRect();
      await document.fonts.ready;
      for (const font of document.fonts)
        if (font.status === 'loaded' && /^MJX/i.test(font.family)) loadedMathFonts.add(font.family);
      ok(!root.querySelector('mjx-merror,[data-mjx-error]'), 'MathJax error in fixture');
    }
    return root;
  }
  if (realMath) await MathJax.startup.promise;
  const fixtures = [
    {name:'whole fraction', title:'例1 ?{$\\frac{731921}{862843}$}', secrets:['731921','862843']},
    {name:'denominator slot', title:'例2 $\\frac{7}{?{956237}}$', secrets:['956237'], retained:'7'},
    {name:'plain heading', title:'例3 普通标题', secrets:[]},
    {name:'text and choice slots', title:'例4 ?{H5_PRIVATE_52917}（!{ACD_SECRET_8317}）', secrets:['H5_PRIVATE_52917','ACD_SECRET_8317']},
  ];
  for (const fixture of fixtures) for (const mode of ['student','teacher']) {
    await check(fixture.name+' '+mode+(realMath?' real MathJax':''), async () => {
      const original='##### '+fixture.title+'\n题干保持\n\n##### 例5 后续题\n后续正文';
      const plan=qa.mwbHandoutQuestionPlan(original);
      const projected=qa.handoutPlan(plan.markdown,mode).markdown;
      const root=await render(projected);
      qa.mwbApplyHandoutQuestions(root,plan,'private-folder/fixture.md');
      const groups=[...root.querySelectorAll('.mwb-handout-question')];
      const diagnostic=document.createElement('div');diagnostic.setText=function(s){this.textContent=s;};
      qa.PreviewModal.prototype.updateQuestionBoundaryReport.call({questionPlan:plan,rendered:root,questionBoundaryPanel:diagnostic,mode});
      ok(groups.length===2,'question count changed');
      ok(groups.every((q,i)=>q.dataset.mwbQuestionId===plan.groups[i].id),'source IDs changed');
      ok(groups[0].textContent.includes('题干保持')&&!groups[0].textContent.includes('后续正文'),'question boundary changed');
      ok(groups[0].dataset.mwbSourceStart==='1','source range changed');
      if (fixture.name==='plain heading') ok(groups[0].dataset.mwbQuestionLabel===fixture.title,'plain label changed');
      if (fixture.retained) ok(groups[0].textContent.includes(fixture.retained),'public numerator lost');
      const preview=root.cloneNode(true);document.body.appendChild(preview);
      const report=qa.paginatePreviewDocument(preview,false,true,false);
      qa.PreviewModal.prototype.updateQuestionBounds.call({previewPages:preview,showQuestionBounds:true});
      ok(report.strictQuestionPages.length===2,'pagination lost question associations');
      const before=root.innerHTML;
      const html=await qa.exportHtml(root,'metadata regression','',document);
      if (realMath && root.querySelector('mjx-container'))
        ok(/data:font\/woff2;base64,/.test(html), 'real MathJax export did not embed its font bytes');
      ok(root.innerHTML===before,'export mutated the preview');
      const final=new DOMParser().parseFromString(html,'text/html');
      ok(final.querySelectorAll('[data-mwb-question-id]').length===2,'export lost source IDs');
      for (const secret of fixture.secrets) {
        if (mode==='student') {
          ok(!root.outerHTML.includes(secret),'student DOM metadata leaked '+secret);
          ok(!diagnostic.outerHTML.includes(secret),'student boundary diagnostic leaked '+secret);
          ok(!preview.outerHTML.includes(secret),'student paginated tooltip leaked '+secret);
          ok(!html.includes(secret),'student export HTML leaked '+secret);
          ok(!JSON.stringify(report).includes(secret),'student pagination report leaked '+secret);
        } else {
          ok(root.textContent.includes(secret),'teacher visible answer missing '+secret);
          ok(final.body.textContent.includes(secret),'teacher export answer missing '+secret);
        }
      }
      root.remove();preview.remove();
      ok(plan.groups[0].title===fixture.title,'original source plan was changed');
    });
  }
  for (const showTitle of [true,false]) for (const mode of ['student','teacher']) {
    await check('embedded title and fields reach only the chosen edition: '+mode+' visibility '+showTitle,async()=>{
      const numbered = n => '##### <span class="mwb-auto-question-number">'+n+'.</span>';
      const markdown = [numbered(1),'','共同题干。','',numbered(2),'','第二题干。','','##### 知识总结','知识正文。'].join('\n');
      const cards = [{line:1,title:'函数 $\\frac{7}{?{951737}}$',path:'private/A.md',metadata:{source:'原题出自 SOURCE_DETAIL_90431 第二章变式集',source_short:'例题同类变式（自编/改编）',difficulty:'3',methods:['配方法','换元法']}},
        {line:5,title:'带条件的题名',path:'private/B.md',metadata:{source:'file:///private/ORIGIN_SECRET.pdf',source_short:'无公开来源的简称',difficulty:1}}];
      const plan = qa.mwbHandoutQuestionPlan(markdown);
      const projection = qa.withEmbeddedCardTitles(plan.markdown,cards,showTitle);
      const root = await render(qa.handoutPlan(projection,mode).markdown);
      const embedded = {byLine:new Map(cards.map(card=>[card.line,card])),showTitle,
        fields:mode==='student'?['source']:['source','methods','difficulty']};
      qa.mwbApplyHandoutQuestions(root,plan,'private/lesson.md',false,embedded);
      const preview = root.cloneNode(true);document.body.appendChild(preview);
      const report = qa.paginatePreviewDocument(preview,false,true,false);
      const html = await qa.exportHtml(root,'课堂讲义','',document);
      const pdfInput = new DOMParser().parseFromString(html,'text/html').body;
      for (const view of [root,preview,pdfInput]) {
        ok(view.querySelectorAll('.mwb-question-index').length===2,'duplicated or missing ordinal');
        ok(view.querySelectorAll('h5.mwb-embedded-card-title').length===(showTitle?2:0),'wrong title count');
        ok((view.textContent.match(/共同题干。/g)||[]).length===1 && (view.textContent.match(/第二题干。/g)||[]).length===1,'stem duplicated or removed');
        ok(view.textContent.includes('知识总结') && !view.querySelectorAll('.mwb-handout-question')[2].querySelector('.mwb-question-meta'),'metadata on unrelated H5');
        ok(!/ORIGIN_SECRET|SOURCE_DETAIL_90431|无公开来源的简称/.test(view.outerHTML),'source detail leaked into output');
        ok(!view.querySelector('h5 .mwb-question-index, h5 .mwb-question-meta, .mwb-auto-question-number'),'prefix left inside H5');
        const stems = [...view.querySelectorAll('p')].filter(p=>p.querySelector('.mwb-question-index'));
        const firstMeta = mode==='student'?'（例题同类变式（自编/改编））':'（★★★，例题同类变式（自编/改编），配方法、换元法）';
        const secondMeta = mode==='student'?'':'（★）';
        ok(stems.length===2 && stems[0].textContent==='1.'+firstMeta+' 共同题干。' &&
          stems[1].textContent==='2.'+secondMeta+' 第二题干。','prefix is not joined to the correct stem');
        for (const [index,stem] of stems.entries()) {
          const meta = index===0 ? firstMeta : secondMeta;
          ok((stem.querySelector('.mwb-question-index + .mwb-question-meta')?.textContent || '')===meta,'metadata misplaced');
          ok(stem.querySelectorAll('.mwb-question-meta').length===(meta?1:0),'wrong metadata group count');
          if(showTitle) ok(stem.previousElementSibling?.matches('h5'),'title does not precede its question');
        }
        if (showTitle && realMath) ok(view.querySelector('h5 mjx-container'),'heading lost typeset math');
        if (mode==='student' || !showTitle) ok(!view.outerHTML.includes('951737'),'private title slot leaked');
        else ok(view.textContent.includes('951737'),'teacher lost title answer');
      }
      ok(report.strictQuestionPages.length===3 && !JSON.stringify(report).includes('951737'),'unexpected report or source leak');
      ok(!html.includes('private/lesson.md') && !html.includes('private/A.md'),'source file path leaked into HTML');
      root.remove();preview.remove();
    });
  }
  await check('export shows the public handout locator and omits private editorial records',async()=>{
    const plan = qa.mwbHandoutQuestionPlan('##### <span class="mwb-auto-question-number">1.</span>\n\n求值。');
    const card = {line:1, path:'private/Card.md', metadata:{
      source:'高中同步讲义 M38 条件转化：两定点重合；原讲义所载：ADAPTED C12-L01-F02 | 内部资料/卷.tex'
    }};
    const root = await render(qa.handoutPlan(plan.markdown,'student').markdown);
    try {
      qa.mwbApplyHandoutQuestions(root,plan,'private/lesson.md',false,
        {byLine:new Map([[card.line,card]]),showTitle:false,fields:['source']});
      const html = await qa.exportHtml(root,'课堂讲义','',document);
      const final = new DOMParser().parseFromString(html,'text/html');
      for (const view of [root,final]) {
        const printed = view.querySelector('.mwb-question-index + .mwb-question-meta')?.textContent || '';
        ok(printed.includes('同步M38') && printed.includes('两定点重合') && printed.includes('改编'),'public locator missing');
      }
      ok(!/内部资料|卷\.tex|ADAPTED|C12-L01-F02/.test(html+root.outerHTML),'private editorial records survived');
    } finally {root.remove();}
  });
  await check('export strips stale diagnostics but preserves structural identity',async()=>{
    const root=document.createElement('main');root.dataset.mwbQuestionPolicy='strict-h5';
    root.innerHTML='<section class="mwb-handout-question" data-mwb-question-id="q-1" data-mwb-question-label="STALE_ANSWER_67321" data-mwb-source-path="private/STALE_PATH_8821.md" data-mwb-source-start="7" data-mwb-source-end="9" title="STALE_TOOLTIP_9137"><h5>例1</h5><p>学生题干</p></section>';
    const before=root.outerHTML,html=await qa.exportHtml(root,'security','',document);
    ok(!/STALE_ANSWER_67321|STALE_PATH_8821|STALE_TOOLTIP_9137/.test(html),'stale private diagnostic metadata survived export');
    ok(html.includes('data-mwb-question-id="q-1"')&&html.includes('data-mwb-source-start="7"'),'structural metadata removed');
    ok(root.outerHTML===before,'sanitization changed original DOM');
  });
  await check('student boundary warnings do not quote source answers',()=>{
    const plan=qa.mwbHandoutQuestionPlan('#####例1 ?{WARNING_SECRET_9971}\n正文');
    ok(plan.warnings.some(w=>w.message.includes('WARNING_SECRET_9971')),'fixture needs a raw-source warning');
    const panel={setText(s){this.text=s;}};
    qa.PreviewModal.prototype.updateQuestionBoundaryReport.call({questionPlan:plan,rendered:document.createElement('main'),questionBoundaryPanel:panel,mode:'student'});
    ok(!panel.text.includes('WARNING_SECRET_9971')&&panel.text.includes('heading-space'),'student warning leaked source or lost reason');
    qa.PreviewModal.prototype.updateQuestionBoundaryReport.call({questionPlan:plan,rendered:document.createElement('main'),questionBoundaryPanel:panel,mode:'teacher'});
    ok(panel.text.includes('WARNING_SECRET_9971'),'teacher source diagnostic lost detail');
  });
  if (realMath) await check('real MathJax fonts load entirely from local assets',()=>{
    ok(loadedMathFonts.size > 0, 'real MathJax fonts did not load while formulas were mounted');
    assertLocalMathJaxResources();
  });
  publish();
}

for (const realMath of [false,true]) test('H5 metadata security in Chromium'+(realMath?' with real MathJax':''),async t=>{
  if (!chrome) {if(process.env.CI)throw Error('Chrome required');t.skip('Set CHROME_PATH');return;}
  const fixture=realMath?await createMathJaxFixture({allowLegacyBundle:true}):null;
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mwb-metadata-'));
  const input=path.join(directory,'case.html');
  // Keep the CommonJS/Obsidian shim private: MathJax's asynchronous component
  // loader must not mistake our test require() for the host's module loader.
  const script='(async()=>{'+stub+'\n'+source+expose+'\n'+assertLocalMathJaxResources.toString()+'\nawait ('+browserCases.toString()+')('+realMath+','+JSON.stringify(fixture?.fonts||{})+');})().catch(error=>{const output=document.createElement("pre");output.id="mwb-test-results";output.textContent=JSON.stringify([{name:"fixture initialization",ok:false,error:String(error.stack||error)}]);document.body.append(output);});';
  const html='<!doctype html><meta charset="utf-8"><style>'+css+'</style>'+(fixture?.bootstrap||'')+'<body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>';
  fs.writeFileSync(input,html);
  fixture?.setHtml(html);
  try {
    // Preserve test input/profile on failure as local evidence, not user data.
    const results=await runChromeDocument(chrome,input,path.join(directory,'profile'),fixture?{url:fixture.url}:{});
    fixture?.assertAssets();
    for (const r of results) await t.test(r.name,()=>assert.equal(r.ok,true,r.error));
  } finally { await fixture?.close(); }
});
