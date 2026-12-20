'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/handout-edit.cjs');
const {openHandoutEditor} = require('../src/handout-edit-ui.cjs');

const bank = ['甲','乙','丙'].map(label => ({label,path:'题库/'+label+'.md',detail:'高中数学 · '+label}));
function handout(text, line, choices, selection = null) {
  let result = text, calls = 0, lists = 0;
  const menus = [], notices = [];
  const context = {
    text, line, selection, sourcePath:'讲义/本课.md', core,
    listEmbeds:() => core.listEmbeds(text),
    resolveQuestion:target => bank.find(q => q.label === target || q.path === target+'.md') || null,
    listQuestions:async () => { lists++; return bank; },
    targetFor:q => q.path.slice(0,-3),
    choose:async (title, items) => {
      menus.push({title,items});
      assert.ok(choices.length, 'Unexpected menu '+title);
      const answer = choices.shift();
      if (answer === null) return null;
      const item = typeof answer === 'function' ? answer(items) : items.find(x => x.label === answer);
      assert.ok(item, title+' did not contain '+String(answer));
      return item;
    },
    notice:msg => notices.push(msg),
    apply:patch => {
      assert.equal(result,text,'Only the original editor text may receive the patch');
      calls++;
      result=text.slice(0,patch.from)+patch.insert+text.slice(patch.to);
    }
  };
  return {context,menus,notices,run:async () => {
    const applied=await openHandoutEditor(context);
    assert.equal(choices.length,0);
    return {applied,text:result,calls,lists};
  }};
}

test('空讲义和引用块中的空行可以直接加入题卡，无需选择不存在的题位', async () => {
  for (const [text,line,expected] of [['',0,'![[题库/甲]]'],['> [!example]\n> ',1,'> [!example]\n> ![[题库/甲]]']]) {
    const h=handout(text,line,['在光标处加题','甲']);
    assert.deepEqual(await h.run(),{applied:true,text:expected,calls:1,lists:1});
    assert.deepEqual(h.menus[0].items.map(x=>x.id),['insert']);
  }
});

test('在普通光标行前后加题，取消时原文不动', async () => {
  for (const [choice,expected] of [['放到光标行之前','![[题库/乙]]\n课堂导语'],['放到光标行之后','课堂导语\n![[题库/乙]]'],[null,'课堂导语']]) {
    const h=handout('课堂导语',0,['在光标处加题','乙',choice]);
    const result=await h.run();
    assert.equal(result.text,expected);
    assert.equal(result.calls,choice === null ? 0 : 1);
  }
});

test('顶格题卡后有教师点拨时，新题加入点评之后且处于引用块之外', async () => {
  const initial='### 例1　条件方向\n\n只做第一问。\n\n![[甲]]\n\n> [!teacher]- 点拨\n> 与学生核对理由。';
  const h=handout(initial,4,['在光标处加题','乙','放到这道题及其后续文字之后']);
  assert.equal((await h.run()).text,initial+'\n\n![[题库/乙]]');
});

test('换题优先当前出现位置，方法之后的真实点评与前导语均可在提交前核对', async () => {
  const initial=['![[甲]]','### 例2　推出方向','先完成第（1）问。','![[甲]]',
    '> [!method] 判断方法','> '+ '方法原文。'.repeat(47),'> 再检查第二个方向。',
    '> [!teacher]- 教师点拨','> 第（1）问用相切定义，不要交换推出方向。','## 后续','![[图.png]]'].join('\n');
  const pickCurrent=items=>{
    assert.deepEqual(items.map(x=>x.group.line),[3,0]);
    assert.match(items[0].detail,/光标所在题/);
    assert.match(items[0].detail,/第（1）问用相切定义/);
    return items[0];
  };
  const pickNew=items=>{
    assert.deepEqual(items.map(x=>x.label),['乙','丙']);
    return items[0];
  };
  for(const confirmed of [true,false]){
    const confirm=items=>{
      assert.match(items[0].detail,/题前导语.*先完成第（1）问/);
      assert.match(items[0].detail,/题后文字.*第（1）问用相切定义/);
      return items[0];
    };
    const h=handout(initial,3,['替换讲义中的题卡',pickCurrent,pickNew,confirmed?confirm:null]);
    const result=await h.run();
    assert.equal(result.text,confirmed?initial.replace('问。\n![[甲]]','问。\n![[题库/乙]]'):initial);
    assert.equal(result.calls,confirmed?1:0);
  }
});

