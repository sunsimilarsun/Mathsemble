'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {listEmbeds,listHeadings,replaceEmbed,insertEmbed,moveLines}=require('../src/handout-edit.cjs');

function apply(text,patch) {
  assert(Number.isInteger(patch.from) && patch.from>=0 && patch.from<=patch.to && patch.to<=text.length);
  return text.slice(0,patch.from)+patch.insert+text.slice(patch.to);
}

test('lists only standalone whole-note embeds at their UTF-16 editor offsets',()=>{
  const text=['😀中文','  > >  ![[  题库/甲.md  ]]  ','![[甲#小节]]','![[甲#^锚点]]','![[甲|标签]]',
    '说明 ![[甲]]','![[甲]] 后记','\\![[甲]]','![[https://example.com/a]]','![[图.png]]','![[甲]]','![[甲]]'].join('\n');
  const entries=listEmbeds(text);
  assert.deepEqual(entries.map(e=>[e.line,e.target]),[[1,'题库/甲.md'],[9,'图.png'],[10,'甲'],[11,'甲']]);
  for (const {target,from,to} of entries) assert.equal(text.slice(from,to),target);
  const old='  > >  ![[  题库/甲.md  ]]  ', next='  > >  ![[  题库/乙  ]]  ';
  assert.equal(apply(text,replaceEmbed(text,1,'题库/乙')),text.replace(old,next));
  assert.equal(apply(text,replaceEmbed(text,10,'乙')),text.replace(/!\[\[甲\]\]\n!\[\[甲\]\]$/,'![[乙]]\n![[甲]]'));
  for(const line of [2,3,4,5,6,7,8,12,-1,0.5])assert.throws(()=>replaceEmbed(text,line,'乙'));
});

test('finds Markdown headings and embeds only outside literal regions',()=>{
  const protectedGroups=[
    ['\uFEFF---','aliases:','![[YAML]]','##### YAML','...'],
    ['> ````text','![[代码]]','> ```','##### 代码','> ````'],
    ['~~~','![[波浪围栏]]','~~~'],['    ![[缩进代码]]','    ##### 隐藏'],
    ['%% 讲师备注','![[注释]]','##### 注释','%%'],
    ['<!--','![[HTML 注释]]','-->'],
    ['正文 ``代码片段','![[跨行代码]]','`` 结束'],
    ['$$','![[数学块]]','##### 公式','$$'],['\\[','![[公式]]','\\]'],
    ['\\(','![[行内多行公式]]','\\)'],['$x','![[跨行公式]]','y$'],
    ['<pre data-src="笔记">','![[HTML 字面]]','</pre>']
  ];
  const text=protectedGroups.flat().concat(['  ##### 例 2 的 $x$ ###','> ## 引用标题','![[正文]]']).join('\n');
  assert.deepEqual(listEmbeds(text).map(e=>e.target),['正文']);
  assert.deepEqual(listHeadings(text),[{line:text.split('\n').length-3,level:5,title:'例 2 的 $x$'}]);
  for (const open of ['```','<!--','%%','$$','\\[','<pre>']) {
    const unclosed='![[有效]]\n'+open+'\n![[隐藏]]';
    assert.deepEqual(listEmbeds(unclosed).map(e=>e.target),['有效']);
    assert.throws(()=>insertEmbed(unclosed,2,'甲'));
  }
});

test('inserts into blank lines and beside whole lines without splitting the current paragraph',()=>{
  const rows=[
    ['',0,true,'![[甲]]'],['前\n\n后',1,false,'前\n![[甲]]\n后'],
    ['前\n> > \n后',1,true,'前\n> > ![[甲]]\n\n后'],
    ['  > > 已有说明  \n后',0,true,'  > > 已有说明  \n  > > ![[甲]]\n后'],
    ['前\n  > > 已有说明  ',1,false,'前\n  > > ![[甲]]\n  > > 已有说明  '],
    ['原末行',0,true,'原末行\n![[甲]]'],['原末行\n',1,true,'原末行\n![[甲]]\n'],
    ['正文\n',0,true,'正文\n![[甲]]\n'],['---\na: 1\n---\n内文',2,true,'---\na: 1\n---\n![[甲]]\n内文']
  ];
  for(const [text,line,after,expected] of rows)assert.equal(apply(text,insertEmbed(text,line,'甲',after)),expected);
  for(const target of ['','#片段','甲|别名','甲]]\n正文','\t甲','https://x/y','\\\\host','甲\\文件'])
    assert.throws(()=>insertEmbed('正文',0,target));
});

test('a complete explicit question group carries its anchor, handwritten notes and intact literal blocks',()=>{
  const front='---\ntitle: 例题讲义\n---\n';
  const block=['<span id="例2"></span>','##### 例 2','![[甲]]','$$','a+b','$$','> [!note] 点拨','> 不可少'].join('\n');
  const next='<span id="例3"></span>\n##### 例 3\n![[乙]]';
  for(const eol of ['','\n']){
    const before=front+block+'\n'+next+eol;
    const patch=moveLines(before,3,10,13,true);
    assert.equal(apply(before,patch),front+next+'\n'+block+eol);
    assert.equal(patch.from,front.length);
    assert.equal(before.slice(patch.to),eol);
    assert.equal(apply(before,moveLines(before,11,13,3)),front+next+'\n'+block+eol);
  }
});

