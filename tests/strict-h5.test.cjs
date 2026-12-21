'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const source=fs.readFileSync(path.resolve(__dirname,'../main.js'),'utf8');
const stub=`const module={exports:{}};const stub={Plugin:class{},Modal:class{constructor(app){this.app=app;}},Notice:class{},MarkdownRenderer:{},MarkdownView:class{},finishRenderMath:()=>Promise.resolve(),renderMath:()=>{throw Error('not Obsidian');}};function require(n){return n==='obsidian'?stub:{};}`;
const load=stub+'\n'+source+'\nglobalThis.h5={mwbHandoutQuestionPlan,mwbApplyHandoutQuestions,mwbQuestionTitle,mwbQuestionHeadingEdit,mwbWrapSingleQuestion,mwbQuestionOutputSource,insertQuestionNumber,handoutPlan,studentSpacePlan,mwbTeacherMeasurementPlan,injectSpaceNodes,exportHtml,PreviewModal,paginate:paginatePreviewDocument};globalThis.mockObsidian=stub;';
const ctx={console,Buffer};vm.runInNewContext(load,ctx);const a=ctx.h5;
const setextSources=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/strict-h5-setext-sources.json'),'utf8'));
const named=['例1','例一','例题１','变式1','变式一','练习1','练习题2','检测1','检测题3','题1','第1题','例1 二次函数','【例1】 标题'];
// 8d3cea5 generalized the original question-only policy to every top-level H5.
// Labels still support legacy diagnostics; they no longer decide block scope.
test('strict H5: every fifth-level title starts a block, while H6 stays inside',()=>{
 for(const title of named)assert.equal(a.mwbQuestionTitle(title),true,'legacy diagnostic vocabulary: '+title);
 for(const title of ['知识点：单调性','概念辨析','例1已知函数'])assert.equal(a.mwbQuestionTitle(title),false,'ordinary titles must not become legacy question labels');
 for(const title of [...named,'知识点：单调性','概念辨析','例1已知函数']){
  const plan=a.mwbHandoutQuestionPlan('##### '+title+'\n\n题干\n\n###### 第（1）问\n\n答案\n\n##### 方法总结\n内容');
  assert.deepEqual(Array.from(plan.groups,g=>g.title),[title,'方法总结'],title);
  assert.equal(plan.groups[0].end,8,title);assert.equal(plan.groups[1].start,8,title);
  assert.equal(plan.groups[1].end,10,title);assert.equal(plan.headings.length,2,'H6 must remain inside the first block');
 }
 for(const depth of [1,2,3,4,6]){
  const plan=a.mwbHandoutQuestionPlan('#'.repeat(depth)+' 例1\n正文');
  assert.equal(plan.groups.length,0,'only H5 protects a block');
  assert.equal(plan.warnings.length,0,'valid H1-H4/H6 are not guessed to be mistyped questions');
  assert.equal(plan.candidates[0].title,'例1','explicit heading conversion remains available');
 }
});
test('strict H5: interleaved subquestion answers, rules, and plain text never split a question',()=>{
 const src='##### 例1\n共同条件\n\n（1）求值\n\n> [!answer]- 答案1\n> A1\n\n（2）证明\n\n> [!answer]- 答案2\n> A2\n\n---\n\n补充条件\n\n###### 解法二\n\n> [!solution]- 思路\n> S\n\n##### 方法总结\n一般正文\n\n##### 变式1\n另一个题目';
 const plan=a.mwbHandoutQuestionPlan(src);
 assert.deepEqual(Array.from(plan.groups,g=>g.title),['例1','方法总结','变式1']);
 assert.equal(plan.groups[0].answerCount,2);assert.equal(plan.groups[0].solutionCount,1);
 assert.equal(plan.groups[0].end,22);assert.equal(plan.groups[1].start,22);assert.equal(plan.groups[1].end,25);assert.equal(plan.groups[2].start,25);
 assert.equal(plan.groups[1].answerCount,0);assert.equal(plan.groups[1].solutionCount,0,'summary cannot inherit the preceding answers');
 assert.equal(plan.markdown.split('\n').length,src.split('\n').length,'markers cannot change Callout source line IDs');
 for(const solutionSpaces of [false,true]){
  const off=a.studentSpacePlan(src,{solutionSpaces}),tagged=a.studentSpacePlan(plan.markdown,{solutionSpaces});
  assert.deepEqual(Array.from(off.targets,t=>t.id),Array.from(tagged.targets,t=>t.id));
 }
});
test('strict H5: fenced and indented code, quotes, comments, HTML and math do not create questions',()=>{
 const invalid=['```md\n##### 例1\n```','~~~~\n##### 例1\n~~~~','    ##### 例1','> ##### 例1','> [!note]\n> ##### 例1','<!--\n##### 例1\n-->','<pre>\n##### 例1\n</pre>','<div>\n##### 例1\n</div>','$$\n##### 例1\n$$','\\[\n##### 例1\n\\]','---\nname: t\n##### 例1\n---'];
 for(const text of invalid){const p=a.mwbHandoutQuestionPlan(text+'\n\n##### 题2\n真实题干');assert.equal(p.groups.length,1,text);assert.equal(p.groups[0].title,'题2');}
});
test('strict H5: only H5 with a body protects a block; empty authored headings remain visible',()=>{
 for(let depth=1;depth<=5;depth++){
  const p=a.mwbHandoutQuestionPlan('##### 例1\n题干\n\n'+'#'.repeat(depth)+' 总结\n正文');
  assert.equal(p.groups[0].end,3);
  assert.equal(p.groups.length,depth===5?2:1);
  if(depth===5)assert.equal(p.groups[1].title,'总结');
 }
 assert.equal(a.mwbHandoutQuestionPlan('##### 例1\n题干\n\n总结\n====\n说明').groups[0].end,3);
 const adjacent=a.mwbHandoutQuestionPlan('##### 例1\n\n##### 例2\n题干');
 assert.equal(adjacent.groups.length,1);
 assert.equal(adjacent.groups[0].ordinal,null);
 assert.equal(adjacent.groups[0].leaderToken,adjacent.headings[0].token);
 assert.equal(adjacent.errors.length,0);
 const comment=a.mwbHandoutQuestionPlan('##### 例1\n<!--\n备注\n-->');
 assert.equal(comment.groups.length,0);
 assert.equal(comment.errors.length,0);
 assert.match(comment.markdown,/ 例1\n<!--/);
 const untitled=a.mwbHandoutQuestionPlan('#####\n正文');
 assert.equal(untitled.groups.length,1);assert.equal(untitled.errors.length,0);
 assert.equal(untitled.warnings.length,0);
 const broken=a.mwbHandoutQuestionPlan('##### <span class="mwb-auto-question-number">1.</span>\n\n');
 assert.equal(broken.errors[0].code,'empty-block','generated blank question must not escape diagnostics');
});
test('strict H5: multiline metadata paragraphs are not Obsidian Setext headings in any edition',()=>{
 const fixture=setextSources.find(f=>f.name==='six-multiline-metadata-blocks');
 const plan=a.mwbHandoutQuestionPlan(fixture.source);
 assert.equal(plan.headings.length,fixture.headingCount);
 assert.equal(plan.groups.length,fixture.groupCount);
 assert.equal(plan.errors.length,0);
 assert.deepEqual(Array.from(plan.headings,h=>h.title),['Algebra review',...Array.from({length:6},(_,i)=>'Review '+(i+1))]);
 for(const mode of ['document','student','teacher']){
  const projected=a.handoutPlan(plan.markdown,mode).markdown;
  assert.equal((projected.match(/data-mwb-heading-token=/g)||[]).length,7,mode);
  assert.equal((projected.match(/^reason: Example \d\.$/gm)||[]).length,6,mode+': metadata must stay ordinary text');
  assert.doesNotMatch(projected,/^(?:tags:|level:|reason:).*data-mwb-heading-token/m,mode);
  assert.equal(projected.replace(/<span data-mwb-heading-token="[^"]+" style="display:none" aria-hidden="true"><\/span> /g,''),fixture.source,mode+': only heading markers may be added');
 }
});
test('strict H5: multiline dash/equal underlines remain inside their current block',()=>{
 for(const fixture of setextSources.filter(f=>f.name.startsWith('multiline-'))){
  const plan=a.mwbHandoutQuestionPlan(fixture.source);
  const next=fixture.source.split('\n').indexOf('##### Example 2');
  assert.equal(plan.headings.length,fixture.headingCount,fixture.name);
  assert.equal(plan.groups.length,fixture.groupCount,fixture.name);
  assert.equal(plan.groups[0].end,next,fixture.name);
  assert.deepEqual(Array.from(plan.headings,h=>h.level),[5,5],fixture.name);
  assert.equal(plan.markdown.split('\n').length,fixture.source.split('\n').length,fixture.name);
  assert.doesNotMatch(plan.markdown,/^Second paragraph line.*data-mwb-heading-token/m,fixture.name);
 }
});
test('strict H5: a single-line Setext title immediately after a horizontal rule keeps its exact source boundary',()=>{
 const fixture=setextSources.find(f=>f.name==='single-line-setext-after-horizontal-rule');
 for(const underline of ['===','---']){
  const source=fixture.source.replace('===',underline),plan=a.mwbHandoutQuestionPlan(source);
  const titleLine=source.split('\n').indexOf('Summary');
  assert.equal(plan.headings.length,2,underline);
  assert.equal(plan.headings[1].title,'Summary',underline);
  assert.equal(plan.headings[1].index,titleLine,underline);
  assert.equal(plan.headings[1].injectionLine,titleLine,underline);
  assert.equal(plan.headings[1].level,underline[0]==='='?1:2,underline);
  assert.equal(plan.groups[0].end,titleLine,underline);
  assert.match(plan.markdown,/\n---\nSummary <span data-mwb-heading-token=/,underline);
 }
});
test('strict H5: legacy labels/orphan answers warn; repeated labels have distinct source IDs',()=>{
 const p=a.mwbHandoutQuestionPlan('**例1**\n题干\n\n> [!answer]- 解\n> a\n\n##### 例1\n正文\n\n##### 例1\n正文');
 assert.equal(p.groups.length,2);assert.notEqual(p.groups[0].id,p.groups[1].id);
 assert.ok(p.warnings.some(w=>w.code==='legacy-label'));assert.ok(p.warnings.some(w=>w.code==='orphan-answer'));
 assert.equal(a.mwbQuestionHeadingEdit('**例1** 二次函数',1),'##### 例1 二次函数');
 assert.equal(a.mwbQuestionHeadingEdit('方法总结',1),'##### 方法总结');
 assert.equal(a.mwbQuestionHeadingEdit('```\n例1\n```',2),null);
 assert.equal(a.mwbQuestionHeadingEdit('> 例1',1),null);
});
test('strict H5: a quoted card inside a Callout has a parent while a bare nested answer still warns',()=>{
 const quoted='> ##### 两数相乘\n>\n> 题干\n>\n> > [!answer]- 答案\n> > SECRET';
 const nested='> [!note] 引用示例\n>\n'+quoted;
 const inNote=a.mwbHandoutQuestionPlan(nested);
 assert.equal(inNote.groups.length,0);
 assert.equal(inNote.warnings.length,0);
 assert.doesNotMatch(a.handoutPlan(inNote.markdown,'student').markdown,/SECRET/);
 assert.match(a.handoutPlan(inNote.markdown,'teacher').markdown,/SECRET/);
 const bare=a.mwbHandoutQuestionPlan(quoted);
 assert.deepEqual(Array.from(bare.warnings,w=>w.code),['orphan-answer']);
});
test('embedded exam ordinals bound their answers without renumbering the handout',()=>{
 const text=['##### <span class="mwb-auto-question-number">1.</span>','LECTURE','# 练习',
  ' ## 解答题',' ###### <span class="mwb-question-set-number">8.</span>','P43-STEM-A',
  ' ###### 第（1）问',' > [!answer]- 解',' > P43-SECRET-A',
  ' ###### <span class="mwb-question-set-number">9.</span>','P43-STEM-B',
  ' > [!answer]- 解',' > P43-SECRET-B','##### <span class="mwb-auto-question-number">2.</span>','NEXT'].join('\n');
 const p=a.mwbHandoutQuestionPlan(text);
 assert.deepEqual(Array.from(p.groups,g=>[g.ordinal,g.localOrdinal,g.answerCount]),[[1,null,0],[null,8,1],[null,9,1],[2,null,0]]);
 assert.equal(p.warnings.length,0);
 assert.match(p.markdown,/^ ###### <span data-mwb-heading-token=.*mwb-question-set-number/m);
 assert.doesNotMatch(a.handoutPlan(p.markdown,'student').markdown,/P43-SECRET/);
 assert.match(a.handoutPlan(p.markdown,'teacher').markdown,/P43-SECRET-A/);
 assert.match(a.handoutPlan(p.markdown,'teacher').markdown,/P43-SECRET-B/);
});
test('strict H5: source markers preserve H1 edition projection and teacher-only choices',()=>{
 const src='# 标题（教师版）\n\n##### 例1\n题干\n\n> [!answer]- 解\n> SECRET\n\n> [!solution]- 思路\n> SECRET2';
 const p=a.mwbHandoutQuestionPlan(src);
 const student=a.handoutPlan(p.markdown,'student');
 assert.match(student.markdown,/标题（学生版）/);assert.doesNotMatch(student.markdown,/SECRET/);
 assert.match(a.handoutPlan(p.markdown,'teacher',{showSolution:false}).markdown,/SECRET/);
 assert.doesNotMatch(a.handoutPlan(p.markdown,'teacher',{showSolution:false}).markdown,/SECRET2/);
 assert.ok(src.includes('SECRET'),'source remains unchanged');
});

test('strict H5 real Chromium mapping and print geometry',async t=>{
 const chrome=[process.env.CHROME_PATH,'/usr/bin/chromium','/usr/bin/google-chrome','/usr/bin/google-chrome-stable'].find(p=>p&&fs.existsSync(p));
 if(!chrome){if(process.env.CI)throw Error('CI requires Chromium');t.skip('Set CHROME_PATH');return;}
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-h5-'));
 const css=fs.readFileSync(path.resolve(__dirname,'../styles.css'),'utf8');
 const fixtures=fs.existsSync(path.join(__dirname,'fixtures/strict-h5-commonmark.json'))?JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/strict-h5-commonmark.json'),'utf8')):[];
 const math=fs.readFileSync(path.join(__dirname,'fixtures/group-mathjax.svg.html'),'utf8');
 const script=load+'\n('+browserCases.toString()+')('+JSON.stringify(fixtures)+','+JSON.stringify(math)+','+JSON.stringify(setextSources)+');';
 const html='<!doctype html><html><head><meta charset="utf-8"><style>'+css+'</style></head><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>';
 const input=path.join(dir,'test.html');fs.writeFileSync(input,html);
 try{for(const r of await runChromeDocument(chrome,input,path.join(dir,'profile')))await t.test(r.name,()=>assert.equal(r.ok,true,r.error||''));}
 finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
async function browserCases(fixtures,math,setextSources){
 const out=[],a=h5;
 const check=async(name,f)=>{try{await f();out.push({name,ok:true});}catch(e){out.push({name,ok:false,error:e.stack});}};
 const ok=(x,m)=>{if(!x)throw Error(m);};
 const p=(k,h)=>`<p data-key="${k}" style="height:${h}mm;margin:0">${k}</p>`;
 const ans=(parts)=>`<div class="callout" data-callout="answer"><div class="callout-title">完整解答</div><div class="callout-content">${parts.join('')}</div></div>`;
 const question=(id,parts)=>`<section class="mwb-handout-question" data-mwb-question-id="${id}" data-mwb-question-label="${id}"><div class="mwb-exam-question-content">${parts.join('')}</div></section>`;
 const space=(heights)=>{const px=heights.map(h=>h*96/25.4);return `<div class="mwb-answer-space" data-mwb-space-px="${px.reduce((a,b)=>a+b,0)}">`+px.map((v,i)=>`<div class="mwb-answer-space-chunk" data-key="b${i}" style="height:${v}px"></div>`).join('')+'</div>';};
 let host;
 const layout=(html,preview=false,placeStudentFirst=false)=>{
  host?.remove();host=document.createElement('div');host.className=preview?'mwb-modal':'';document.body.appendChild(host);
  const root=document.createElement('main');root.className='mwb-typography mwb-print-document mwb-export-doc'+(preview?' mwb-preview-pages':'');root.setAttribute('data-mwb-question-policy','strict-h5');root.innerHTML=html;host.appendChild(root);
  const origNodes=[...root.querySelectorAll('[data-key]')];
  const orig=origNodes.map(n=>n.dataset.key);
  const report=a.paginate(root,false,preview,false,placeStudentFirst),pages=[...root.querySelectorAll('.mwb-paper-body')];
  ok(JSON.stringify(pages.flatMap(p=>[...p.querySelectorAll('[data-key]')].map(e=>e.dataset.key)))===JSON.stringify(orig),'original contents lost/reordered');
  ok(origNodes.every(n=>root.contains(n)),'rendered nodes recreated or lost');
  return {root,report,pages,pageOf:k=>pages.findIndex(p=>[...p.querySelectorAll('[data-key]')].some(n=>n.dataset.key===k))};
 };
 await document.fonts.ready;
 await check('short whole question stays current when it fits',()=>{
  const r=layout(p('f',90)+question('Q1',[p('s1',30),ans([p('a1',35)])]));
  ok(r.report.pages===1,'unnecessary new page');ok(r.report.strictQuestionPages[0].short,'wrong classification');
 });
 await check('short whole question moves intact rather than starting at previous page tail',()=>{
  const r=layout(p('f',210)+question('Q1',[p('s1',30),ans([p('a1',40)])]));
  ok(r.pageOf('s1')===1&&r.pageOf('a1')===1,'short question split');
  ok(r.report.strictQuestionPages[0].pages.length===1,'short audit failed');
 });
 const title='<h2 data-key="title">独立检测</h2>';
 const intro='<p data-key="intro">先独立完成，再核对。</p>';
 const firstQuestion=question('检测 1',[p('stem',40),ans([p('answer',32)])]);
 for(const preview of [true,false])await check('brief section introduction follows the first question in '+(preview?'preview':'print'),()=>{
   const result=layout(p('previous',195)+title+intro+firstQuestion,preview);
   for(const key of ['title','intro','stem','answer'])ok(result.pageOf(key)===1,key+' is on the wrong page');
   ok(result.report.pages===2,'unexpected extra page');
 });
 await check('a long introduction and a manual break keep their own page flow',()=>{
   const longIntro='<p data-key="intro">说明一<br>说明二<br>说明三<br>说明四<br>说明五</p>';
   const manual='<div class="mwb-page-break" data-mwb-page-break="true"></div>';
   const long=layout(p('previous',162)+title+longIntro+firstQuestion);
   ok(long.pageOf('title')===0&&long.pageOf('intro')===0&&long.pageOf('stem')===1,'long introduction was moved');
   const explicit=layout(title+intro+manual+firstQuestion);
   ok(explicit.pageOf('intro')===0&&explicit.pageOf('stem')===1&&explicit.report.forcedPageBreaks===1,'explicit break was ignored');
 });
 await check('long question always starts fresh even if previous page could hold stem and first step',()=>{
  const r=layout(p('f',25)+question('Q1',[p('s1',25),ans(Array.from({length:8},(_,i)=>p('a'+i,35)))]));
  ok(r.pageOf('s1')===1,'long question incorrectly consumed previous page remainder');
  ok(r.pageOf('a0')===1&&r.pageOf('a1')===1,'long answer incorrectly moved wholesale');
  ok(!r.report.strictQuestionPages[0].short,'long classification');
 });
 await check('long question at beginning creates no leading blank sheet',()=>{
  const r=layout(question('Q1',[p('s',25),ans(Array.from({length:8},(_,i)=>p('a'+i,35)))]));
  ok(r.pageOf('s')===0&&r.pageOf('a0')===0,'leading blank');
 });
 await check('interleaved subquestions and answers remain one indivisible short question',()=>{
  const r=layout(p('f',185)+question('Q1',[p('s',15),ans([p('a1',15)]),p('s2',15),ans([p('a2',15)])]));
  ok(['s','a1','s2','a2'].every(k=>r.pageOf(k)===1),'interleaved question split');ok(r.report.strictQuestionPages.length===1,'split logical group');
 });
 await check('long displayed solution contributes to the strict fresh-page classification',()=>{
  const sol=ans(Array.from({length:6},(_,i)=>p('sol'+i,45))).replace('data-callout="answer"','data-callout="solution"');
  const r=layout(p('f',20)+question('Q1',[p('s',20),ans([p('a',20)]),sol]));
  ok(r.pageOf('s')===1&&r.pageOf('a')===1,'solution did not classify entire group');
 });
 await check('long student question starts fresh and preserves all space chunks and height',()=>{
  const r=layout(p('f',15)+question('Q1',[p('s',20),space(Array(18).fill(20))]));
  ok(r.pageOf('s')===1&&r.pageOf('b0')===1,'student starts in old remainder');
  ok(r.report.answerSpaceChunks===18&&Math.abs(r.report.answerSpaceDeltaPx)<.01,'lost writing space');
 });
 await check('first long exam can share its new page with title, without a title-only sheet',()=>{
  const r=layout('<h1 class="mwb-exam-title">试卷标题</h1><div class="mwb-exam-edition">教师版</div>'+question('Q1',[p('s',20),ans(Array.from({length:8},(_,i)=>p('a'+i,35)))]));
  ok(r.pageOf('s')===0,'title-only sheet created');
 });
 await check('strict mode never treats legacy H3 labels as protected groups',()=>{
  const r=layout('<h3>例1</h3>'+p('s',30)+ans([p('a',30)]));
  ok(r.report.strictQuestionPages.length===0&&r.report.handoutGroups===0,'legacy guessing still enabled');
 });
 await check('folder exam uses strict policy with source question number once',()=>{
  const q='<section class="mwb-exam-question" data-mwb-source-path="q.md"><div class="mwb-exam-question-content">'+p('s',20).replace('>s<','><span class="mwb-question-index">1.</span>题干<')+ans(Array.from({length:8},(_,i)=>p('a'+i,35)))+'</div></section>';
  const r=layout(p('f',10)+q);ok(r.pageOf('s')===1,'exam did not start new');ok(r.root.querySelectorAll('.mwb-question-index').length===1,'question number duplicated');
 });
 await check('direct cards and folder exams display one ordinary number with the stem, preserving later subheadings',()=>{
  const card=document.createElement('div');
  for(const prefix of ['##### 变式 1-1','---\ntitle: 卡片题名\n---\n# 源标题\n\n##### 变式 1-1']){
    const source=a.mwbQuestionOutputSource(prefix+'\n\n题干\n\n##### 内部附注\n后续内容');
    ok(!/源标题|卡片题名|变式/.test(source)&&source.includes('###### 内部附注'),'card title, frontmatter or subheading normalized incorrectly');
    for(const number of [1,2]){
      card.innerHTML='<div><p>题<em>干</em></p></div><h6>内部附注</h6>';
      a.insertQuestionNumber(card,number);
      ok(card.querySelectorAll('.mwb-question-index').length===1 && card.querySelector('p').textContent===number+'. 题干',
        'missing or duplicated ordinal on the wrapped first paragraph');
      ok(card.querySelector('em')&&card.querySelector('h6'),'stem markup or later subheading lost');
    }
  }
  card.innerHTML='<p>下一道题</p><h5>内部附注</h5>';
  a.insertQuestionNumber(card,3);
  ok(card.querySelector('p > .mwb-question-index')?.textContent==='3.','internal header consumed folder question number');
 });
 await check('strict short question retains the existing MathJax SVG without re-typesetting',()=>{
  const r=layout(p('f',225)+question('Q1',[p('s',10),`<div data-key="math">${math}</div>`,ans([p('a',15)])]));
  ok(r.pageOf('s')===r.pageOf('a')&&r.pageOf('s')===r.pageOf('math'),'formula separated from short question');
  ok(r.root.querySelector('mjx-container svg'),'MathJax SVG missing');
 });
 await check('strict preview and print use identical question-to-page assignments',()=>{
  const html=p('f',20)+question('Q1',[p('s',25),ans(Array.from({length:8},(_,i)=>p('a'+i,35)))]);
  const first=layout(html).report.strictQuestionPages,second=layout(html,true).report.strictQuestionPages;
  ok(JSON.stringify(first)===JSON.stringify(second),'preview/print difference');
 });
 // Compare the complete audit and actual page contents. Count temporary sheets
 // separately so accidentally ignoring argument five cannot pass by parity.
 const pairedStudentPreview=html=>{
  const run=enabled=>{
   const observer=new MutationObserver(()=>{});
   observer.observe(document.body,{childList:true,subtree:true});
   try{
    const r=layout(html,true,enabled);
    const added=observer.takeRecords().flatMap(x=>[...x.addedNodes]).filter(n=>n.matches?.('.mwb-paper')).length;
    const contents=r.pages.map(page=>[...page.querySelectorAll('[data-key]')].map(n=>n.dataset.key));
    ok(r.pages.length===r.report.pages&&contents.every(keys=>keys.length),'empty or unreported sheet');
    return {...r,added,contents};
   }finally{observer.disconnect();}
  };
  const b=run(false),c=run(true);
  ok(JSON.stringify(b.report)===JSON.stringify(c.report),'B/C pagination audits differ: '+JSON.stringify([b.report,c.report]));
  ok(JSON.stringify(b.contents)===JSON.stringify(c.contents),'B/C per-page content differs');
  return {b,c};
 };
 await check('student B/C: current sheet fits numbered question and writing space without a fresh probe',()=>{
  const stem=p('s',30).replace('>s<','><span class="mwb-question-index">1.</span>s<');
  const q=question('Q1',[stem,space([15,20])]).replace('<section ','<section data-mwb-counted="true" ');
  const {b,c}=pairedStudentPreview(p('prev',90)+q);
  const r=c.report;
  ok(c.added<b.added&&c.added===1,'fresh probe still performed');
  ok(r.pages===1&&r.blocks===2&&r.handoutGroups===1&&r.intactHandoutGroups===1&&r.splitQuestions===0,'whole unit miscounted');
  ok(r.strictQuestionPages[0].short&&r.answerSpaceChunks===2&&r.answerSpaceDeltaPx===0,'writing-space audit changed');
  ok(c.root.querySelectorAll('[data-mwb-question-id="Q1"] .mwb-question-index').length===1,'number lost or duplicated');
 });
 await check('student B/C: heading and brief instruction move with the first question',()=>{
  const {b,c}=pairedStudentPreview(p('prev',195)+title+intro+question('Q1',[p('s',40),space([32])]));
  ok(c.added<b.added&&['title','intro','s','b0'].every(k=>c.pageOf(k)===1),'leaders separated or probed twice');
  ok(c.report.pages===2&&c.report.blocks===3&&c.report.intactHandoutGroups===1,'leader unit counted incorrectly');
 });
 await check('student B/C: rollback before splitting a long question keeps all writing chunks',()=>{
  const {c}=pairedStudentPreview(p('prev',15)+question('Q1',[p('s',20),space(Array(18).fill(20))]));
  const r=c.report,q=r.strictQuestionPages[0];
  ok(r.pages===3&&!q.short&&q.startPage===2&&q.endPage===3&&c.pageOf('b17')===2,'long question page drift');
  ok(r.splitQuestions===1&&r.intactHandoutGroups===0&&r.answerSpaceChunks===18&&r.answerSpaceDeltaPx===0,'failed probe counted');
 });
 await check('student B/C: rollback restores the previous page for a tall heading alone',()=>{
  const tall='<h2 data-key="tall" style="height:205mm!important;margin:0">检测</h2>';
  const {c}=pairedStudentPreview(p('prev',15)+tall+question('Q1',[p('s',45),space([35])]));
  ok(c.pageOf('tall')===0&&c.pageOf('s')===1&&c.pageOf('b0')===1,'heading or question misplaced');
  ok(c.report.pages===2&&c.report.blocks===3&&c.report.strictQuestionPages[0].short&&c.report.splitQuestions===0,'short question misclassified');
 });
 await check('student B/C: pending and in-question explicit breaks each advance once',()=>{
  const br='<div class="mwb-page-break" data-mwb-page-break="true"></div>';
  const {c}=pairedStudentPreview(p('prev',15)+br+question('Q1',[p('s',20)])+question('Q2',[p('a',20),br,p('b',20)]));
  const [one,two]=c.report.strictQuestionPages;
  ok(c.pageOf('s')===1&&c.pageOf('a')===1&&c.pageOf('b')===2&&c.report.forcedPageBreaks===2,'manual break lost or repeated');
  ok(one.short&&!one.forced&&two.forced&&!two.short&&c.report.splitQuestions===1,'forced audit incorrect');
 });
 await check('student B/C: wide atomic block rejected on both paths with its diagnostic target',()=>{
  const wide='<div data-key="wide" data-mwb-diagnostic-id="wide-1" style="min-width:300mm!important;height:10mm">wide</div>';
  for(const enabled of [false,true]){
   let error;
   try{layout(p('prev',15)+question('Q1',[wide]),true,enabled);}catch(e){error=e;}
   ok(error?.message.startsWith('存在超过 A4 可打印区域的不可拆分内容')&&error.mwbDiagnosticTarget==='wide-1',
    'expected overflow refusal, placeStudentFirst='+enabled+' got '+error?.message);
  }
 });
 // Controlled heading renderer checks mapping logic; full CommonMark fixtures below
 // additionally exercise code/list/root boundaries and reference scope.
 const source='##### 例1\n题干\n\n###### （1）小问\n\n> [!answer]- 解\n> a\n\n（2）题干\n\n> [!answer]- 解\n> b\n\n##### 方法总结\n普通正文\n\n##### 变式1\n题干';
 const plan=a.mwbHandoutQuestionPlan(source);
 const raw=()=>{
  const root=document.createElement('div');
  for(const header of plan.headings){const h=document.createElement('h'+header.level);h.innerHTML=`<span data-mwb-heading-token="${header.token}"></span>${header.title}`;root.appendChild(h);const b=document.createElement('p');b.textContent='body';root.appendChild(b);}
  return root;
 };
 await check('source mapping gives the standalone summary its own source-ID block',()=>{
  const root=raw();a.mwbApplyHandoutQuestions(root,plan,'notes.md');
  const blocks=[...root.querySelectorAll(':scope > .mwb-handout-question')];
  ok(blocks.length===3,'wrong wrappers');
  ok(JSON.stringify(blocks.map(block=>block.querySelector('h5').textContent))===JSON.stringify(['例1','方法总结','变式1']),'block order or summary boundary changed');
  ok(new Set(blocks.map(block=>block.getAttribute('data-mwb-question-id'))).size===3,'source IDs were reused');
  ok(!blocks[0].textContent.includes('方法总结')&&!blocks[1].textContent.includes('变式1'),'adjacent blocks merged');
  ok(!root.querySelector('[data-mwb-heading-token]'),'internal marker retained');
 });
 await check('missing marker aborts before content is moved',()=>{
  const root=raw();root.querySelector('[data-mwb-heading-token]').remove();const html=root.innerHTML;
  let failed=false;try{a.mwbApplyHandoutQuestions(root,plan);}catch(e){failed=true;}
  ok(failed&&html===root.innerHTML,'unsafe fallback or mutation');
 });
 await check('a standalone embed ends before handout prose; its end markers never print',()=>{
  const marker='<span data-mwb-embed-end=""></span>';
  const source=['##### 第一题','题干一',marker,'课间讲解','##### 第二题','题干二',marker,'课后小结'].join('\n\n');
  const plan=a.mwbHandoutQuestionPlan(source);
  ok(plan.groups.length===2&&plan.embedEnds.length===2,'missing source boundaries');
  const root=document.createElement('div');
  for(const line of plan.markdown.split('\n\n')){
    const header=line.startsWith('##### ');
    const node=document.createElement(header?'h5':'p');
    node.innerHTML=header?line.slice(6):line;
    root.appendChild(node);
  }
  a.mwbApplyHandoutQuestions(root,plan,'讲义.md');
  const children=Array.from(root.children);
  ok(children.map(node=>node.tagName).join(' ')==='SECTION P SECTION P','trailing prose grouped with embed');
  ok(children[0].textContent.trim()==='第一题题干一'&&children[2].textContent.trim()==='第二题题干二','lost card content: '+root.textContent);
  ok(children[1].textContent==='课间讲解'&&children[3].textContent==='课后小结','lost handout prose');
  ok(!root.querySelector('[data-mwb-heading-token]'),'marker left in print');
 });
 await check('automatic labels join text stems and stay visible before a display-only stem',()=>{
  const title=n=>'<span class="mwb-auto-question-number">'+n+'.</span>';
  const plan=a.mwbHandoutQuestionPlan('##### '+title(1)+'\n\nFirst stem\n\n##### '+title(2)+'\n\n| x |\n| --- |\n| 1 |');
  const root=document.createElement('div');
  for(const [i,header] of plan.headings.entries()){
    const heading=document.createElement('h5');
    heading.innerHTML='<span data-mwb-heading-token="'+header.token+'"></span> '+header.title;
    root.appendChild(heading);
    const body=document.createElement(i===0?'p':'table');
    body.innerHTML=i===0?'First <em>stem</em>':'<tbody><tr><td>1</td></tr></tbody>';
    root.appendChild(body);
  }
  a.mwbApplyHandoutQuestions(root,plan,'mixed.md');
  const groups=root.querySelectorAll('.mwb-exam-question-content');
  ok(groups[0].firstElementChild.matches('p')&&groups[0].firstElementChild.textContent==='1. First stem'&&groups[0].querySelector('em'),'number should be inline with existing stem');
  ok(groups[1].firstElementChild.textContent==='2.'&&groups[1].children[1].matches('table'),'display-only stem lost its number or structure');
  ok(!root.querySelector('h5,.mwb-auto-question-number'),'internal number heading left behind');
 });
 await check('hidden automatic number emits no paragraph, whitespace, tooltip or exported number for a display-only prompt',async()=>{
  const plan=a.mwbHandoutQuestionPlan('##### <span class="mwb-auto-question-number">1.</span>\n\n| x |\n| --- |\n| 1 |');
  const root=document.createElement('div');
  root.innerHTML='<h5><span data-mwb-heading-token="'+plan.headings[0].token+'"></span> '+plan.headings[0].title+
    '</h5><table><tbody><tr><td>只有表格</td></tr></tbody></table>';
  a.mwbApplyHandoutQuestions(root,plan,'不应导出.md',false,{showQuestionNumbers:false});
  ok(root.querySelector('.mwb-exam-question-content').firstElementChild.matches('table'),'unexpected leading block');
  ok(!root.querySelector('p,h5,.mwb-question-index,.mwb-number-only,.mwb-auto-question-number'),'unexpected visible ordinal');
  const html=await a.exportHtml(root,'表格','',document);
  ok(html.includes('data-mwb-show-question-numbers="false"'),'lost hidden-number mode');
  ok(!html.includes('不应导出.md')&&!html.includes('mwb-auto-question-number')&&!html.includes('mwb-question-index'),'preview metadata leaked');
 });
 await check('hiding automatic numbers removes complete local ordinal headings but preserves grouped questions',()=>{
  const plan=a.mwbHandoutQuestionPlan('## 过关练\n\n###### <span class="mwb-question-set-number">1.</span>\n\n题干不移除');
  for (const enabled of [true,false]) {
   const root=document.createElement('div');
   root.innerHTML='<h2><span data-mwb-heading-token="'+plan.headings[0].token+'"></span> 过关练</h2>' +
     '<h6><span data-mwb-heading-token="'+plan.headings[1].token+'"></span> <span class="mwb-question-set-number">1.</span></h6><p>题干不移除</p>';
   a.mwbApplyHandoutQuestions(root,plan,'',false,{showQuestionNumbers:enabled});
   ok(Boolean(root.querySelector('h6,.mwb-question-set-number'))===enabled,'local heading did not follow display setting');
   ok(root.querySelector('p')?.textContent==='题干不移除','grouped prompt was removed');
  }
 });
 await check('unexpected or reordered headings abort rather than guessing',()=>{
  for(const reverse of [false,true]){
   const root=raw();if(reverse)root.prepend(root.lastElementChild.previousElementSibling);else root.appendChild(document.createElement('h4'));
   let failed=false;try{a.mwbApplyHandoutQuestions(root,plan);}catch(e){failed=true;}ok(failed,'bad header mapping accepted');
  }
 });
 for(const mode of ['document','student','teacher'])await check('multiline metadata maps safely without H5 blocks in '+mode,()=>{
  const fixture=setextSources.find(f=>f.name==='six-multiline-metadata-blocks');
  const metadataPlan=a.mwbHandoutQuestionPlan(fixture.source);
  const projected=a.handoutPlan(metadataPlan.markdown,mode).markdown;
  const root=document.createElement('div');
  // Controlled DOM matching the observed Obsidian blocks: ATX headings,
  // paragraphs, and HRs. This is not a replacement Markdown parser.
  for(const block of projected.split(/\n\n+/)){
   const heading=/^(#{1,6}) (.*)$/.exec(block);
   if(heading){const node=document.createElement('h'+heading[1].length);node.innerHTML=heading[2];root.appendChild(node);}
   else if(block.startsWith('---\n')){
    root.appendChild(document.createElement('hr'));
    const node=document.createElement('p');node.innerHTML=block.split('\n').slice(1,-1).join('\n');root.appendChild(node);
    root.appendChild(document.createElement('hr'));
   }else{const node=document.createElement('p');node.textContent=block;root.appendChild(node);}
  }
  const originalNodes=[...root.children],originalText=root.textContent;
  ok(root.querySelectorAll('h1,h2,h3,h4,h5').length===7,'controlled host headings changed');
  ok(a.mwbApplyHandoutQuestions(root,metadataPlan,'synthetic.md')===0,'metadata became protected blocks');
  ok(root.getAttribute('data-mwb-question-policy')==='strict-h5','empty block set bypassed policy');
  ok(!root.querySelector('[data-mwb-heading-token]'),'mapping tokens remain');
  ok(root.textContent===originalText,'metadata content changed');
  ok(originalNodes.every((node,index)=>root.children[index]===node),'ordinary content moved or replaced');
 });
 await check('unknown H2 still aborts without H5 blocks before any DOM mutation',()=>{
  for(const source of ['Ordinary paragraph.','## Known title\n\nOrdinary paragraph.']){
   const noBlocks=a.mwbHandoutQuestionPlan(source),root=document.createElement('div');
   for(const heading of noBlocks.headings){
    const node=document.createElement('h'+heading.level);node.innerHTML=`<span data-mwb-heading-token="${heading.token}"></span>${heading.title}`;root.appendChild(node);
   }
   root.appendChild(document.createElement('p')).textContent='Ordinary paragraph.';
   root.appendChild(document.createElement('h2')).textContent='Unexpected title';
   const before=root.innerHTML;let error;
   try{a.mwbApplyHandoutQuestions(root,noBlocks);}catch(e){error=e;}
   ok(error&&/无法映射的顶层标题/.test(error.message),'zero H5 blocks bypassed unknown heading validation');
   ok(root.innerHTML===before,'failed mapping changed user content');
  }
 });
 for(const fixture of fixtures)await check('CommonMark fixture: '+fixture.name,()=>{
  const plan=a.mwbHandoutQuestionPlan(fixture.source),projection=a.handoutPlan(plan.markdown,fixture.mode,fixture.options||(fixture.mode==='teacher'?{teacherVisibleCallouts:['solution']}:{}));
  ok(projection.markdown===fixture.projected,'fixture is stale');
  const root=document.createElement('div');root.innerHTML=fixture.html;a.mwbApplyHandoutQuestions(root,plan,'fixture.md');
  const blocks=[...root.querySelectorAll('.mwb-handout-question')];
  ok(blocks.length===fixture.count,'CommonMark block count');
  ok(JSON.stringify(blocks.map(block=>block.querySelector('h5').textContent.trim()))===JSON.stringify(fixture.blockTitles),'CommonMark block titles/order changed');
  if(fixture.mode==='student')ok(!root.textContent.includes('SECRET'),'student answer leaked');
  if(fixture.ref)ok(root.querySelector('a')?.getAttribute('href')===fixture.ref,'document-wide reference lost');
 });
 await check('PDF serialization keeps strict policy and leaves original source intact',async()=>{
  const root=raw();root.className='mwb-print-document mwb-typography';a.mwbApplyHandoutQuestions(root,plan,'fixture.md');
  const before=root.innerHTML;
  const html=await a.exportHtml(root,'test','',document);
  ok(html.includes('data-mwb-question-policy="strict-h5"'),'PDF lost policy flag');
  ok(root.innerHTML===before,'export changed source DOM');
 });

 await check('production modal renders source-mapped H5 teacher groups and refreshes the range overlay',async()=>{
  HTMLElement.prototype.createEl=function(tag,opts={}){const e=document.createElement(tag);if(opts.cls)e.className=opts.cls;if(opts.text)e.textContent=opts.text;this.appendChild(e);return e;};
  HTMLElement.prototype.createDiv=function(opts){return this.createEl('div',opts);};
  HTMLElement.prototype.empty=function(){this.replaceChildren();};HTMLElement.prototype.setText=function(t){this.textContent=t;};
  const fixture=fixtures.find(f=>f.name==='interleaved-teacher');ok(fixture,'missing rendering fixture');
  host?.remove();host=document.createElement('div');host.className='mwb-modal';document.body.appendChild(host);
  // Scope this fixture to real H5 rendering/geometry, without inventing Vault
  // I/O. An unchanged URL preserves any bad-image diagnostic from the renderer.
  const mediaSession={read:async url=>url,manifest:()=>({resources:[],omissions:[],warnings:[]}),
    assertLocalCurrent:async()=>true,recordOmission(){},dispose(){}};
  const modal=new a.PreviewModal({}, {manifest:{version:'test'}},{path:'notes.md',basename:'notes'},fixture.source,null,{documentMode:true,mediaSession});
  modal.solutionOptions={studentBlankCallouts:[],teacherVisibleCallouts:['solution']};
  modal.page=host.createDiv({cls:'mwb-page'});modal.rendered=modal.page.createDiv({cls:'mwb-typography mwb-print-document'});
  modal.status=host.createDiv({});modal.questionBoundaryPanel=host.createDiv({});
  const oldRender=mockObsidian.MarkdownRenderer.render;
  mockObsidian.MarkdownRenderer.render=async(_app,src,target)=>{ok(src===fixture.projected,'whole-document source changed');target.innerHTML=fixture.html;};
  try {
    await modal.renderMode('teacher');
    ok(modal.ready,modal.lastRenderError||'not ready');ok(modal.questionPlan.groups.length===3,'wrong production boundary count');
    ok(modal.previewPaginationReport?.strictQuestionPages.length===3,modal.status.textContent);
    ok(modal.questionPlan.groups[1].title==='方法总结'&&modal.previewPaginationReport.strictQuestionPages[1].label==='方法总结','summary lost its independent protected range');
    ok(modal.rendered.querySelectorAll('[data-mwb-heading-token]').length===0,'markers were not removed');
    modal.showQuestionBounds=true;modal.updateQuestionBounds();
    ok(modal.previewPages.classList.contains('mwb-show-question-bounds'),'range overlay not enabled');
    ok(!modal.rendered.classList.contains('mwb-show-question-bounds'),'overlay contaminated PDF source');
    ok(modal.questionBoundaryPanel.textContent.includes('answer 2'),'source grouping diagnostics missing');
  }finally{mockObsidian.MarkdownRenderer.render=oldRender;modal.clearPaginatedPreview();}
 });
 const result=document.createElement('pre');result.id='mwb-test-results';result.textContent=JSON.stringify(out);document.body.appendChild(result);
}
