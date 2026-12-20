'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {compileMarkdown,numberedQuestionHeading,splitQuestionHeading} = require('../src/assembly-markdown.cjs');
const core = require('../src/assembly-core.cjs');
const {questionOutputSource} = require('../src/handout-embeds.cjs');
function fixture(contents) {
  const entries = contents.map((o,i)=>({entryId:'e'+i,kind:o.kind||'question',title:o.title||'测试 '+i,role:o.role||'例题',sourcePath:o.path||'题库/q'+i+'.md'}));
  const plan = {title:'集合讲义',entries};
  const resolved = entries.map((entry,i)=>({entry,status:contents[i].status||'ok',item:{kind:entry.kind,path:entry.sourcePath,title:entry.title,markdown:contents[i].markdown||'正文。'}}));
  return {plan,resolved};
}
async function run(contents,options={}) { const {plan,resolved}=fixture(contents); return compileMarkdown(plan,resolved,options); }
function outputProperties(markdown) {
  const frontmatter=markdown.match(/^---\n([\s\S]*?)\n---\n/)[1];
  return Object.fromEntries(frontmatter.split('\n').map(line=>{
    const separator=line.indexOf(':');return [line.slice(0,separator),JSON.parse(line.slice(separator+1).trim())];
  }));
}
test('v4 whole-question score stays on the plan and only its number precedes the stem',async()=>{
  const data=fixture([{markdown:'题干 ?{42}\n\n> [!answer]- 答案\n> 满分解答'}]);
  data.plan.entries[0].score=12.5;const before=JSON.stringify(data);
  const out=await compileMarkdown(data.plan,data.resolved);assert(out.includes(numberedQuestionHeading(1)+'\n\n题干'));
  assert(!out.includes('12.5 分'));assert(!out.includes('例题1'));assert(!out.includes('测试 0'));
  assert.equal(JSON.stringify(data),before);
});

