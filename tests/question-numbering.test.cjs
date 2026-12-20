'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {expandHandoutEmbeds,planQuestionNumbers} = require('../src/handout-embeds.cjs');
const path = 'handout.md';
const cards = {
  '甲.md':'---\ntype: 题卡\n---\n##### 题卡标题\n题干甲。',
  '乙.md':'---\ntype: 题卡\n---\n题干乙。',
  '材料.md':'![[乙]]\n<!-- 题目 -->\n摘录。',
  'a b.md':'---\ntype: 题卡\n---\n题干丙。',
  'fig.png':''
};
const host = {
  resolveLink(link) {
    const name = link in cards ? link : link+'.md';
    return name in cards ? {path:name} : null;
  },
  isQuestionFile(file) { return host.isQuestionNote(cards[file.path]); },
  isQuestionNote(text) { return text.startsWith('---\ntype: 题卡'); },
  readFile(file) { return cards[file.path]; },
  selectSubpath() { return '节选。'; }
};
const mark = '!![]';
async function agree(lines,expected,separator='\n') {
  const original=lines.join(separator);
  const plan=planQuestionNumbers(original,path,host);
  const render=await expandHandoutEmbeds(original,path,host);
  assert.deepEqual(plan.warnings,render.warnings);
  const mapping=plan.questions.map(q=>[q.start,q.ordinal]);
  assert.deepEqual(mapping,expected.map((start,i)=>[start,i+1]));
  const observed=render.markdown.split(/\r?\n/).flatMap((line,i)=>{
    const number=/^##### <span class="mwb-auto-question-number">(\d+)\.<\/span>/.exec(line);
    return number ? [[render.rootLines[i]-1,Number(number[1])]] : [];
  });
  assert.deepEqual(observed,mapping);
  assert.deepEqual(render.embeddedCards.map(card=>card.path),plan.questions.filter(q=>q.kind==='embedded').map(q=>q.path));
  for (const line of lines.filter(line=>/^##### /.test(line))) assert.ok(render.markdown.includes(line));
  return {plan,render};
}
test('seven-section flow preserves empty headings, optional badges, repeated cards and literal references',async()=>{
  const lines=['## 知识梳理','##### 【辨析1】','!![[甲]]','## 条件转化','##### 【转化1】','## 题型归纳',
    '##### 【例1】',mark,'','比较。','###### 小问','------','> [!answer]-','> 结果。','##### 【变式1-1】','!![[甲]]',
    '## 综合应用','##### 【综合1】','手写但没有标记。','## 独立检测','!![[乙]]','## 课堂回顾','与例1相比。','## 课后练习','（选做）','!![[甲|题卡]]'];
  const {plan,render}=await agree(lines,[2,7,15,20,25],'\r\n');
  assert.deepEqual(plan.questions[1],{kind:'manual',ordinal:2,start:7,promptStart:9,end:14});
  assert.match(render.markdown,/与例1相比。/);
  assert.deepEqual(plan.warnings,[]);
  await agree(lines.slice(3),[4,12,17,22]);
  await agree(['!![[乙]]',...lines.slice(0,15),...lines.slice(16)],[0,3,8,20,25]);
});
test('only independent root cards and exact manual markers survive token and path filtering',async()=>{
  const lines=['---','title: ![[甲]]','---','~~~md',mark,'![[乙]]','~~~','$$',mark,'![[甲]]','$$',
    '%%',mark,'![[乙]]','%%','> [!example]','> ![[甲]]','> '+mark,'- 材料','  ![[甲]]','  '+mark,
    '![[材料]]','![[甲#^block]]','![[乙#节选]]','![[fig.png]]','<!--题目-->','说明 '+mark,'<div>','![[甲]]','</div>',
     '!![](<a%20b.md> "别名")',mark,'$$','2+3=5','$$','!![[甲]]'];
  const {plan}=await agree(lines,[30,31,35]);
  assert.equal(plan.questions[1].promptStart,32);
  assert.equal(plan.questions[1].end,35);
  assert.deepEqual(planQuestionNumbers('文本 ![[乙]]\n![[甲]] 其他',path,host).questions,[]);
});
test('invalid empty manual markers do not consume positions, including one before a real card',async()=>{
  const {plan,render}=await agree([mark,'',mark,'!![[甲]]',mark,'#####','##### 【例3】',mark,'题干',mark],[3,7]);
  assert.equal(plan.warnings.length,4);
  assert.ok(plan.warnings[0].includes('第 1 行'));
  assert.doesNotMatch(render.markdown,/<!-- 题目 -->/);
  assert.deepEqual(planQuestionNumbers(mark+'\n~~~\n![[乙]]',path,host).questions,[]);
});
test('no embed or H5 is required for a manual question',async()=>{
  const {plan}=await agree([mark,'首题',mark,'第二题','### 结束'],[0,2]);
  assert.deepEqual(plan.questions.map(q=>q.end),[2,4]);
});
test('an answer or solution alone cannot turn an empty marker into a question',async()=>{
  const {plan}=await agree([mark,'> [!answer]-','> 只有答案。','>','> [!solution]-','> 只有解析。','!![[乙]]'],[6]);
  assert.equal(plan.warnings.length,1);
});