test('选中整个题组移动到另一题之前，目标题的 H3、导语、题卡、点拨保持相邻', async () => {
  const a=['### 例1　充分条件','先观察能否推出。','![[甲]]','> [!teacher]- 点拨','> 检查反例。'];
  const b=['### 例2　必要条件','![[乙]]','> [!teacher]- 点拨','> 保留本题点评。'];
  const initial=[...a,...b,'## 检测','![[丙]]'].join('\n');
  const h=handout(initial,8,['移动选中的完整行',items=>items.find(x=>x.group?.question.label==='甲'),
    '放到「例1　充分条件」及其导语之前'],{startLine:5,endLine:8});
  const result=await h.run();
  assert.equal(result.text,[...b,...a,'## 检测','![[丙]]'].join('\n'));
  assert.equal(result.lists,0);
});

test('导航锚点、来源注释与标题一起界定目标题；上一题的点拨在锚点前结束', async () => {
  const a=['##### 例1','![[甲]]','> [!teacher]-','> 查看甲的点评。'];
  const b=['<a id="merge-b"></a>','','<!-- {"id":"B"} -->','','##### 例2','![[乙]]'];
  const c=['<a id="merge-c"></a>','','<!-- {"id":"C"} -->','##### 例3','![[丙]]'];
  const initial=[...a,...b,...c].join('\n');
  for(const [target,placement] of [
    [items=>items.find(x=>x.group?.question.label==='乙'),'放到「例2」及其导语之前'],
    [items=>items.find(x=>x.label==='例2'&&!x.group),'放到标题之前'],
    [items=>items.find(x=>x.group?.question.label==='甲'),'放到这道题及其后续文字之后']
  ]) {
    const h=handout(initial,13,['移动选中的完整行',target,placement],{startLine:10,endLine:14});
    const {text}=await h.run();
    assert.ok(text.indexOf('查看甲的点评。')<text.indexOf('id="merge-c"'));
    assert.ok(text.indexOf('![[丙]]')<text.indexOf('id="merge-b"'));
    assert.ok(text.includes(b.join('\n')));
  }
});

test('未选文字时只移动所选题卡引用；取消目标或方位不会修改原稿', async () => {
  const initial=['## 题组甲','![[甲]]','保留甲的提示。','## 题组乙','![[乙]]'].join('\n');
  for(const [choices,applied] of [
    [['移动一处题卡引用','甲',null],false],
    [['移动一处题卡引用','甲','题组乙',null],false],
    [['移动一处题卡引用','甲','题组乙','放到该标题的小节末尾'],true]
  ]) {
    const h=handout(initial,1,choices);
    const result=await h.run();
    assert.equal(result.text,applied?'## 题组甲\n保留甲的提示。\n## 题组乙\n![[乙]]\n![[甲]]':initial);
    assert.equal(result.calls,applied?1:0);
  }
});

test('未解析的知识、图片与代码中的假题卡不进入原处选项；无候选正常退出', async () => {
  const initial='~~~md\n### 示例\n![[甲]]\n~~~\n![[图.png]]\n![[知识]]';
  const h=handout(initial,4,['在光标处加题']);
  h.context.listQuestions=async()=>[];
  assert.equal((await h.run()).calls,0);
  assert.deepEqual(h.menus[0].items.map(x=>x.id),['insert']);
  assert.match(h.notices[0],/没有可添加的题卡/);
});

test('展开的手写讲义可以按行号或正文定位，选中的题干和讲评一并移动', async () => {
  const initial='课堂导语\n题一：判断方向\n讲评：先读题\n题二：构造反例\n讲评：检验反例';
  const h=handout(initial,2,['移动选中的完整行',items=>{
    assert.deepEqual(items.map(x=>x.label),['第 1 行 · 课堂导语','第 4 行 · 题二：构造反例','第 5 行 · 讲评：检验反例']);
    return items.at(-1);
  },'放到该行之后'],{startLine:1,endLine:2});
  const result=await h.run();
  assert.equal(result.text,'课堂导语\n题二：构造反例\n讲评：检验反例\n题一：判断方向\n讲评：先读题');
  assert.equal(result.calls,1);
  assert.equal(result.lists,0);
});

