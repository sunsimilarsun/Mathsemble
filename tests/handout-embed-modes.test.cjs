'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path').posix;
const {expandHandoutEmbeds,planQuestionNumbers} = require('../src/handout-embeds.cjs');
const entry = 'lesson/数列.md';
const card = (name) => '---\ntype: 题卡\n---\n##### 题卡 '+name+'\n\n'+name+'题干\n\n> [!answer]- 解答\n> '+name+'隐答案';
const ps = '---\ntype: 试卷\n---\n';
function host(files) {
  const reads=[];
  const resolveLink = (link, origin) => {
    for (const candidate of [path.join(path.dirname(origin),link),link,...Object.keys(files).filter(f=>path.basename(f,'.md')===link)]) {
      for (const found of [candidate,candidate+'.md']) if (Object.hasOwn(files,found)) return {path:found,extension:path.extname(found).slice(1)};
    }
  };
  const isQuestionNote=text=>/^type: ?题卡$/m.test(text);
  const selectSubpath=(_,text,part)=>{
    const lines=text.split('\n'),start=lines.findIndex(s=>s.replace(/^#+ +/,'')===part.slice(1));
    if(start<0)return null;
    const level=lines[start].match(/^#+/)[0].length;
    let end=start+1;
    while(end<lines.length && !(lines[end].match(/^#+(?= )/)?.[0].length<=level))end++;
    return lines.slice(start,end).join('\n');
  };
  return {reads,resolveLink,isQuestionNote,selectSubpath,isQuestionFile:f=>isQuestionNote(files[f.path]),
    readFile:f=>{reads.push(f.path);return files[f.path];}};
}
const local = markdown => [...markdown.matchAll(/class="mwb-question-set-number">(\d+)\./g)].map(m=>m[1]);
const root = markdown => [...markdown.matchAll(/class="mwb-auto-question-number">(\d+)\./g)].map(m=>m[1]);

test('same source card displayed via single bang twice and explicitly numbered once; knowledge stays unnumbered',async()=>{
  const opts=host({'Q.md':card('甲'),'N.md':'---\ntype: 知识点\n---\n## 保留\n知识卡'});
  const md='![[Q]] <!-- ms:question -->\n![[N#保留]]\n!![[Q]]\n![[Q]]';
  const expanded=await expandHandoutEmbeds(md,entry,opts);
  assert.deepEqual(root(expanded.markdown),['1']);
  assert.deepEqual(planQuestionNumbers(md,entry,opts).questions.map(q=>q.ordinal),[1]);
  assert.equal(expanded.markdown.match(/甲题干/g).length,3);
  assert.deepEqual(expanded.quotedCardTitles.map(c=>[c.reference,c.standaloneReference]),[[true,true],[true,true]]);
  assert.ok(expanded.quotedCardTitles.every(c=>expanded.markdown.split('\n')[c.line-1]===''));
  assert.equal(expanded.markdown.match(/\[!answer\]/g).length,3);
  assert.match(expanded.markdown,/知识卡/);
  assert.deepEqual(opts.reads,['Q.md','N.md']);
  assert.doesNotMatch(expanded.markdown,/<!-- ms:/);
});
test('folded set expands exactly one nested question layer with its own sequence and leaves ordinary single references unnumbered',async()=>{
  const opts=host({'Q1.md':card('甲'),'Q2.md':card('乙'),'Q3.md':card('丙'),
    'group.md':ps+'## 原卷\n![[Q3]]\n\n## 【随讲检测与巩固】\n### 检测\n!![[Q1]]\n\n[[Q3|第九题]]\n\n!![[Q2]]\n\n> [!teacher]- 说明\n> !![[Q3]]\n\n![[Q3]]\n\n!![]\n手写附题\n\n> [!answer]-\n> 手写的答案\n\n## 另组\n![[Q3]]'});
  const md= '!![[Q3]]\n\n> [!note]- 点开\n> ![[group#【随讲检测与巩固】]]\n\n!![[Q3]]';
  const result=await expandHandoutEmbeds(md,entry,opts);
  assert.deepEqual(root(result.markdown),['1','2']);
  assert.deepEqual(local(result.markdown),['1','2','3']);
  assert.equal(result.embeddedCards.length,2);
  assert.equal(result.questionSets[0].visible,true);
  assert.deepEqual(result.questionSets[0].questions.map(q=>[q.ordinal,q.path,q.sourceLine]),[[1,'Q1.md',9],[2,'Q2.md',13],[3,undefined,20]]);
  assert.match(result.markdown,/^> \[!answer\]- 解答/m);
  assert.match(result.markdown,/^> \[!teacher\]- 说明/m);
  assert.match(result.markdown,/第九题/);
  assert.doesNotMatch(result.markdown,/原卷|另组/);
  assert.equal(result.rootLines.length,result.markdown.split('\n').length);
});
test('a group embedded in a private callout stays outside public numbering',async()=>{
  const opts=host({'Q.md':card('甲'),'test.md':ps+'!![[Q]]'});
  const md='> [!teacher]- 内参\n> > [!note]- 内部\n> > ![[test]]\n\n!![[Q]]';
  const result=await expandHandoutEmbeds(md,entry,opts);
  assert.deepEqual(root(result.markdown),['1']);
  assert.deepEqual(local(result.markdown),[]);
  assert.equal(result.questionSets[0].visible,false);
  assert.deepEqual(result.questionSets[0].questions,[]);
  assert.match(result.markdown,/> > > \[!answer\]/);
});
test('course views and exact stable part IDs are accepted as explicit questions, but answers are never valid fragments',async()=>{
  const stem='---\ntype: 题卡\n---\n# 题卡\n<!-- mathsemble:stem -->\n共同题干\n<!-- mathsemble:end -->\n<!-- mathsemble:part a -->\n指定小问\n\n> [!answer]-\n> 只含该小问的答案\n<!-- mathsemble:end -->\n<!-- mathsemble:part b -->\n不应出现的另一问\n<!-- mathsemble:end -->';
  const view='## 课程视图 2\n\n可作答的视图题面';
  const opts=host({'Parts.md':stem,'View.md':card('乙')+'\n\n'+view});
  const md='!![[Parts#^a]]\n!![[View#课程视图 2]]';
  const result=await expandHandoutEmbeds(md,entry,opts);
  assert.deepEqual(root(result.markdown),['1','2']);
  assert.match(result.markdown,/共同题干[\s\S]*指定小问[\s\S]*\[!answer\]/);
  assert.match(result.markdown,/可作答的视图题面/);
  assert.doesNotMatch(result.markdown,/不应出现的另一问/);
  await assert.rejects(expandHandoutEmbeds('!![[Parts#答案]]',entry,opts),/仅接受题卡/);
  await assert.rejects(expandHandoutEmbeds('!![[Parts#^bad]]',entry,opts),/稳定片段已缺失.*Parts/);
});
test('literal and standalone prior-line markers do not activate roles; nested group/cycle errors show full path',async()=>{
  const opts=host({'Q.md':card('甲'),'A.md':ps+'![[B]]','B.md':ps+'!![[Q]]',
    'C.md':ps+'![[C]]'});
  const literal=['~~~markdown','!![[missing]] <!-- ms:question-set -->','~~~','<!-- ms:card -->','!![[Q]]'].join('\n');
  const result=await expandHandoutEmbeds(literal,entry,opts);
  assert.deepEqual(root(result.markdown),['1']);
  assert.equal(result.questionSets.length,0);
  assert.ok(result.markdown.includes('!![[missing]] <!-- ms:question-set -->'));
  await assert.rejects(expandHandoutEmbeds('![[A]]',entry,opts),/超出两层.*B.*数列.md → A.md/);
  await assert.rejects(expandHandoutEmbeds('![[C]]',entry,opts),/循环嵌入.*数列.md.*C.md/);
  await assert.rejects(expandHandoutEmbeds('!![[B]]',entry,opts),/仅接受题卡/);
});
test('duplicate canonical targets survive and are reported without changing numbering',async()=>{
  const opts=host({'Q.md':card('甲'),'B.md':ps+'!![[Q]]\n!![[Q.md|别名]]'});
  const result=await expandHandoutEmbeds('![[B]]',entry,opts);
  assert.deepEqual(local(result.markdown),['1','2']);
  assert.match(result.warnings.join('\n'),/同题重复.*Q.md.*B.md:4、5/);
});

test('lifting a public set does not publish adjacent folded callout notes',async()=>{
  const opts=host({'Q.md':card('甲'),'B.md':ps+'!![[Q]]'});
  const md='> [!note]- 课次\n> 折叠前注\n> ![[B]]\n> 折叠后注';
  const result=await expandHandoutEmbeds(md,entry,opts);
  assert.match(result.markdown,/^> \[!note\]- 课次\n> 折叠前注/m);
  assert.match(result.markdown,/^###### <span class="mwb-question-set-number">1\./m);
  assert.match(result.markdown,/^> \[!note\]- 课次\n> 折叠后注/m);
});

test('manual !![] accepts an inline stem and maps subsequent source lines; old standalone marker remains readable',async()=>{
  const opts=host({'Q.md':card('甲'),'Fig.canvas':''});
  const md='!![] 手写题题干\n\n> [!answer]-\n> 答案\n\n<!-- 题目 -->\n仍能读旧题\n\n![[Fig.canvas]]\n!![[Q]]';
  const forecast=planQuestionNumbers(md,entry,opts);
  const result=await expandHandoutEmbeds(md,entry,opts);
  assert.deepEqual(root(result.markdown),['1','2','3']);
  assert.deepEqual(forecast.questions.map(q=>[q.start,q.promptStart]),[[0,0],[5,6],[9,9]]);
  const lines=result.markdown.split('\n');
  assert.equal(result.rootLines[lines.indexOf('手写题题干')],1);
  assert.equal(result.rootLines[lines.findIndex(line=>line.includes('3.</span>'))],10);
  assert.match(result.markdown,/手写题题干/);
  assert.match(result.markdown,/!\[\[Fig.canvas\]\]/);
  assert.doesNotMatch(result.markdown,/!!\[\]|<!-- 题目 -->/);
  await assert.rejects(expandHandoutEmbeds('!![[Fig.canvas]]',entry,opts),/须是库内 Markdown/);
  await assert.rejects(expandHandoutEmbeds('!!![[Q]]',entry,opts),/只能使用一个 ! 或两个 !!/);
});
