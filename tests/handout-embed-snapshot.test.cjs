'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {previewEvidence} = require('../src/export-host.cjs');
const {collectMediaDependencies} = require('../src/assembly-markdown.cjs');

const plugin = fs.readFileSync(path.join(__dirname,'..','main.js'),'utf8');
const obsidian = {Plugin:class {}, Modal:class {}, Notice:class {}, ItemView:class {},
  resolveSubpath:(cache, subpath) => cache[subpath]};
const context = {module:{exports:{}}, require:name => name === 'obsidian' ? obsidian : require(name),
  performance, setTimeout, clearTimeout, console};
const api = vm.runInNewContext(plugin + '\n({mwbHandoutScope,mwbReadSourceSnapshot,mwbSameSourceSnapshot,mwbWatchSource,mwbHandoutQuestionPlan,handoutPlan,withTitles:mwbAssemblyMarkdown.withEmbeddedCardTitles})',context);

function fixture() {
  const file = {path:'lecture/M02.md',extension:'md',body:'##### Example\n\n!![[Card]]\n\n##### More\n\nText'};
  const card = {path:'bank/Card.md',extension:'md',body:'---\ntype: 题卡\n---\nPrompt\n\n> [!answer]- Answer\n> Answer from card'};
  const files = new Map([file,card].map(item => [item.path,item]));
  const events = new Map();
  const vault = {
    read:async item => item.body, getAbstractFileByPath:key => files.get(key),
    on(event,handler) { events.set(event,handler); return event; },
    offref(event) { events.delete(event); }
  };
  const app = {vault, metadataCache:{getFirstLinkpathDest:name => ['Card','../bank/Card.md'].includes(name) ? card : null}};
  return {vault,file,card,events,scope:api.mwbHandoutScope(app,file)};
}