test('触控从例题选到末道变式，移动标题、方法与点拨；末题后的独立知识和教师注留在原处',async()=>{
  const first=['### 例1　必要条件','先写箭头。','![[甲]]','> [!method] 方法','> 写出两个方向。'];
  const variant=['#### 变式1　指定范围','![[乙]]','> [!teacher]- 点拨','> 否定逆向时要取反例。'];
  const independent=['![[知识#反例]]','> [!teacher]- 独立知识说明','> 供全班回看。'];
  const target=['### 例2　真包含','先画集合。','![[丙]]'];
  const source=[...first,...variant,...independent,...target,'后一段'].join('\n');
  const h=handout(source,2,['移动整组题目','甲',items=>{
    assert.deepEqual(items.map(item=>item.label),['甲','乙']);
    assert.match(items[1].detail,/第 1–9 行.*2 道.*甲 → 乙.*取反例/);
    return items[1];
  },items=>items.find(item=>item.group?.question.label==='丙'),'放到这道题及其后续文字之后']);
  const result=await h.run();
  const expected=core.moveLines(source,0,8,source.split('\n').length-1,true);
  assert.equal(result.text,source.slice(0,expected.from)+expected.insert+source.slice(expected.to));
  assert.match(result.text,/!\[\[知识#反例\]\]\n> \[!teacher\]- 独立知识说明\n> 供全班回看。/);
  assert.match(h.menus.at(-1).title,/丙/);
  assert.match(h.menus.at(-1).items[0].detail,/第 1–9 行.*甲 → 乙.*落点/);
  assert.equal(result.calls,1);
});

test('同层 H5 的例题与变式可用触控一起移动，目标和源题各自的 HTML 锚点与教师说明保持原位关系',async()=>{
  const a=['<a id="a"></a>','','##### 【例 1】集合','![[甲]]'];
  const b=['<a id="b"></a>','','##### 【例 2】判向','![[乙]]'];
  const c=['<a id="c"></a>','','##### 【变式 2-1】反例','![[丙]]','> [!teacher]- 变式关系','> 判断相切与无理数平方。'];
  const source=['参见 [例2](#b) 和 [变式](#c)。',...a,...b,...c].join('\n');
  const choices=['移动整组题目','乙','丙','【例 1】集合','放到标题之前'];
  for(let stop=1;stop<choices.length;stop++){
    const h=handout(source,8,[...choices.slice(0,stop),null]);
    const result=await h.run();assert.deepEqual([result.text,result.calls],[source,0]);
  }
  const h=handout(source,8,choices);
  const {text}=await h.run();
  assert.equal(text,['参见 [例2](#b) 和 [变式](#c)。',...b,...c,'',...a].join('\n'));
  assert.match(h.menus[1].items[0].detail,/光标所在题/);
});

test('移动引用中的教学题时，题组包含完整 callout、内嵌锚点和标题',async()=>{
  const q=['> [!question]- 思考','> <a id="think"></a>','>','> ##### 思考与追问','> ![[甲]]'];
  const original=['### 目标','![[乙]]','',...q,'','原处提示'].join('\n');
  const h=handout(original,7,['移动整组题目','甲','甲','目标','放到标题之前']);
  const {text}=await h.run();
  assert.ok(text.startsWith(q.join('\n')+'\n'));assert.equal(text.endsWith('原处提示'),true);
});

test('后续手写题有独立边界，插入整卡不能拆散标记和题干', async () => {
  const manual='<!-- 题目 -->\n计算。\n\n> [!answer]-\n> 结果。';
  const h=handout('![[甲]]\n\n'+manual,0,['在光标处加题','乙','放到这道题之后']);
  const result=await h.run();
  assert.match(result.text,/!\[\[甲\]\]\s+!\[\[题库\/乙\]\]\s+<!-- 题目 -->/);
  assert.ok(result.text.endsWith(manual));
});