test('bracketed mathematical conditions remain in the prompt of a card, folder, compiled handout or temporary assembly',async()=>{
  for(const stem of ['【已知 x>0】求函数的值。','【∠A=30°】求BC。','【条件甲】判断下列结论。']){
    const markdown='##### '+stem+'\n\n第二问：解释所得结果。';
    assert(questionOutputSource(markdown).includes(stem));
    assert((await run([{markdown}])).includes(stem));
    let cards;
    const temporary=await run([{markdown}],{onEmbeddedCards:value=>{cards=value;}});
    assert.equal(cards[0].title,'');
    assert(temporary.includes(stem));
  }
});
test('selected parts retain resources, answers and scoring evidence without printing scores',async()=>{
  const block=(type,id,body)=>`<!-- mathsemble:${type}${id?' '+id:''} -->\n\n${body}\n\n<!-- mathsemble:end -->`;
  const markdown='# 原题名\n\n'+block('stem','','共用题干 ![图](stem.png)')+'\n\n'+
    block('part','p-a','## 小问甲\n\n输入 ?{1}\n\n> [!answer]- 答案\n> 甲步骤 ![图](answer.png)')+'\n\n'+
    block('part','p-b','## 小问乙\n\n未选输入 ?{2}\n\n> [!solution]- 解析\n> 未选解析 ![图](hidden.png)');
  const index=core.buildIndex([{kind:'question',path:'题库/题.md',metadata:{id:'Q1'},markdown}]);
  let plan=core.addItem(core.createPlan(),index.items[0]);plan=core.updateEntry(plan,plan.entries[0].entryId,
    {fragmentRef:{kind:'question-part',ids:['p-a'],scores:{'p-a':4.25}}});
  const calls=[],sourceMaps=[];const before=JSON.stringify({plan,index});
  const out=await compileMarkdown(plan,core.resolvePlan(plan,index).entries,{resolveLink:async target=>{calls.push(target);return{path:'图/'+target,extension:'png'};},onSourceMap:rows=>sourceMaps.push(rows)});
  assert(out.includes(numberedQuestionHeading(1)));assert.match(out,/###### 小问甲\n/);assert.match(out,/甲步骤/);assert(!out.includes('4.25 分'));
  assert(!out.includes('未选'));assert(!out.includes('mathsemble:'));assert.deepEqual(calls,['stem.png','answer.png']);
  assert.deepEqual(sourceMaps[0][0].fragmentRef,plan.entries[0].fragmentRef);assert.equal(sourceMaps[0][0].score,4.25);
  assert.throws(()=>sourceMaps[0][0].fragmentRef.ids.push('p-b'),TypeError);
  assert.throws(()=>{sourceMaps[0][0].fragmentRef.scores['p-a']=999;},TypeError);
  assert.equal(sourceMaps[0][0].path,'题库/题.md');assert.equal(JSON.stringify({plan,index}),before);
});
test('whole-source optional structural markers stay invisible while all parts compile',async()=>{
  const markdown='# 标题\n\n<!-- mathsemble:stem -->\n\n共同题干\n\n<!-- mathsemble:end -->\n\n<!-- mathsemble:part p1 -->\n\n第一问\n\n<!-- mathsemble:end -->\n\n<!-- mathsemble:part p2 -->\n\n第二问\n\n<!-- mathsemble:end -->';
  const out=await run([{markdown}]);assert.match(out,/共同题干/);assert.match(out,/第一问/);assert.match(out,/第二问/);
  assert(!out.includes('mathsemble:'));assert(!out.includes('###### 标题'));
});
test('fragment compilation never falls back to whole source for a missing anchor',async()=>{
  const data=fixture([{markdown:'整题原文与答案'}]);data.plan.entries[0].fragmentRef={kind:'question-part',ids:['missing']};
  await assert.rejects(()=>compileMarkdown(data.plan,data.resolved),/稳定片段锚点/);
});
const resolver=async(target,path)=>{
  if(target==='图.png')return{path:'题库/配图/图(1).png',extension:'png'};
  if(target==='note')return{path:'知识/note.md',extension:'md'};
  if(target==='missing')return null;
  return {path:'知识/'+target.replace(/^\.\.\//,''),extension:target.split('.').pop()};
};
test('whole knowledge and questions keep order, answer slots and source unchanged',async()=>{
 const data=fixture([{kind:'knowledge',title:'知识梳理',markdown:'---\nid: K01\n---\n# 原标题\n\n## 定义\n完整正文。\n\n$$A=\\{x\\mid x>0\\}$$\n\n### 例子\n所有例子。'}, {role:'变式',markdown:'# 原题名\n\n题干 ?{42}。\n\n## 方法\n> [!answer]- 答案\n> 标准解答。\n> [!solution]- 补充\n> 说明。'}]);
 const before=JSON.stringify(data); const out=await compileMarkdown(data.plan,data.resolved);
 assert(out.includes('## 知识梳理')); assert(!out.includes('原标题')); assert(out.includes('完整正文。')); assert(out.includes('所有例子。'));
 assert(out.includes(numberedQuestionHeading(1))); assert(out.includes('###### 方法')); assert(out.includes('题干 ?{42}。')); assert(out.includes('> [!answer]- 答案')); assert(out.indexOf('知识梳理')<out.indexOf(numberedQuestionHeading(1)));
 assert.equal(JSON.stringify(data),before);
});
test('generated course properties follow the plan and safely quote multiline content',async()=>{
  const data=fixture([{markdown:'---\nauthor: 原题教师\ntitile: 原题课题\nsubject: 原题学科\n---\n题干 ?{42}。'}]);
  data.plan.course={teacher:'  李老师  ',student:'小甲: "A"',time:'周六\n09:00',subject:'数学',grade:'高一',
    title:null,objectives:'第一条\n---\nauthor: 不能注入\n第二条'};
  const before=JSON.stringify(data);
  const out=await compileMarkdown(data.plan,data.resolved),metadata=outputProperties(out);
  assert.deepEqual(metadata,{note_type:'handout',title:'集合讲义',titile:'集合讲义',author:'李老师',student:'小甲: "A"',
    class_time:'周六\n09:00',subject:'数学',grade:'高一',learning_objectives:'第一条\n---\nauthor: 不能注入\n第二条'});
  assert.equal(JSON.stringify(data),before);
  assert(!out.includes('原题教师'));assert(!out.includes('原题课题'));assert(out.includes('题干 ?{42}。'));
  data.plan.course.title='';data.plan.course.teacher=' \t ';
  const blank=outputProperties(await compileMarkdown(data.plan,data.resolved));
  assert.equal(blank.titile,'');assert.equal(blank.author,'孙老师');
  data.plan.course.title='  单独的课题  ';
  assert.equal(outputProperties(await compileMarkdown(data.plan,data.resolved)).titile,'单独的课题');
});
test('legacy direct compilation uses the handout title and teacher fallback without borrowing source metadata',async()=>{
  const properties=outputProperties(await run([{markdown:'---\nauthor: 原题作者\nstudent: 不可沿用\n---\n正文'}]));
  assert.equal(properties.titile,'集合讲义');assert.equal(properties.author,'孙老师');
  for(const key of ['student','class_time','subject','grade','learning_objectives'])assert.equal(properties[key],'');
});
test('section and knowledge headings end question boundaries',async()=>{
 const out=await run([{markdown:'题干一。'},{kind:'section',title:'知识与训练'},{kind:'knowledge',markdown:'## 二级\n正文\n##### 五级\n正文尾'},{role:'训练',markdown:'题干二。'}]);
 assert(out.includes('## 知识与训练')); assert(out.includes('#### 五级')); assert(out.includes(numberedQuestionHeading(2)));
 assert.equal((out.match(/^##### /gm)||[]).length,2);
});
test('code, quoted fences, inline math and display math remain literal',async()=>{
 const literal='`![例](图.png)`\n\n$$\n\\text{[[note]]}\\quad x_i\n$$\n\n```md\n# 代码标题\n![x](missing)\n```\n\n> ```md\n> [[note]]\n> ```';
 const out=await run([{markdown:literal+'\n\n真实 ![图](图.png)'}],{resolveLink:resolver});
 assert(out.includes(literal)); assert(out.includes('![图](../../题库'.split('题库')[0]+'%E9%A2%98%E5%BA%93'));
});
test('inline and wiki images resolve against original file and encode paths',async()=>{
 const calls=[]; const out=await run([{path:'题库/本节/q.md',markdown:'![图](图.png "说明")\n\n![[图.png|300]]\n\n[[note|知识页]]'}],{resolveLink:async(t,p)=>{calls.push([t,p]);return resolver(t,p);},outputPath:'成品/讲义.md'});
 assert(out.includes('![图](../%E9%A2%98%E5%BA%93/%E9%85%8D%E5%9B%BE/%E5%9B%BE%281%29.png "说明")'));
 assert(out.includes('![[题库/配图/图(1).png|300]]')); assert(out.includes('[[知识/note.md|知识页]]')); assert(calls.every(c=>c[1]==='题库/本节/q.md'));
});
test('balanced parentheses and angle image destinations are encoded',async()=>{
 const out=await run([{markdown:'![a](./img(1).png)\n![b](<./with space.png>)'}],{resolveLink:async t=>({path:'assets/'+t.replace(/^\.\//,''),extension:'png'})});
 assert(out.includes('img%281%29.png'));assert(out.includes('with%20space.png'));
});
test('local Markdown heading links keep existing URL escapes and encode literal heading characters once',async()=>{
 const markdown='[定义](note#basic%20concepts)\n[百分号](<#增长 50%>)\n[字面转义](#value%2520)\n[[note#原 标题|Wiki]]';
 const out=await run([{markdown}],{resolveLink:resolver});
 assert.match(out,/note\.md#basic%20concepts\)/);
 assert(out.includes('#'+encodeURIComponent('增长 50%')+')'));
 assert(out.includes('#value%2520)'));
 assert(out.includes('[[知识/note.md#原 标题|Wiki]]'));
});
test('reference images, links and footnotes are isolated per source',async()=>{
 const md='![图][same]\n[链接][same]\n[same][]\n[same]\n文本[^a]\n\n[same]: 图.png "图示"\n[^a]: 脚注。';
 const out=await run([{markdown:md},{markdown:md}],{resolveLink:resolver});
 for(const n of [1,2]) { assert(out.includes(`![图][mwb-${n}-same]`));assert(out.includes(`[same][mwb-${n}-same]`));assert(out.includes(`文本[^mwb-${n}-a]`));assert(out.includes(`[^mwb-${n}-a]: 脚注。`));assert(out.includes(`[mwb-${n}-same]: ../../`)); }
 assert(!out.includes('[same]:'));assert(!out.includes('[^a]'));
});
test('shortcut reference images also remain image blockers',async()=>{
 await assert.rejects(()=>run([{markdown:'![missing]\n\n[missing]: missing'}],{resolveLink:resolver}),/无法定位/);
});
test('Markdown note embeds are refused rather than leaking teacher content',async()=>{
 await assert.rejects(()=>run([{markdown:'![[note]]'}],{resolveLink:resolver}),/暂不支持嵌入 Markdown/);
 await assert.rejects(()=>run([{markdown:'![x](note)'}],{resolveLink:resolver}),/暂不支持嵌入 Markdown/);
});
test('missing images reject while unknown wiki text keeps original context',async()=>{
 await assert.rejects(()=>run([{markdown:'![[missing]]'}],{resolveLink:resolver}),/无法定位/);
 const out=await run([{markdown:'[[missing|待补知识]]',path:'题库/q.md'}],{resolveLink:resolver});
 assert(out.includes('[[题库/missing|待补知识]]'));
});
test('external image URLs stay intact and do not invoke local resolution',async()=>{
 const out=await run([{markdown:'![x](https://example.test/a.png)\n[[obsidian://open?vault=x]]'}],{resolveLink:async()=>{throw Error('unexpected lookup');}});
 assert(out.includes('https://example.test/a.png'));assert(out.includes('obsidian://open?vault=x'));
});
test('HTML img attributes rebase without altering literal code',async()=>{
 const out=await run([{markdown:'<img src="图.png" width="100">\n\n<code>![x](missing)</code>'}],{resolveLink:resolver});
 assert(out.includes('<img src="../../'));assert(out.includes('width="100"'));assert(out.includes('<code>![x](missing)</code>'));
});
test('changed, missing, conflicting and out of order sources are blockers',async()=>{
 for(const status of ['changed','missing','conflict']) await assert.rejects(()=>run([{status,markdown:'原文'}]),/来源/);
 const {plan,resolved}=fixture([{markdown:'第一题'},{markdown:'第二题'}]);
 await assert.rejects(()=>compileMarkdown(plan,resolved.reverse()),/顺序/);
});
test('setext question headings cannot terminate question scope',async()=>{
 const out=await run([{markdown:'标题\n====\n\n方法\n---\n内容\n\n------\n续页'}]);
 assert(!out.includes('===='));assert(out.includes('###### 方法'));assert(out.includes('\n------\n'));
});
test('malformed source structure and empty plans are rejected',async()=>{
 await assert.rejects(()=>run([{markdown:'---\nid: x\n正文'}]),/frontmatter/);
 await assert.rejects(()=>run([{markdown:'```js\n未闭合'}]),/围栏/);
 await assert.rejects(()=>compileMarkdown({entries:[]},[]),/先加入/);
});
test('nested protected math in Wiki labels restores without token leakage',async()=>{
 const out=await run([{markdown:'[[note|函数 $f(x)$]] 与 [[函数$x$]]'}],{resolveLink:resolver});
 assert(out.includes('[[知识/note.md|函数 $f(x)$]]'));assert(out.includes('函数$x$'));assert(!out.includes('MWBPROTECTEDTOKEN'));
});
test('indented code is literal while list continuation resources are rebased',async()=>{
 const out=await run([{markdown:'    ![literal](missing)\n\n- 列表\n\n    ![真实](图.png)'}],{resolveLink:resolver});
 assert(out.includes('    ![literal](missing)'));assert(out.includes('    ![真实](../../'));
});
test('unquoted relative HTML resources are explicit blockers',async()=>{
 await assert.rejects(()=>run([{markdown:'<img src=图.png>'}],{resolveLink:resolver}),/必须加引号/);
});
test('image nested inside a link resolves both destinations',async()=>{
 const out=await run([{markdown:'[![图](图.png)](note)'}],{resolveLink:resolver});
 assert(out.includes('[![图](../../%E9%A2%98%E5%BA%93/'));assert(out.includes(')](../../%E7%9F%A5%E8%AF%86/note.md)'));
});
test('the question output omits both inherited and explicitly assigned roles',async()=>{
 const {plan,resolved}=fixture([{markdown:'题干'}]);plan.entries[0].role='';resolved[0].item.role='训练';
 let out=await compileMarkdown(plan,resolved);assert(out.includes(numberedQuestionHeading(1)));assert(!out.includes('训练1'));
 plan.entries[0].role='变式';out=await compileMarkdown(plan,resolved);assert(!out.includes('变式'));assert(out.includes(numberedQuestionHeading(1)));assert.equal(resolved[0].item.role,'训练');
 plan.entries[0].role='';delete resolved[0].item.role;resolved[0].item.metadata={role:'example'};
 out=await compileMarkdown(plan,resolved);assert(out.includes(numberedQuestionHeading(1)));assert(!out.includes('例题1'));
});

test('whole question references keep a single exact link even with source and custom labels',async()=>{
  const data=fixture([
    {path:'题库/甲/同名.md',markdown:'\n> [!answer]-\n> 私有步骤'},
    {path:'题库/乙/同名.md',markdown:'# 源卡名\n\n##### 例 A\n\n第二题'},
    {path:'题库/丙/自定义.md',markdown:'第三题'}
  ]);
  for (const {item,entry} of data.resolved) item.role=entry.role;
  data.plan.entries[2].title='变式（口答）';data.plan.entries[2].score=3;
  const options={questionFormat:'reference',resolveLink:async path=>({path,extension:'md'})};
  const linked=await compileMarkdown(data.plan,data.resolved,options);
  assert.deepEqual(linked.split('\n').filter(l=>l.startsWith('!![[')),data.resolved.map(r=>'!![['+r.item.path+']]'));
  assert.deepEqual(linked.split('\n').filter(l=>l.startsWith('##### ')),[]);
  for (const inside of ['私有步骤','例 A','第二题','第三题','mwb-auto-question-number']) assert(!linked.includes(inside));
  const fixed=await compileMarkdown(data.plan,data.resolved);
  for (const expected of [numberedQuestionHeading(1),numberedQuestionHeading(2),numberedQuestionHeading(3),'私有步骤','第三题']) assert(fixed.includes(expected));
  for (const privateLabel of ['例 A','变式（口答）','3 分']) {assert(!fixed.includes(privateLabel));assert(!linked.includes(privateLabel));}
  assert(!fixed.includes('# 源卡名'));assert(!fixed.includes('![['));
});

test('non Wiki-safe note paths use an encoded Markdown reference and reject an ambiguous resolution',async()=>{
  const path='题库/含#字号与[括号] 和百分%25.md';
  const data=fixture([{path,markdown:'题干'}]);data.resolved[0].item.role=data.plan.entries[0].role;
  const options={questionFormat:'reference',outputPath:'讲义/本节.md',resolveLink:async(target,from)=>{
    assert.equal(target,'../'+path);assert.equal(from,'讲义/本节.md');return {path,extension:'md'};
  }};
  const text=await compileMarkdown(data.plan,data.resolved,options);
  const url=/^!!\[\]\(([^)]+)\)$/m.exec(text)[1];
  assert.equal(decodeURIComponent(url),'../'+path);assert(!url.includes('#'));assert(url.includes('%2525'));
  await assert.rejects(compileMarkdown(data.plan,data.resolved,{...options,resolveLink:async()=>({path:'同名.md'})}),/准确引用/);
});

test('source question heading extraction keeps literal bodies and exact forced page breaks',()=>{
  const plain='\nMWBPROTECTEDTOKEN0ENDTOKEN\n\n------\n正文\n';
  assert.deepEqual(splitQuestionHeading(plain),{heading:'',body:plain});
  const selected=splitQuestionHeading('# 原卡\n\n##### 例 6\n\n题目\n------\n\n## 说明\n补充');
  assert.equal(selected.heading,'##### 例 6');assert(selected.body.includes('题目\n------\n'));assert(selected.body.includes('###### 说明'));
  const prose='第一行\n第二行\n---\n正文\n\n***\n方法\n---\n继续';
  assert.equal(splitQuestionHeading(prose).body,prose.replace('方法\n---','###### 方法\n'));
  for (const first of ['（1）求 x','第2问 求定义域','第一小问 求和']) {
    assert.equal(splitQuestionHeading('# 题卡名\n\n##### '+first+'\n\n## 后续条件').body.trim(),first+'\n\n###### 后续条件');
  }
});

test('the heading can contain the real prompt; an ordinary title containing math is omitted',async()=>{
  for (const [label,stem] of [
    ['【例1】 若 $x>0$，求 $x=?{2}$。','若 $x>0$，求 $x=?{2}$。'],
    ['变式1-1 下列正确的是 !{B}。','下列正确的是 !{B}。'],
    ['【转化 2】求出 $x^2=4$ 的所有根','求出 $x^2=4$ 的所有根'],
    ['第1题 哪项符合条件？','哪项符合条件？'],
    ['例1 请判断下列各组数能否组成三角形。','请判断下列各组数能否组成三角形。'],
    ['例1 二次函数 $y=x^2$ 的图像（核心）',''],
    ['计算公式 $S=ab$ 的整理（基础）','']
  ]) {
    const compiled=await run([{markdown:'# 卡片标题\n\n##### '+label+'\n\n正文附图说明。'}]);
    assert(compiled.includes(numberedQuestionHeading(1)+'\n\n'+(stem?stem+'\n\n':'')+'正文附图说明。'));
    assert(!compiled.includes('卡片标题'));assert(!compiled.includes('（核心）'));
  }
});

test('leading hidden comments do not turn source titles into visible headings when rendering a saved link or frozen copy',async()=>{
  const {expandHandoutEmbeds}=require('../src/handout-embeds.cjs');
  for(const comment of ['<!-- 导入\n备注 -->','%%\n审校记录\n%%','<!-- 甲 --> %%乙%%']){
    const path='题库/甲.md',note={path,extension:'md'};
    const body=comment+'\n\n# 原卡标题\n\n'+comment+'\n\n##### 变式1 计算公式 $S=ab$ 的整理\n\n正文。\n\n'+
      '<!-- 一个标签 --> 同行仍然可见。\n\n`%%字面量%%`\n\n> [!answer]-\n> 原答案';
    const fixed=await run([{path,markdown:body}]);
    const linked=await expandHandoutEmbeds('!![['+path+']]','讲义/测试.md',{
      resolveLink:async()=>note,readFile:async()=>body,isQuestionNote:()=>true
    });
    for(const rendered of [linked.markdown,fixed]){
      assert(!rendered.includes('原卡标题'));assert(!rendered.includes('计算公式'));assert(!rendered.includes('审校记录'));
      for(const visible of ['正文。','同行仍然可见。','`%%字面量%%`','原答案']) assert(rendered.includes(visible));
    }
  }
});

test('historical headings retain the original number, source and subquestion verbatim',async()=>{
  const {expandHandoutEmbeds}=require('../src/handout-embeds.cjs');
  const labels=['例 1（椭圆调和点列 · 深圳中学期中第 14 题）','变式2-1(深圳卷)','练习3【基础】','第4题[来源]','例5［拓展］','例6（1）求定义域'];
  const source=labels.map(label=>'##### '+label+'\n\n已知椭圆').join('\n\n');
  const {markdown}=await expandHandoutEmbeds(source,'讲义/定比点差法.md',{});
  assert.equal(markdown,source);
});

test('original exam points before a stem are omitted, while points in the problem, subquestion and solution are preserved',async()=>{
  const {expandHandoutEmbeds}=require('../src/handout-embeds.cjs');
  const path='高考题卡/Q19.md',note={path,extension:'md'};
  const later='（1）（5分）第一名得17分。\n\n> [!solution]-\n> 写出方程（3分）。';
  for (const [first,expected] of [
    ['**（17分）**已知函数','已知函数'],
    ['(12.5 分) 如图，在三棱锥中','如图，在三棱锥中'],
    ['__（15分）__\n\n某工厂抽取一批元件','某工厂抽取一批元件'],
    ['**（17分）**是本次评分的满分。','**（17分）**是本次评分的满分。'],
    ['（17分）\n是本次评分的满分。','（17分）\n是本次评分的满分。'],
    ['一等奖得17分，二等奖得8分。','一等奖得17分，二等奖得8分。']
  ]) {
    const markdown='##### 【NCEE-Q19】\n\n'+first+'\n\n'+later;
    const fixed=await run([{path,markdown}]);
    const linked=await expandHandoutEmbeds('!![['+path+']]','讲义/测试.md',{
      resolveLink:async()=>note,readFile:async()=>markdown,isQuestionNote:()=>true
    });
    for(const output of [fixed,linked.markdown]) assert(output.split(numberedQuestionHeading(1))[1].trimStart().startsWith(expected+'\n\n'+later),first);
  }
});

test('moving saved scored questions renumbers both without showing either score',async()=>{
  const {expandHandoutEmbeds}=require('../src/handout-embeds.cjs');
  const data=fixture([{path:'题库/甲.md',markdown:'甲题'},{path:'题库/乙.md',markdown:'乙题'}]);
  for(const {entry,item} of data.resolved) item.role=entry.role;
  data.plan.entries[0].score=4.5;data.plan.entries[1].score=0;
  const files=new Map(data.resolved.map(({item})=>[item.path,{...item,extension:'md'}]));
  const resolveLink=async p=>files.get(p);
  const fixed=await compileMarkdown(data.plan,data.resolved);
  const linked=await compileMarkdown(data.plan,data.resolved,{questionFormat:'reference',resolveLink});
  for(const output of [fixed,linked]) assert(!/（(?:4\.5|0) 分）/.test(output));
  const blocks=linked.split(/(?=^!!\[\[)/m);
  assert.equal(blocks.length,3);
  const reordered=[blocks[0],blocks[2].trimEnd(),blocks[1]].join('\n\n');
  const result=await expandHandoutEmbeds(reordered,'成品/换序.md',{
    resolveLink,readFile:async file=>file.markdown,isQuestionNote:()=>true
  });
  assert.deepEqual(result.markdown.split('\n').filter(l=>l.startsWith('##### ')),[
    numberedQuestionHeading(1),numberedQuestionHeading(2)
  ]);
  assert(result.markdown.indexOf('乙题')<result.markdown.indexOf('甲题'));
});

test('reopening a mixed reference handout preserves inline numbering, selected fragments and knowledge scope',async()=>{
  const {expandHandoutEmbeds}=require('../src/handout-embeds.cjs');
  const part=(marker,body)=>'<!-- mathsemble:'+marker+' -->\n\n'+body+'\n\n<!-- mathsemble:end -->';
  const sources=[
    {kind:'question',path:'库/甲.md',markdown:'第一题 ?{甲}'},
    {kind:'question',path:'库/乙.md',markdown:[part('stem','共用题干'),part('part a','第二题选中部分'),part('part b','第二题排除部分')].join('\n\n')},
    {kind:'knowledge',path:'库/知识.md',markdown:[part('section a','知识选中部分'),part('section b','知识排除部分')].join('\n\n')},
    {kind:'question',path:'库/丙.md',markdown:'第三题 !{B}'}
  ];
  const index=core.buildIndex(sources),byPath=new Map(sources.map(s=>[s.path,{...s,extension:'md'}]));
  let plan=core.createPlan();
  for(const source of sources)plan=core.addItem(plan,index.items.find(i=>i.path===source.path));
  plan=core.updateEntry(plan,plan.entries[1].entryId,{title:'小测',fragmentRef:{kind:'question-part',ids:['a']}});
  plan=core.updateEntry(plan,plan.entries[2].entryId,{fragmentRef:{kind:'knowledge-section',ids:['a']}});
  const rows=core.resolvePlan(plan,index).entries,resolveLink=async path=>byPath.get(path);
  const fixed=await compileMarkdown(plan,rows);
  const linked=await compileMarkdown(plan,rows,{questionFormat:'reference',resolveLink});
  assert.deepEqual(linked.split('\n').filter(l=>l.startsWith('!![[')),['!![[库/甲.md]]','!![[库/丙.md]]']);
  const expanded=await compileMarkdown(plan,rows,{questionFormat:'expanded',resolveLink});
  assert.equal(linked.match(/^!!\[\]$/gm)?.length,1);
  assert.equal(expanded.match(/^!!\[\]$/gm)?.length,3);
  assert(!linked.includes('mwb-auto-question-number')&&!expanded.includes('mwb-auto-question-number'));
  const reopen=async md=>(await expandHandoutEmbeds(md,'成品/本节.md',{
    resolveLink,readFile:async note=>note.markdown,isQuestionNote:()=>true
  })).markdown;
  for (const output of [fixed,await reopen(linked),await reopen(expanded)]) {
    const labels=output.split('\n').filter(l=>l.startsWith('##### '));
    assert.deepEqual(labels,[numberedQuestionHeading(1),numberedQuestionHeading(2),numberedQuestionHeading(3)]);
    assert(!output.includes('小测'));
    for (const expected of ['第一题 ?{甲}','共用题干','第二题选中部分','知识选中部分','第三题 !{B}']) assert(output.includes(expected));
    assert(!output.includes('排除部分'));
  }
});

test('source mapping covers final mixed-entry blocks without changing Markdown or exposing provenance',async()=>{
  const data=fixture([
    {kind:'section',title:'第一部分'},
    {kind:'knowledge',title:'知识\n梳理',path:'知识/原稿.md',markdown:'---\r\ntitle: 原文\r\nnotes: |\r\n  第一行\r\n  第二行\r\n---\r\n# 原知识标题\r\n\r\n## 定义\r\n说明一。\r\n\r\n```md\r\n##### 围栏中的题目\r\n\r\n末行\r\n```\r\n\r\n知识结束。\r\n'},
    {kind:'section',title:'第二部分'},
    {title:'训练题',role:'训练',path:'题库/原题.md',markdown:'---\nid: 来源身份\n---\n# 原题标题\n\n题干 ?{42}。\n\n![图](图.png "说明")\n\n$$\nx+1=2\n$$\n\n> [!answer]-\n> 完整答案。\n'},
    {title:'末题',markdown:'最后正文。\n\n'}
  ]);
  data.plan.title='课程\n标题';
  data.plan.course={title:null,teacher:'李老师',student:'',time:'',subject:'数学',grade:'',objectives:'目标一\n目标二'};
  const original=JSON.stringify(data),calls=[];
  const plain=await compileMarkdown(data.plan,data.resolved,{resolveLink:resolver,outputPath:'成品/预览.md'});
  const mapped=await compileMarkdown(data.plan,data.resolved,{resolveLink:resolver,outputPath:'成品/预览.md',onSourceMap:map=>calls.push(map)});
  assert.equal(mapped,plain);
  assert.equal(JSON.stringify(data),original);
  assert.equal(calls.length,1);
  const map=calls[0],lines=mapped.split('\n');
  assert.deepEqual(map.map(({entryId,kind,path})=>({entryId,kind,path})),[
    {entryId:'e1',kind:'knowledge',path:'知识/原稿.md'},
    {entryId:'e3',kind:'question',path:'题库/原题.md'},
    {entryId:'e4',kind:'question',path:'题库/q4.md'}
  ]);
  const expected=[
    '## 知识 梳理\n\n### 定义\n说明一。\n\n```md\n##### 围栏中的题目\n\n末行\n```\n\n知识结束。',
    numberedQuestionHeading(1)+'\n\n题干 ?{42}。\n\n![图](../%E9%A2%98%E5%BA%93/%E9%85%8D%E5%9B%BE/%E5%9B%BE%281%29.png "说明")\n\n$$\nx+1=2\n$$\n\n> [!answer]-\n> 完整答案。',
    numberedQuestionHeading(2)+'\n\n最后正文。'
  ];
  for(let i=0;i<map.length;i++){
    const row=map[i];
    assert.equal(lines.slice(row.startLine-1,row.endLine).join('\n'),expected[i]);
    assert.equal(row.startLine,lines.indexOf(expected[i].split('\n')[0])+1);
    assert.equal(lines[row.startLine-2],'','the separator before an entry is not in its range');
    assert.equal(lines[row.endLine],'','the separator after an entry is not in its range');
  }
  assert.equal(map.at(-1).endLine,lines.length-1,'the terminal newline is outside the final body');
  for(const row of map)assert(Object.isFrozen(row));assert(Object.isFrozen(map));
  assert.throws(()=>{map[0].path='改写.md';},TypeError);
  data.resolved[1].item.path='后来改名.md';data.plan.entries[1].entryId='后来修改';
  assert.equal(map[0].path,'知识/原稿.md');assert.equal(map[0].entryId,'e1');
  assert(!mapped.includes('知识/原稿.md'));assert(!mapped.includes('题库/原题.md'));
  assert(!mapped.includes('data-mwb-source'));assert(!mapped.includes('MWBPROTECTEDTOKEN'));
});

test('source mapping is published only after all entries have compiled successfully',async()=>{
  for(const failure of [
    {markdown:'```md\n未闭合'},
    {markdown:'![缺图](missing)'},
    {markdown:'第二题',status:'changed'}
  ]){
    let calls=0;
    const data=fixture([{markdown:'第一题已完整处理。'},failure]);
    await assert.rejects(compileMarkdown(data.plan,data.resolved,{resolveLink:resolver,onSourceMap:()=>calls++}));
    assert.equal(calls,0,'partial maps must not be exposed after a later entry fails');
  }
});

test('source mapping does not invent a path when a direct compiler input lacks one',async()=>{
  const data=fixture([{markdown:'没有可定位路径的正文。'}]);
  delete data.resolved[0].item.path;
  let map;
  const output=await compileMarkdown(data.plan,data.resolved,{onSourceMap:value=>{map=value;}});
  assert.deepEqual(map,[]);
  assert(output.includes('没有可定位路径的正文。'));
});