test('handout snapshot renders both editions from expanded text and archives both original sources',async () => {
  const {vault,file,card,scope} = fixture();
  const snapshot = await api.mwbReadSourceSnapshot(vault,scope);
  assert.deepEqual(Array.from(snapshot.entries,e => e.record.markdown),[file.body,card.body]);
  const student = api.handoutPlan(snapshot.expandedMarkdown,'student');
  assert.equal(student.solutionCount,1);
  assert.doesNotMatch(student.markdown,/Answer from card|!\[\[Card/);
  assert.match(api.handoutPlan(snapshot.expandedMarkdown,'teacher').markdown,/Answer from card/);
  const evidence = previewEvidence({sourceSnapshot:snapshot},collectMediaDependencies);
  assert.equal(evidence.sources.length,2);
  assert.equal(evidence.declaredDependencies.length,0);
  const generatedHeading = snapshot.expandedMarkdown.split('\n').indexOf('##### More');
  assert.equal(snapshot.rootLines[generatedHeading],file.body.split('\n').indexOf('##### More')+1);
  card.body = card.body.replace('from','FROM');
  const reread = await api.mwbReadSourceSnapshot(vault,scope);
  assert.equal(api.mwbSameSourceSnapshot(snapshot,reread),false);
  assert.match(reread.expandedMarkdown,/Answer FROM card/);
});

test('a Markdown note embed is archived as source while ordinary images remain media dependencies',async () => {
  const {vault,file,scope} = fixture();
  file.body = '![](../bank/Card.md)\n\n![[photo.png]]';
  const snapshot = await api.mwbReadSourceSnapshot(vault,scope);
  const evidence = previewEvidence({sourceSnapshot:snapshot},collectMediaDependencies);
  assert.equal(evidence.sources.length,2);
  assert.deepEqual(Array.from(evidence.declaredDependencies,item => item.target),['photo.png']);
});

test('changing an embedded note during capture invalidates the complete snapshot',async () => {
  const {vault,card,scope,events} = fixture();
  let reads = 0;
  vault.read = async item => {
    if (item === card && ++reads === 1) events.get('modify')(card);
    return item.body;
  };
  await assert.rejects(api.mwbReadSourceSnapshot(vault,scope),/发生变化/);
  assert.equal(events.size,0);
});

test('a block link selecting a line inside a hidden answer retains its enclosing Callout',async () => {
  const {vault,file,card} = fixture();
  file.body = '![[Card#^step]]';
  card.body = '> [!answer]- Standard\n> Do not print in the student edition. ^step';
  const metadataCache = {getFirstLinkpathDest:() => card, getFileCache:() => ({
    '#^step':{start:{line:1,col:2},end:{line:1,col:card.body.split('\n')[1].length}}
  })};
  const snapshot = await api.mwbReadSourceSnapshot(vault,api.mwbHandoutScope({vault,metadataCache},file));
  assert.doesNotMatch(api.handoutPlan(snapshot.expandedMarkdown,'student').markdown,/Do not print/);
  assert.match(api.handoutPlan(snapshot.expandedMarkdown,'teacher').markdown,/Do not print/);
});

test('direct handout identifies legacy type: 题卡 from the saved file and bounds each occurrence before later prose', async () => {
  const {vault,file,card,scope} = fixture();
  card.body = '---\ntype: 题卡\n---\n题干。\n\n> [!answer]-\n> 参考答案';
  file.body = '##### 方法总结\n\n方法说明。\n\n!![[Card]]\n\n!![](../bank/Card.md)\n\n题外讲解。';
  const snapshot = await api.mwbReadSourceSnapshot(vault,scope);
  const lines = snapshot.expandedMarkdown.split('\n');
  const plan = api.mwbHandoutQuestionPlan(snapshot.expandedMarkdown);
  assert.deepEqual(Array.from(plan.errors),[]);
  assert.equal(plan.groups.length,3);
  assert.deepEqual(Array.from(plan.groups.slice(1),group=>lines[group.start]),[
    '##### <span class="mwb-auto-question-number">1.</span>', '##### <span class="mwb-auto-question-number">2.</span>']);
  assert.deepEqual(Array.from(plan.groups.slice(1),group=>snapshot.rootLines[group.start]),[5,7]);
  assert.ok(plan.groups.at(-1).end < lines.indexOf('题外讲解。'));
  assert.doesNotMatch(api.handoutPlan(plan.markdown,'student').markdown,/参考答案/);
  assert.equal((api.handoutPlan(plan.markdown,'teacher').markdown.match(/参考答案/g)||[]).length,2);
  card.body = '---\ntype: 知识点\n---\n知识说明';
  file.body=file.body.replace(/!!/g,'!');
  const knowledge = await api.mwbReadSourceSnapshot(vault,scope);
  assert.doesNotMatch(knowledge.expandedMarkdown,/mwb-auto-question-number|mwb-embed-end/);
});

test('a method section directly before a card retains its title without an empty strict question group',async () => {
  const {vault,file,card,scope}=fixture();
  card.body='---\ntype: 题卡\n---\n题干。';
  file.body='##### 方法总结\n\n!![[Card]]';
  const snapshot=await api.mwbReadSourceSnapshot(vault,scope);
  const plan=api.mwbHandoutQuestionPlan(snapshot.expandedMarkdown);
  assert.deepEqual(Array.from(plan.errors),[]);
  assert.deepEqual(Array.from(plan.headings,h=>h.level),[5,5]);
  assert.equal(plan.groups.length,1);
  assert.match(snapshot.expandedMarkdown,/^##### 方法总结$/m);
});

test('saved handout maps each embedded H5 to frozen source metadata and projects the prompt once per edition',async()=>{
  const {vault,file,card,scope}=fixture();
  file.body='---\ntitle: 引用卷\n---\n!![[Card]]\n\n##### 例题2 外层标记\n!![[Card]]';
  card.body='---\ntype: 题卡\nsource: 来源甲\nmethods: [方法甲, 方法乙]\n---\n# 非题标\n\n##### 例3 填入 ?{独有答案}。\n\n> [!answer]-\n> 独有解析。';
  const snap=await api.mwbReadSourceSnapshot(vault,scope),cards=snap.embeddedCards,strict=api.mwbHandoutQuestionPlan(snap.expandedMarkdown);
  assert.equal(cards.length,2);assert.equal(strict.groups.length,2);
  assert.deepEqual(Array.from(cards,c=>c.line),Array.from(strict.groups,g=>g.start+1));
  assert.strictEqual(cards[0].metadata,snap.entries[1].record.metadata);
  assert.strictEqual(cards[0].metadata,cards[1].metadata);assert(Object.isFrozen(cards[0].metadata.methods));
  assert.equal(cards[0].metadata.source,'来源甲');assert.equal(snap.entries.length,2);
  for(const show of [true,false]) {
    const markdown=api.withTitles(strict.markdown,cards,show);
    for(const mode of ['student','teacher']) {
      const output=api.handoutPlan(markdown,mode).markdown;
      assert.equal(output.split('填入').length-1,2);
      assert.equal(output.includes('独有答案'),mode==='teacher');
      assert.equal(output.includes('独有解析'),mode==='teacher');
      assert(!output.includes('方法甲')&&!output.includes('来源甲'));
    }
  }
  card.body=card.body.replace('来源甲','来源乙');
  assert.equal(api.mwbSameSourceSnapshot(snap,await api.mwbReadSourceSnapshot(vault,scope)),false);
  assert.equal(cards[1].metadata.source,'来源甲');
});

test('saved lecture collects group-local ordinals separately and projects answers out of the student view',async()=>{
  const lesson={path:'lecture/L.md',extension:'md',
    body:'##### 例题\n\n!![[Direct]]\n\n## 随讲练习\n\n> [!note]- 展开过关练\n> ![[P44]]'};
  const group={path:'practice/P44.md',extension:'md',body:
    '---\ntype: 试卷\n---\n\n## 随讲题\n\n!![[Grouped]]\n\n![[Reference]]\n\n[[Direct|原卷题]]'};
  const direct={path:'bank/Direct.md',extension:'md',body:'---\ntype: 题卡\n---\n题干甲。'};
  const grouped={path:'bank/Grouped.md',extension:'md',
    body:'---\ntype: 题卡\n---\n题干乙，求 ?{保密填空值}。\n\n> [!answer]- 答案\n> 保密教师解答。'};
  const reference={path:'bank/Reference.md',extension:'md',body:'---\ntype: 题卡\n---\n只作背景资料的题干。\n\n> [!answer]- 答案\n> 背景资料答案不应出现在学生版。'};
  const all=[lesson,group,direct,grouped,reference];
  const files=new Map(all.map(item=>[item.path,item]));
  const vault={read:async item=>item.body,getAbstractFileByPath:p=>files.get(p)};
  const cache={getFirstLinkpathDest:key=>all.find(item=>item.path.split('/').at(-1)===key+'.md')};
  const snap=await api.mwbReadSourceSnapshot(vault,api.mwbHandoutScope({vault,metadataCache:cache},lesson));
  assert.deepEqual(Array.from(snap.embeddedCards,row=>row.path),[direct.path]);
  assert.equal(snap.questionSets.length,1);
  const set=snap.questionSets[0];
  assert.equal(set.path,group.path);
  assert.deepEqual(Array.from(set.questions,row=>[row.path,row.ordinal]),[[grouped.path,1]]);
  assert.ok(Object.isFrozen(snap.questionSets) && Object.isFrozen(set) &&
    Object.isFrozen(set.questions) && Object.isFrozen(set.questions[0]));
  assert.match(snap.expandedMarkdown,/mwb-question-set-number/);
  const student=api.handoutPlan(snap.expandedMarkdown,'student').markdown;
  assert.match(student,/题干乙/); assert.match(student,/只作背景资料的题干/);
  assert.doesNotMatch(student,/保密教师解答|保密填空值|背景资料答案|ms:question-set/);
  const teacher=api.handoutPlan(snap.expandedMarkdown,'teacher').markdown;
  assert.match(teacher,/保密教师解答/); assert.match(teacher,/背景资料答案/);
});



test('saved single card reference has independent optional H6 title and no ordinal',async()=>{
  const {vault,file,card,scope}=fixture();
  file.body='![[Card]]\n\n!![[Card]]';
  card.body='---\ntype: 题卡\n---\n##### 题卡来源标题\n\n题干。';
  const snap=await api.mwbReadSourceSnapshot(vault,scope);
  const refs=snap.quotedCardTitles,qs=snap.embeddedCards;
  assert.equal(refs.length,1); assert.equal(qs.length,1);
  assert.ok(refs[0].reference && refs[0].standaloneReference);
  assert.doesNotMatch(snap.expandedMarkdown,/题卡来源标题/);
  const onlyRefs=api.withTitles(snap.expandedMarkdown,refs,true);
  assert.match(onlyRefs,/^###### 题卡来源标题$/m);
  assert.doesNotMatch(onlyRefs,/mwb-auto-question-number[^\n]+题卡来源标题/);
  const onlyQuestions=api.withTitles(snap.expandedMarkdown,qs,true);
  assert.doesNotMatch(onlyQuestions,/^###### 题卡来源标题$/m);
  assert.match(onlyQuestions,/mwb-auto-question-number[^\n]+题卡来源标题/);
  for(const md of [onlyRefs,onlyQuestions])
    assert.equal((md.match(/mwb-auto-question-number/g)||[]).length,1);
});
