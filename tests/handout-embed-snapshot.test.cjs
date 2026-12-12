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
const api = vm.runInNewContext(plugin + '\n({mwbHandoutScope,mwbReadSourceSnapshot,mwbSameSourceSnapshot,mwbWatchSource,mwbHandoutQuestionPlan,handoutPlan,mwbOpenHandoutExportIndex})',context);

function fixture() {
  const file = {path:'lecture/M02.md',extension:'md',body:'##### Example\n\n![[Card]]\n\n##### More\n\nText'};
  const card = {path:'bank/Card.md',extension:'md',body:'Prompt\n\n> [!answer]- Answer\n> Answer from card'};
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
  file.body = '##### 方法总结\n\n方法说明。\n\n![[Card]]\n\n![](../bank/Card.md)\n\n题外讲解。';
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
  const knowledge = await api.mwbReadSourceSnapshot(vault,scope);
  assert.doesNotMatch(knowledge.expandedMarkdown,/mwb-auto-question-number|mwb-embed-end/);
});

test('a method section directly before a card retains its title without an empty strict question group',async () => {
  const {vault,file,card,scope}=fixture();
  card.body='---\ntype: 题卡\n---\n题干。';
  file.body='##### 方法总结\n\n![[Card]]';
  const snapshot=await api.mwbReadSourceSnapshot(vault,scope);
  const plan=api.mwbHandoutQuestionPlan(snapshot.expandedMarkdown);
  assert.deepEqual(Array.from(plan.errors),[]);
  assert.deepEqual(Array.from(plan.headings,h=>h.level),[4,5]);
  assert.equal(plan.groups.length,1);
  assert.match(snapshot.expandedMarkdown,/^#### 方法总结$/m);
});

test('a linked course view fills the preceding question without adding nested question boundaries', async () => {
  const {vault,file,card} = fixture();
  file.body = [
    '##### 例题1 已知 $x=2$，求 $x^2$。', '', '![[Card#课程视图 0]]', '', '> [!method] 方法', '> 课内总结',
    '', '##### 例题2 下一题', '', '下一题题干'
  ].join('\n');
  card.body = [
    '---', 'type: 题卡', '---', '# Card', '',
    '## 课程视图 0', '', '##### 题目', '', '<!-- question: {"view": 0} -->', '',
    '指定题干。', '', '###### 小问', '', '指定小问。', '', '> [!answer]-', '> 参考答案',
    '', '## 课程视图 1', '', '不要印出这一题。'
  ].join('\n');
  const metadataCache = {
    getFirstLinkpathDest:() => card,
    getFileCache:() => ({'#课程视图 0':{start:{line:5,col:0},end:{line:19,col:0}}}),
  };
  const snapshot = await api.mwbReadSourceSnapshot(vault, api.mwbHandoutScope({vault,metadataCache},file));
  const plan = api.mwbHandoutQuestionPlan(snapshot.expandedMarkdown);
  assert.deepEqual(Array.from(plan.errors),[]);
  assert.equal(plan.groups.length,2);
  assert.deepEqual(Array.from(plan.groups, group=>group.answerCount),[1,0]);
  assert.match(snapshot.expandedMarkdown,/已知 \$x=2\$，求 \$x\^2\$。/);
  assert.match(snapshot.expandedMarkdown,/指定题干。[\s\S]*?^###### 小问$/m);
  assert.match(snapshot.expandedMarkdown,/课内总结/);
  assert.doesNotMatch(snapshot.expandedMarkdown,/课程视图|##### 题目|不要印出/);
  assert.doesNotMatch(api.handoutPlan(plan.markdown,'student').markdown,/参考答案/);
  assert.match(api.handoutPlan(plan.markdown,'teacher').markdown,/参考答案/);
});

test('oversized handouts may route the normal A4 command to their declared export index', async () => {
  const {file} = fixture();
  const link = 'README.md#PDF 导出';
  const index = {path:'lecture/README.md',extension:'md'};
  const calls = [];
  const app = {
    metadataCache:{getFirstLinkpathDest:(target,source) => target==='README.md' && source===file.path ? index : null},
    workspace:{openLinkText:(...args) => calls.push(args)},
  };
  const snapshot = {
    expandedMarkdown:'a'.repeat(1000001),
    entries:[{record:{metadata:{mathsemble_export_index:link}}}],
  };
  assert.equal(await api.mwbOpenHandoutExportIndex(app,file,snapshot),true);
  assert.deepEqual(calls,[[link,file.path,true]]);
  assert.equal(await api.mwbOpenHandoutExportIndex(app,file,{...snapshot,expandedMarkdown:'Short'}),false);
  snapshot.entries[0].record.metadata = {};
  assert.equal(await api.mwbOpenHandoutExportIndex(app,file,snapshot),false);
  snapshot.entries[0].record.metadata.mathsemble_export_index = 'Missing.md';
  await assert.rejects(api.mwbOpenHandoutExportIndex(app,file,snapshot),/无法定位分章导出入口/);
});