test('group insertion follows the selected card depth and closes a teacher-only quote before the new question',()=>{
  const text='![[A]]\n> [!teacher]- 点拨\n> 点拨文字\n## 下一节';
  assert.equal(apply(text,insertEmbed(text,2,'B',true,0)),
    '![[A]]\n> [!teacher]- 点拨\n> 点拨文字\n\n![[B]]\n## 下一节');
  const nested='> ![[A]]\n> > [!teacher] 点拨\n> > 内层点拨\n> 学生正文';
  assert.equal(apply(nested,insertEmbed(nested,2,'B',true,0)),
    '> ![[A]]\n> > [!teacher] 点拨\n> > 内层点拨\n>\n> ![[B]]\n> 学生正文');
  const existingBreak=text.replace('点拨文字\n','点拨文字\n\n');
  assert.equal(apply(existingBreak,insertEmbed(existingBreak,2,'B',true,0)),
    '![[A]]\n> [!teacher]- 点拨\n> 点拨文字\n\n![[B]]\n## 下一节');
  assert.equal(apply(existingBreak,insertEmbed(existingBreak,3,'B',true,0)),
    '![[A]]\n> [!teacher]- 点拨\n> 点拨文字\n\n![[B]]\n## 下一节');
  const newQuote='> ![[A]]\n\n说明一\n说明二';
  assert.equal(apply(newQuote,insertEmbed(newQuote,2,'B',true,0)),
    '> ![[A]]\n\n说明一\n> ![[B]]\n\n说明二');
  assert.throws(()=>insertEmbed(text,2,'B',true,42));
});

test('moves one embed among repeated occurrences and preserves source lines outside the moved interval',()=>{
  const text='首\n![[A]]\n   \n> ![[B]]\n![[A]]\n尾\n';
  const patch=moveLines(text,3,3,1);
  assert.equal(apply(text,patch),'首\n> ![[B]]\n\n![[A]]\n   \n![[A]]\n尾\n');
  assert.equal(text.slice(0,patch.from),'首\n');
  assert.equal(text.slice(patch.to),'\n![[A]]\n尾\n');
  assert.equal(apply('a\nb\n',moveLines('a\nb\n',0,0,2)), 'b\na\n');
});

test('moving a question beside teacher notes ends the callout at each new seam and reuses its blank separator',()=>{
  const source='![[B]]\n## 例 1\n![[A]]\n> [!teacher] 教师点拨\n> 说明';
  assert.equal(apply(source,moveLines(source,0,0,4,true)),
    '## 例 1\n![[A]]\n> [!teacher] 教师点拨\n> 说明\n\n![[B]]');
  const withBlank=source+'\n\n## 作业\n';
  assert.equal(apply(withBlank,moveLines(withBlank,0,0,4,true)),
    '## 例 1\n![[A]]\n> [!teacher] 教师点拨\n> 说明\n\n![[B]]\n## 作业\n');
  assert.equal(apply('> 点拨\n![[A]]\n## 自测',moveLines('> 点拨\n![[A]]\n## 自测',2,2,0,true)),
    '> 点拨\n## 自测\n![[A]]');
  const nested='> ![[B]]\n## 下一题\n> > 教师点拨';
  assert.equal(apply(nested,moveLines(nested,0,0,2,true)),'## 下一题\n> > 教师点拨\n>\n> ![[B]]');
  assert.throws(()=>moveLines('![[A]]\n> 点拨\n\n下一题',0,1,1,true),/所选内容内/);
});

test('keeps YAML anchored and prohibits insertion, removal or reordering across half a protected block',()=>{
  const text='---\ntitle: T\n---\n正文\n```\n![[code]]\n```\n<!--\n注释\n-->\n末行';
  for (const args of [[0,2,10,true],[1,1,10],[3,3,0],[5,5,10],[4,5,10],[3,3,5],[3,3,8],[10,10,10],[3,3,4],[8,4,3],[-1,0,1],[3,3,20]])
    assert.throws(()=>moveLines(text,...args),String(args));
  for (const [line,after] of [[0,false],[0,true],[1,true],[4,true],[5,true],[6,false],[7,true],[8,false]])
    assert.throws(()=>insertEmbed(text,line,'甲',after));
  assert.equal(apply(text,insertEmbed(text,4,'甲',false)),text.replace('正文\n','正文\n![[甲]]\n'));
  assert.equal(apply(text,insertEmbed(text,6,'甲')),text.replace('```\n<!--','```\n![[甲]]\n<!--'));
  assert.throws(()=>insertEmbed('    代码',0,'甲'));
  assert.throws(()=>replaceEmbed('![[甲]]\r\n',0,'乙'));
});

test('every permitted ordinary line move matches independent splice ordering with and without an ending newline',()=>{
  const rows=['甲','乙','丙','丁'];
  for (const eol of ['','\n']) for(let start=0;start<rows.length;start++) for(let end=start;end<rows.length;end++)
    for(let target=0;target<rows.length;target++) for(const after of [true,false]) {
      const destination=target+Number(after), text=rows.join('\n')+eol;
      if(destination>=start && destination<=end+1) {
        assert.throws(()=>moveLines(text,start,end,target,after));
        continue;
      }
      const wanted=[...rows],selected=wanted.splice(start,end-start+1);
      wanted.splice(destination<start ? destination : destination-selected.length,0,...selected);
      assert.equal(apply(text,moveLines(text,start,end,target,after)),wanted.join('\n')+eol);
    }
});
