'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const plugin=fs.readFileSync(path.join(__dirname,'..','main.js'),'utf8');
const obsidian={Plugin:class {},Modal:class {},ItemView:class {},Notice:class {},resolveSubpath:(map,key)=>map[key]};
const sandbox={module:{exports:{}},require:name=>name==='obsidian'?obsidian:require(name),performance,
  AbortController,URL,setTimeout,clearTimeout,console};
const api=vm.runInNewContext(plugin+'\n({mwbHandoutScope,mwbReadSourceSnapshot,mwbSameSourceSnapshot,'+
  'mwbHandoutQuestionPlan,mwbJointRead,mwbJointSource,mwbJointSlotSource,mwbJointDiagramSource,'+
  'mwbJointNested,mwbJointFreezeSvg,mwbJointSlotToken,mwbJointBindSlots,mwbJointStop,handoutPlan,paginatePreviewDocument,MatchedHandoutModal})',sandbox);
const answer='\n\n> [!answer]- 答案\n> PRIVATE_VALUE';
const q='!![]\n求值。'+answer;
const card='---\ntype: 题卡\n---\n';
const group='---\ntype: 过关练\n---\n';
const diagram='```tikz\n\\begin{tikzpicture}\n\\draw (0,0)--(2,1);\n\\end{tikzpicture}\n```';
const quoted=(str)=>str.split('\n').map(line=>'> '+line).join('\n');
function fixture(source,notes={},joint=true) {
  const files=new Map(Object.entries({root:source,...notes}).map(([name,text])=>{
    const path=name+'.md';
    return [path,{path,body:text,extension:'md'}];
  }));
  const file=files.get('root.md'),events=new Set(),reads=new Map();
  const vault={
    read:async f=>{reads.set(f.path,(reads.get(f.path)||0)+1);return f.body;},
    getAbstractFileByPath:p=>files.get(p),
    on(e,fn){events.add(fn);return fn;},offref(fn){events.delete(fn);}
  };
  const cache={getFirstLinkpathDest:p=>files.get(p)||files.get(p+'.md'),getFileCache:f=>f.cache};
  const scope={...api.mwbHandoutScope({vault,metadataCache:cache},file),joint};
  return {files,file,events,reads,vault,scope,read:()=>api.mwbReadSourceSnapshot(vault,scope)};
}
function parse(s) {return api.mwbJointSource(s.expandedMarkdown,s);}
async function plan(markdown,notes={}) {return parse(await fixture(markdown,notes).read());}
test('joint resolves nested typed sets locally, without changing single export',async()=>{
  const notes={A:group+'!![[Q]]\n\n![[B]]\n\n!![[Q]]',B:group+'!![[R]]',
    Q:card+'题甲。'+answer,R:card+'题乙。'+answer};
  const root=q+'\n\n![[A]]\n\n'+q;
  await assert.rejects(fixture(root,notes,false).read(),/超出两层/);
  const f=fixture(root,notes),snap=await f.read();
  assert.equal(snap.jointOrigin.depth,3);
  assert.equal(snap.jointOrigin.repeatedLinks,1);
  assert.equal(snap.jointOrigin.repeats,1);
  assert.equal(snap.numberingWarnings.length,0);
  assert.deepEqual(Array.from(snap.questionSets,x=>Array.from(x.questions,q=>q.ordinal)),[[1,2],[1]]);
  assert.deepEqual([...snap.expandedMarkdown.matchAll(/-number">(\d+)\./g)].map(x=>x[1]),['1','1','1','2','2']);
  assert.equal(parse(snap).types.length,5);
  assert.equal(f.events.size,0);
  assert.ok([...f.reads.values()].every(n=>n===2),'every stored file is read again, including repeated links');
  assert(!api.mwbSameSourceSnapshot(snap,{...snap,embeddedLinks:[]}));
  assert(!api.mwbSameSourceSnapshot(snap,{...snap,jointOrigin:{...snap.jointOrigin,plain:'changed'}}));
  const old=fixture('![[R]]',{R:group+'!![[Q]]\n\n!![[Q]]',Q:notes.Q},false);
  assert.match((await old.read()).numberingWarnings[0],/同题重复/);
});
test('ordinary nesting has no two-layer guard, and fan-out counts occurrences rather than files',async()=>{
  const notes={};
  for(let i=0;i<128;i++) notes['D'+i]=i===127?'末层。'+answer:'层'+i+'\n\n![[D'+(i+1)+']]';
  const snap=await fixture('!![]\n公开。\n\n![[D0]]',notes).read();
  assert.equal(snap.jointOrigin.depth,128);assert.equal(parse(snap).types.length,1);
  const many=await fixture(Array(151).fill('!![[Q]]').join('\n\n'),{Q:card+'公开。'+answer}).read();
  assert.equal(many.entries.length,2);assert.equal(many.jointOrigin.occurrences,151);
  assert.equal(parse(many).types.length,151);
  const m=await fixture('![[Q]]\n\n!![[Q]]\n\n![[K]]',{Q:card+'题甲。'+answer,K:'---\ntype: 知识点\n---\n定义。'}).read();
  assert.equal(m.embeddedCards.length,1);assert.equal(parse(m).types.length,2);
});
test('joint does not infer an answer fragment, an unknown role, a cycle or an unresolved target',async()=>{
  for(const [root,notes,rule] of [
    ['![[A]]',{A:'![[B]]',B:'![[A]]'},/循环/],
    ['![[Lost]]',{},/找不到/],
    ['!![[K]]',{K:'---\ntype: 知识点\n---\n定义。'},/仅接受题卡/],
    ['![[Q#解析]]',{Q:card+'## 解析\n\nPRIVATE_VALUE'},/片段/],
    ['![[Key]]',{Key:'---\ntype: 解析\n---\nPRIVATE_VALUE'},/答案类/],
    ['---\ntype: 解析\n---\n'+q,{},/不能作为/],
    ['!![]\n未标记的文字。',{},/教师专用框/],
    ['!![]\n题目\n\n答案：A'+answer,{},/未包入/],
    ['!![]\n题目\n\n> [!solution]+ 解析\n> PRIVATE_VALUE'+answer,{},/必须带减号/],
    ['> [!note] 提示\n> 解析：A\n\n'+q,{},/未包入/],
    ['> [!unknown]- 辅助\n> 提示\n\n'+q,{},/隐藏角色/],
    ['> [!answer]- 答案\n> PRIVATE_VALUE\n未隔开'+answer,{},/空行/],
    ['!![]\n![题面](abc.png)\n\n> [!answer]- 答案\n> ![答案](abc.png)',{},/同名/],
    ['!![]\n?{unclosed'+answer,{},/槽/],
    ['!![]\n$\\frac{?{73}}{9}$'+answer,{},/槽/],
    ['!![]\n$\\href{https://example.org}{a}$'+answer,{},/公式/],
    ['!![]\n'+diagram.replace('\\draw','\\input{data}')+answer,{},/TikZ/],
    ['!![]\n```text\nPRIVATE_VALUE\n```'+answer,{},/TikZ/]
  ])await assert.rejects(plan(root,notes),rule,root);
});
test('opposite callout signs within a named teaching type stay separate',async()=>{
  for(const type of ['scaffold','thinking','method','definition','theorem','attention','conclusion','success']){
    const x=await plan('!![]\n问题。\n\n> [!'+type+']+ 示范\n> 公开信息。\n\n> [!'+type+']- 讲评\n> ![[Key]]',
      {Key:'---\ntype: 解析\n---\nPRIVATE_VALUE'});
    assert.deepEqual(Array.from(x.types),[type]);
    assert.deepEqual(Array.from(x.calls,c=>c.private),[false,true]);
    assert.match(x.pieces.find(p=>p.teacherOnly).text,/PRIVATE_VALUE/);
  }
  const x=await plan('!![]\n题目。\n\n> [!scaffold]- 脚手架\n> 步骤。\n>\n> > [!answer]- 答案\n> > PRIVATE_VALUE');
  assert.deepEqual(Array.from(x.types),['scaffold']);
  assert.match(x.pieces.find(p=>p.teacherOnly).text,/【答案】PRIVATE_VALUE/);
});
test('every numbered question must establish its own protected region, with no change to independent editions',async()=>{
  const manual='!![]\n题一。\n\n未标记的值。\n\n'+q;
  await assert.rejects(plan(manual),/编号题未找到专用框或答案槽/);
  const after=await fixture(manual,{},false).read();
  assert.deepEqual(Array.from(api.mwbHandoutQuestionPlan(after.expandedMarkdown).errors),[]);
  const notes={Q:card+'第一题正文。',R:card+'第二题正文。'+answer};
  await assert.rejects(plan('!![[Q]]\n\n!![[R]]',notes),/编号题未找到/);
  await assert.rejects(plan('![[A]]',{...notes,A:group+'!![[Q]]\n\n!![[R]]'}),/编号题未找到/);
  const marked=await plan('!![]\n答案为 ?{答案：42}。\n\n'+q);
  assert.equal(marked.slots.length,1);
  assert.equal(marked.questionPlan.groups.length,2);
  assert.equal(marked.questionPlan.errors.length,0);
});
test('unmarked reference cards and named questions cannot inherit an adjacent answer',async()=>{
  await assert.rejects(plan(q+'\n\n![[C]]',{C:card+'题目。'}),/参考的题卡/);
  await assert.rejects(plan(q+'\n\n##### 第2题\n\n题目。'),/独立题目未找到/);
  await assert.rejects(plan(q+'\n\n##### 第二道独立题\n\n题目。'),/独立题目未找到/);
  assert.deepEqual(Array.from((await plan(q+'\n\n##### 方法总结\n\n![[K]]',{K:'---\ntype: 知识点\n---\n公理。'})).types),['answer']);
  const n=await plan('!![]\n公开题干。\n\n> [!solution]- 解析\n> ![[A]]',{A:'![[B]]',B:card+'PRIVATE_VALUE'});
  assert.equal(n.types[0],'solution');
  assert.match(n.pieces.find(p=>p.teacherOnly).text,/PRIVATE_VALUE/);
  assert.equal((await plan(q+'\n\n![[C]]',{C:card+'填空 ?{A}。'})).slots.length,1);
});
test('public answer labels are refused in plain prose, lists, pictures, alternate text and TeX',async()=>{
  for(const prose of ['答 案 ： A','- 答：公式','1. 证明：省略','提示 Answer: A',
      '![答案图](plot.png)','$\\text{答案}x=2$','【答案】A','故选 B',
      diagram.replace('\\end','\\node at (1,1) {答案：4};\n\\end')])
    await assert.rejects(plan('!![]\n问题。\n\n'+prose+answer),/未包入/,prose);
  await assert.rejects(plan('!![]\n问题。\n\n![[题目答案图1.png]]'+answer),/疑似答案图/);
  await assert.rejects(plan('!![]\n问题。\n\n![[题目解析1]]'+answer,{'题目解析1':'未声明正文'}),/疑似答案笔记/);
  const trusted=await plan('!![]\n问题。\n\n> [!solution]- 解析\n> ![[题目解析1]]',{'题目解析1':'答案：A'});
  assert.equal(trusted.types.length,1);
});

test('joint rechecks source bytes, role, order and aggregate amplification',async()=>{
  const f=fixture('!![[C]]',{C:card+'题目'+answer});
  const snap=await f.read();
  for(const [from,to] of [['PRIVATE_VALUE','PRIVATE_OTHER'],['题目','其他'],['[!answer]-','[!teacher]-']])
    assert.throws(()=>parse({...snap,expandedMarkdown:snap.expandedMarkdown.replace(from,to)}),/停止/);
  const changed=fixture('!![[C]]',{C:card+'题目'+answer});
  let n=0;
  changed.vault.read=async file=>file.path==='C.md' && ++n===2?file.body.replace('题目','编辑'):file.body;
  await assert.rejects(changed.read(),/内容发生变化/);
  assert.equal(changed.events.size,0);
  const b=fixture('![[A]]\n\n![[A]]',{A:'x'.repeat(500001)});
  await assert.rejects(b.read(),/按引用次数累计/);
  assert.equal(b.events.size,0);
});
test('slot-only, mixed, formula-internal and multi-line aligned expressions have independent ledgers',async()=>{
  const text='!![]\n结果为 ?{PRIVATE_VALUE}。选（!{B}）'+
    '，$x+?{7}=9$，?{$0<t<10$ 且 $t\\ne 5$}。\n\n$$\n\\begin{aligned}y&=x+1\\\\z&=2x\\end{aligned}\n$$';
  const snap=await fixture(text).read(),expected=parse(snap);
  assert.equal(expected.types.length,0);
  assert.deepEqual(Array.from(expected.slots,s=>s.kind),['fill','choice','fill','fill']);
  const projection=api.mwbJointSlotSource(snap.expandedMarkdown,expected);
  assert.equal((projection.match(/data-mwb-s="s[fc]\d"/g)||[]).length,4);
  assert.match(projection,/\$x\+\\?\$<span[^>]+>\$7\$<\/span>\$=9\$/);
  assert.throws(()=>api.mwbJointSlotSource(snap.expandedMarkdown.replace('PRIVATE_VALUE','X'),expected),/答案槽/);
  assert.throws(()=>parse({...snap,expandedMarkdown:snap.expandedMarkdown.replace('PRIVATE_VALUE','X')}),/停止/);
});
test('nested private references remain private and public knowledge cannot substitute for a marked answer',async()=>{
  const key='SecretStart'+answer;
  const intro='> [!definition]+ 定义\n> 公开定义。\n\n';
  const source=intro+'!![]\n题面。\n\n> [!solution]- 分析\n> ![[Key]]';
  const r=await plan(source,{Key:key});
  assert.deepEqual(Array.from(r.types),['solution']);
  assert.equal(r.calls.length,2);assert.equal(r.calls[0].private,false);
  assert.equal(r.calls[1].private,true);
  assert.match(r.pieces.find(p=>p.type==='solution').text,/SecretStart【答案】PRIVATE_VALUE/);
  await assert.rejects(plan(intro+'!![]\n只有题目。'),/教师专用框/);
});
test('TikZ is matched before projection with occurrence and role intact; fences cannot swap',async()=>{
  const second=diagram.replace('2,1','3,2');
  const text='!![]\n题面。\n\n'+diagram+'\n\n> [!solution]- 解析\n'+quoted(second);
  const expected=await plan(text);
  assert.deepEqual(Array.from(expected.diagrams,d=>d.type),['','solution']);
  const converted=api.mwbJointDiagramSource(text,expected);
  assert.equal((converted.match(/data-mwb-joint-figure/g)||[]).length,2);
  assert.doesNotMatch(converted,/tikzpicture/);
  assert.throws(()=>api.mwbJointDiagramSource(text.replace('2,1','3,2'),expected),/顺序或归属/);
  assert.throws(()=>api.mwbJointDiagramSource(text.replace(diagram,''),expected),/数量变化/);
});

test('sized bitmaps retain explicit dimensions through the original and expanded ledgers',async()=>{
  const a=await plan('!![]\n![[stem.png|180]]\n\n> [!answer]- 解答\n> ![示意图|150x90](key.png)');
  const imgs=Array.from(a.pieces).flatMap(p=>Array.from(p.images,i=>[i.name,i.alt,i.width,i.height]));
  assert.deepEqual(imgs,[['stem.png',null,'180',null],['key.png','示意图','150','90']]);
  const f=await fixture('!![]\n![[stem.png|180]]'+answer).read();
  assert.throws(()=>parse({...f,expandedMarkdown:f.expandedMarkdown.replace('|180','|190')}),/展开后/);
  await assert.rejects(plan('!![]\n![[stem.png|180|150|90]]'+answer),/尺寸/);
});
test('a public note can contain distinct private children, including a figure and a slot',async()=>{
  const root='!![]\n题干。\n\n> [!method]+ 方法\n> 公开段 ?{A}。\n>\n> > [!answer]- 答案\n> > PRIVATE_ONE ?{B}\n>\n> 后续公开。\n>\n> > [!solution]- 解析\n> > PRIVATE_TWO\n> >\n'+
   diagram.split('\n').map(x=>'> > '+x).join('\n');
  const snap=await fixture(root).read(),a=parse(snap);
  assert.deepEqual(Array.from(a.calls,c=>[c.type,c.private]),[['method',false],['answer',true],['method',false],['solution',true]]);
  assert.deepEqual(Array.from(a.slots,c=>c.inside),[false,true]);
  assert.equal(a.diagrams[0].teacherOnly,true);
  assert.equal(a.diagrams[0].type,'solution');
  const projected=api.mwbJointSlotSource(api.mwbJointNested(snap.expandedMarkdown),a);
  assert.equal((projected.match(/data-mwb-s="sf0"/g)||[]).length,1);
  assert.equal((projected.match(/data-mwb-s="if1"/g)||[]).length,1);
  await assert.rejects(plan(root.replace('[!answer]-','[!answer]+')),/带减号/);
  await assert.rejects(plan(root.replace('> > PRIVATE_ONE','> > > PRIVATE_ONE')),/嵌套/);
});
test('dense slots count their text, not thousands of duplicate style declarations, within the unchanged limit',async()=>{
  const doc='# 数学专题练习\n\n'+Array.from({length:4599},(_,i)=>{
    const n=String(i+1).padStart(4,'0');
    return '!![]\nOpen'+n+' 计算（!{Secret'+n+'}）。';
  }).join('\n\n')+'\n';
  const e=await plan(doc);
  const compact=api.mwbJointSlotSource(e.questionPlan.markdown,e);
  assert.equal(e.slots.length,4599);
  assert.equal((compact.match(/Secret\d{4}/g)||[]).length,4599);
  assert.equal((compact.match(/data-mwb-s="/g)||[]).length,4599);
  assert(!compact.includes('white-space:nowrap'));
  assert(compact.length<1000000);
  assert.match(api.handoutPlan(compact,'teacher').markdown,/Secret4599/);
  assert.throws(()=>api.handoutPlan(compact.padEnd(1000001),'teacher'),/100 万字符/);
});
test('whole operands next to a slot are safe, missing arguments and open groups are rejected',async()=>{
  const r=await plan('!![]\n先算 $\\frac{x}{2}+\\sqrt{3}=?{7}$，再算 $x^2+?{\\sqrt{3}}=7$。');
  assert.deepEqual(Array.from(r.slots,x=>x.raw),['$7$','$\\sqrt{3}$']);
  for (const tex of ['x^{?{3}}=8','\\frac{3}?{7}','\\sqrt?{4}','x^?{2}'])
    await assert.rejects(plan('!![]\n值为 $'+tex+'$。'),/答案槽/);
});
test('only a stand-alone public bitmap can supply an image-only prompt',async()=>{
  const src='!![]\n![题图](public.png)'+answer;
  assert.equal((await plan(src)).types.length,1);
  await assert.rejects(plan('!![]\n\n> [!answer]- 答案\n> ![私有](answer.png)'),/边界/);
});
test('the overflow reporter may identify an asset by its index and role only',()=>{
  const diagnostic=vm.runInNewContext('('+plugin.match(/function mwbPrintScriptDiagnostic\(error\) \{[\s\S]*?\n\}/)[0]+')');
  const label='第 12 个 TikZ 图（解析）超过 A4 可打印区域，请调整尺寸';
  const clean=diagnostic(new Error(label));
  assert.equal(clean.code,'MWB_PRINT_OVERFLOW');
  assert.equal(clean.message,label);
  for(const value of [label+' PRIVATE_TEXT',label.replace('解析','PRIVATE_TEXT'),label.replace('12','PRIVATE_TEXT')]){
    const report=diagnostic(new Error(value));
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE_TEXT/);
  }
});
test('runMatched preserves committed files on 0/2, 1/2, 2/2 and uncertain write outcomes',async t=>{
  const snap=await fixture(q).read();
  const source=plugin.slice(plugin.indexOf('class MatchedHandoutModal extends PreviewModal'),plugin.indexOf('/* MWB_HANDOUT_EDITOR_START */'));
  const run=async mode=>{
    const writes=new Map(),status={dataset:{},setText(s){this.value=s;}};
    let disposed=false,attempted=0;
    const occupied=p=>mode==='names-exhausted' ||
      (mode==='existing-name' && p==='out/同页讲义_1_教师版.pdf') ||
      (mode==='teacher-claimed' && attempted===1 && p.endsWith('_教师版.pdf'));
    const app={vault:{
      getAbstractFileByPath:p=>occupied(p)?{existing:true}:writes.get(p),
      createBinary:async(p,bytes)=>{
        attempted++;
        if(mode==='fail-first' || (mode==='fail-second' && attempted===2)) throw Error('write failed');
        assert(!occupied(p) && !writes.has(p));writes.set(p,Buffer.from(bytes));
        if(mode==='stored-first-then-failed' && attempted===1)throw Error('first response lost');
        if(mode==='stored-then-failed' && attempted===2) throw Error('acknowledgement lost');
      }
    }};
    const Worker=vm.runInNewContext(source+'\nMatchedHandoutModal',{
      PreviewModal:class {},performance,AbortController,console,OUTPUT_DIR:'out',stamp:()=>1,
      mwbJointSource:api.mwbJointSource,mwbJointStop:reason=>{throw Error(reason);},
      ensureExportFolder:async()=>{},electronWindowConstructor:()=>Object,
      mwbJointPdfPair:async(html,B,types,signal,stats,check)=>{
        assert.deepEqual(Array.from(types),['answer']);
        await check();
        if(mode==='print-failed')throw Error('geometry guard');
        Object.assign(stats,{plans:1,paginations:1,payloadChecked:true,pages:1,verified:2});
        return {student:Buffer.from('student'),teacher:Buffer.from('teacher')};
      }
    });
    const m=Object.assign(new Worker(),{sourceScope:{},sourceSnapshot:snap,markdown:snap.expandedMarkdown,app,status,
      dualReportEl:{empty(){}},setExportBusy(){},dualExportSettings(){return {};},ensureMediaSession(){return {};},
      mediaBindings(){},assertDualExport(job){
        assert.equal(job,this.exportJob);
        if(mode==='stale-after-both' && attempted===2)throw Error('state changed after both saves');
      },assertBindings(){},
      async assertSourceCurrent(){if(mode==='stale-after-save' && attempted===1){this.sourceDirty=true;throw Error('changed');}},
      createDualExportWorker(){return {worker:{async renderMode(){this.jointMeasurement.renders++;this.jointMeasurement.preflights++;},
        ready:true,renderWarnings:[],questionPlan:{groups:[{}]},rendered:{removeAttribute(){}},
        async preparePrintHtml(){return 'html';}},dispose(){disposed=true;}};},
      exportButtons:[{}],finishExport(){},resetMediaSession(){},showDualExportReport(){}});
    await m.runMatched();
    assert(disposed);
    if(mode==='existing-name')assert(Array.from(writes.keys()).every(p=>p.startsWith('out/同页讲义_1_1_')));
    if(mode==='names-exhausted')assert.equal(attempted,0);
    if(mode==='teacher-claimed')assert.equal(attempted,1);
    for(const [p,b] of writes)assert.equal(b.toString(),p.includes('学生')?'student':'teacher');
    return {status:status.value,report:JSON.parse(status.dataset.result),written:writes.size,attempted,
      states:Array.from(m.lastDualExportReport.items,x=>x.state)};
  };
  for(const [mode,outcome,confirmed,written,states] of [
    ['print-failed','failed',0,0,['not-run','not-run']],
    ['names-exhausted','failed',0,0,['not-run','not-run']],
    ['existing-name','complete',2,2,['saved','saved']],
    ['teacher-claimed','interrupted',1,1,['saved','not-run']],
    ['stored-first-then-failed','failed',0,1,['unverified','not-run']],
    ['fail-first','failed',0,0,['unverified','not-run']],
    ['fail-second','interrupted',1,1,['saved','unverified']],
    ['stale-after-save','interrupted',1,1,['saved','not-run']],
    ['stored-then-failed','interrupted',1,2,['saved','unverified']],
    ['stale-after-both','interrupted',2,2,['saved','saved']],
    ['complete','complete',2,2,['saved','saved']]
  ]) await t.test(mode,async()=>{
    const result=await run(mode);
    assert.equal(result.report.outcome,outcome,result.status);
    assert.equal(result.report.saved,confirmed);
    assert.equal(result.written,written);
    assert.deepEqual(result.states,states);
    assert.equal(result.status.includes('写入结果需核实'),states.includes('unverified'));
    if(outcome!=='complete') {assert(result.status.includes(confirmed+'/2'));assert.doesNotMatch(result.status,/已保存两版/);}
  });
});

test('Chromium keeps slot and block geometry, excludes answers, and fails closed on tampering',async t=>{
  const exe=[process.env.CHROME_PATH,'/usr/bin/chromium','/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(x=>x&&fs.existsSync(x));
  if(!exe){if(process.env.CI)throw Error('CI requires Chrome');t.skip('Set CHROME_PATH');return;}
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mwb-joint-regression-'));
  const target=path.join(dir,'test.html');
  try {
    const css=fs.readFileSync(path.join(__dirname,'..','styles.css'),'utf8');
    const script=plugin.slice(plugin.indexOf('function mwbJointLedger('),plugin.indexOf('// Internal capabilities cannot be supplied'));
    const runner=async function() {
      const root=document.querySelector('main');
      const check=(x,msg)=>{if(!x)throw Error(msg);};
      const mustReject=(fn,reason)=>{try{fn();}catch{return;}throw Error(reason);};
      const compact=document.createElement('div');
      const slots=[{kind:'fill',inside:false},{kind:'choice',inside:true}];
      compact.innerHTML='<span data-mwb-s="sf0">X</span><span data-mwb-s="ic0">Y</span>';
      mustReject(()=>mwbJointBindSlots(compact,{slots}),'duplicate/incorrect slot key');
      check(compact.firstChild.getAttribute('data-mwb-s')==='sf0','partial slot mutation');
      compact.lastChild.setAttribute('data-mwb-s','ic1');
      compact.lastChild.setAttribute('title','private');
      mustReject(()=>mwbJointBindSlots(compact,{slots}),'foreign slot attribute');
      compact.lastChild.removeAttribute('title');
      mwbJointBindSlots(compact,{slots});
      check(!compact.querySelector('[data-mwb-s]') && compact.firstChild.matches('.mwb-joint-slot[data-mwb-slot="1"]') &&
        compact.lastChild.matches('.mwb-joint-inner-answer[data-mwb-inner-slot="1"]') &&
        compact.firstChild.style.minWidth==='3em' && compact.lastChild.style.minWidth==='1.4em','wrong binding');
      const graphic='<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24" viewBox="0 0 40 24"><defs><path id="g" d="M 2 2 L 8 8"/></defs><use href="#g"/></svg>';
      const holder=document.createElement('div');holder.innerHTML=graphic;
      const clean=freeze(holder.firstChild,1);
      check(clean.querySelector('use').getAttribute('href')==='#mwb-tz-1-0','IDs not scoped');
      holder.querySelector('use').setAttribute('href','#teacher-only');
      mustReject(()=>freeze(holder.firstChild,2),'external SVG reference accepted');
      const grad='<svg viewBox="0 0 2 2"><defs><linearGradient id="sh"><stop offset="0" stop-color="blue"/></linearGradient></defs><rect width="2" height="2" style="fill:url(#sh); stroke:none"/></svg>';
      holder.innerHTML=grad;
      const shade=freeze(holder.firstChild,5);
      check(shade.querySelector('rect').getAttribute('fill')==='url(#mwb-tz-5-0)' && !shade.querySelector('[style]'),'gradient reference not local');
      for(const paint of ['url(#missing)','url(https://example.org/x)','url(#sh);background:red','url(#sh);fill:red']){
        holder.innerHTML=grad.replace('url(#sh)',paint);
        mustReject(()=>freeze(holder.firstChild,5),'unsupported gradient reference accepted');
      }
      const qcount=48;
      for(let n=1;n<=qcount;n++) {
        const slot=n===1?'<span class="mwb-joint-slot" data-mwb-slot="1" data-mwb-kind="fill" style="display:inline-block;white-space:nowrap;vertical-align:middle;min-width:3em;box-sizing:border-box;border-bottom:1px solid">ANS_SLOT</span>':'';
        const part=n===3?'<p>ANS_LINE</p>'.repeat(70):n===4?
          '<p><span class="mwb-joint-inner-answer" data-mwb-inner-slot="1">ANS_INNER</span></p>':'<p>ANS_BLOCK</p>';
        root.insertAdjacentHTML('beforeend','<section class="mwb-handout-question" data-mwb-question-id="id-'+n+'"><div class="mwb-exam-question-content"><p><span class="mwb-question-index">'+n+'.</span> Public '+n+slot+' after</p><div class="callout" data-callout="answer" data-mwb-joint-id="'+n+'"><div class="callout-title"><div class="callout-title-inner">答案</div></div><div class="callout-content">'+part+'</div></div></div></section>');
      }
      await document.fonts.ready;
      const before=mwbJointLedger(root,qcount);
      const report=paginate(root,false,false,false,false,()=>document.fonts.status==='loaded');
      check(report.batchMeasure?.hits>0 && report.batchMeasure.preciseBlocks>0,'no local precision or no batch');
      check(mwbJointLedger(root,qcount)===before,'content changed while paginating');
      const plan=mwbJointPlan(root,{types:Array(qcount).fill('answer'),slots:1,innerSlots:1});
      check(!/ANS_|callout|data-mwb-slot|data-mwb-joint-id|data-mwb-question-id|答案/.test(plan.student),'answer in student');
      check(plan.teacher.includes('ANS_INNER')&&plan.teacher.includes('ANS_SLOT')&&plan.teacher.includes('ANS_BLOCK'),'teacher content lost');
      check((plan.teacher.match(/ANS_LINE/g)||[]).length===70,'split dropped a line');
      check((plan.student.match(/mwb-joint-gap/g)||[]).length>qcount,'missing fragments');
      root.remove();
      const checks=[];
      for(const role of ['student','teacher']) {
        document.body.insertAdjacentHTML('beforeend',plan[role]);
        const output=document.querySelector('main');
        const audit=mwbJointVerify(output,plan.geometry,role==='student');
        checks.push(audit);
        if(role==='student'){
          const slot=output.querySelector('.mwb-inline-gap');
          slot.setAttribute('data-answer','ANS_ILLEGAL');
          mustReject(()=>mwbJointVerify(output,plan.geometry,true),'private slot attributes accepted');
          slot.removeAttribute('data-answer');
          output.querySelector('.mwb-joint-gap').style.height='1px';
          mustReject(()=>mwbJointVerify(output,plan.geometry,true),'shrunk gap accepted');
        }
        output.remove();
      }
      return checks;
    };
    const html='<!doctype html><meta charset="utf-8"><style>'+css+'</style>'+
      '<main class="mwb-typography mwb-print-document mwb-export-doc" data-mwb-question-policy="strict-h5"></main>'+
      '<script>'+[api.mwbJointBindSlots,api.mwbJointSlotToken,api.mwbJointStop].join(';')+';const paginate='+api.paginatePreviewDocument.toString()+';const freeze='+api.mwbJointFreezeSvg.toString()+';\n'+script+
      '\nconst done=x=>{const el=document.createElement("pre");el.id="mwb-test-results";el.textContent=JSON.stringify(x);document.body.appendChild(el);};'+
      '('+runner.toString()+')().then(done,e=>done({error:e.stack}));</script>';
    fs.writeFileSync(target,html);
    const result=await runChromeDocument(exe,target,path.join(dir,'profile'));
    assert(!result.error,result.error);
    assert.equal(result[0].marks,48);
    assert.equal(result[0].slots,1);
    assert.equal(result[0].fragments,result[1].fragments);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
