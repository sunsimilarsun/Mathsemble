'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../src/handout-edit.cjs');

const source = fs.readFileSync(path.join(__dirname,'../src/plugin.js'),'utf8');
const ui = source.slice(source.indexOf('/* MWB_INLINE_EMBED_COMMAND_START */'),source.indexOf('/* MWB_INLINE_EMBED_COMMAND_END */'));
const scope = {
  MarkdownView:class {},
  mwbHandoutEdit:core,
  isQuestion:metadata => Boolean(metadata?.question_type),
  Notice:class {constructor(message) { scope.error = message; }},
  mwbChooseHandoutItem: (...args) => scope.pick(...args),
};
vm.runInNewContext(ui + '\nglobalThis.register = mwbRegisterInlineEmbedCommands;',scope);

function fixture(initial='## 课堂练习\n\n') {
  let text=initial, cursor={line:1,ch:0}, active, selected=false;
  const make = (p,type,title,body) => ({
    file:{path:p,basename:p.split('/').at(-1).slice(0,-3),stat:{mtime:1,size:body.length}},
    metadata:{type,title},
    body,
  });
  const lesson=make('讲义/数列.md','讲义','数列课堂','');
  const question=make('题库/题 A.md','题卡','题 A','问题正本');
  const knowledge=make('知识/数列.md','知识点','数列知识','## 裂项\n知识内容\n');
  const set=make('过关练/P44 数列.md','试卷','P44 数列','## 原卷\n![[题 A]]\n\n## 【随讲检测与巩固】\n![[题 B]]\n\n## 答案\n不要作为题组材料');
  const other=make('其他/题 A.md','题卡','重名题卡','另一张题');
  const all=[lesson,question,knowledge,set,other];
  const exact = p => all.find(item => item.file.path===p || item.file.path===p+'.md');
  const writes = [];
  const offsetToPos = offset => {
    const part = text.slice(0,offset).split('\n');
    return {line:part.length-1,ch:part.at(-1).length};
  };
  const posToOffset = ({line,ch}) => text.split('\n').slice(0,line).reduce((n,s)=>n+s.length+1,0)+ch;
  const editor={
    getValue:() => text,getCursor:() => cursor,somethingSelected:() => selected,
    replaceRange(insert,from,to) {
      const a=posToOffset(from),b=posToOffset(to);
      writes.push(insert);
      text=text.slice(0,a)+insert+text.slice(b);
    },offsetToPos,
  };
  const view = {file:lesson.file,editor,getMode:()=> 'source'};
  active = view;
  const app={
    workspace:{getActiveViewOfType:() => active},
    vault:{
      getMarkdownFiles:()=>all.map(item=>item.file),
      getAbstractFileByPath:p => exact(p)?.file,
      read:async file => exact(file.path).body
    },
    metadataCache:{
      getFileCache:file=>({frontmatter:exact(file.path)?.metadata}),
      fileToLinktext:file=>file.basename,
      getFirstLinkpathDest:p=>exact(p)?.file || (p==='题 A' ? other.file : all.find(item=>item.file.basename===p)?.file)
    }
  };
  const commands=new Map();
  scope.register({app,addCommand:command=>commands.set(command.id,command)});
  async function run(mode,choose) {
    scope.error='';
    scope.pick=(_app,title,items)=>choose(title,items);
    await commands.get('insert-embed-'+mode).editorCallback(editor,view);
  }
  const manual=() => { scope.error=""; return commands.get("insert-manual-question-marker").editorCallback(editor,view); };
  return {run,manual,commands,writes,result:()=>text,error:()=>scope.error,question,knowledge,set,
    moveCursor:next=>cursor=next,switchView:()=>active={...view,editor:{}},setSelected:()=>selected=true,
    edit:next=>text=next};
}

test('three commands are registered and question inserts a single standalone marked line with fallback on basename collision',async ()=>{
  const f=fixture();
  assert.deepEqual([...f.commands.keys()],['insert-manual-question-marker','insert-embed-card','insert-embed-question','insert-embed-question-set']);
  await f.run('question',(_title,items)=>{
    assert.deepEqual(Array.from(items,x=>x.path).sort(),['其他/题 A.md','题库/题 A.md']);
    return items.find(x=>x.path===f.question.file.path);
  });
  assert.equal(f.result(),'## 课堂练习\n!![[题库/题 A]]\n');
  assert.equal(f.writes.length,1);
  assert.equal(f.error(),'');
});
test('the card command can insert a knowledge section or a question as an unnumbered reference',async ()=>{
  const first=fixture();
  await first.run('card',(_title,items)=>items.find(x=>x.path===first.knowledge.file.path || x.target==='#裂项'));
  assert.equal(first.result(),'## 课堂练习\n![[知识/数列#裂项]]\n');
  assert.equal(first.error(),'');
  const second=fixture();
  await second.run('card',(_title,items)=>items.find(x=>x.path===second.question.file.path));
  assert.match(second.result(),/!\[\[题库\/题 A\]\]/);
});
test('the group command selects a visible section and keeps the line within a folded callout',async ()=>{
  const f=fixture('> [!note]- P44 · 展开过关练\n> \n');
  await f.run('question-set',(_title,items)=>{
    assert.equal(items.some(x=>x.target==='#答案'),false);
    return items.find(x=>x.path===f.set.file.path || x.target==='#【随讲检测与巩固】');
  });
  assert.equal(f.result(),'> [!note]- P44 · 展开过关练\n> ![[P44 数列#【随讲检测与巩固】]]\n');
  assert.equal(f.error(),'');
});
test('questions offer exact course views, not arbitrary source headings',async ()=>{
  const f=fixture();
  f.question.body='## 解答\n内容\n\n## 课程视图 2\n题面';
  await f.run('question',(_title,items)=>{
    assert.equal(items.some(x=>x.target==='#解答'),false);
    return items.find(x=>x.path===f.question.file.path || x.target==='#课程视图 2');
  });
  assert.match(f.result(),/!!\[\[题库\/题 A#课程视图 2\]\]/);
});
test('changing notes, body, cursor, selection or the picked file while choosing never overwrites newer work',async ()=>{
  for (const change of [f=>f.switchView(),f=>f.edit('并发改动'),f=>f.moveCursor({line:0,ch:0}),f=>f.setSelected(),f=>f.question.file.stat.mtime++]) {
    const f=fixture();
    await f.run('question',(_title,items)=>{
      change(f); return items.find(x=>x.path===f.question.file.path);
    });
    assert.equal(f.writes.length,0);
    assert.match(f.error(),/已变化/);
  }
  const cancelled=fixture();
  await cancelled.run('question',()=>null);
  assert.equal(cancelled.writes.length,0);
  assert.equal(cancelled.error(),'');
});
test('protected blocks and explicit question embeds in a quoted reference cannot be accidentally edited',async ()=>{
  for (const initial of ['---\n\n---\n','$$\n\n$$\n','~~~markdown\n\n~~~\n','> [!teacher]- 讲解\n> \n']) {
    const f=fixture(initial);
    await f.run('question',(_title,items)=>items.find(x=>x.path===f.question.file.path));
    assert.equal(f.writes.length,0);
    assert.match(f.error(),/正文顶层|公式|代码|注释|属性/);
  }
});
test('strict editor retargets a numbered question without changing a matching single-bang reference',()=>{
  const text='![[同一题]]\n!![[同一题]]\n![[一组题]]\n';
  const rows=core.listEmbeds(text,{numberedOnly:true});
  assert.deepEqual(rows.map(r=>r.line),[1]);
  const patch=core.replaceEmbed(text,1,'新题');
  assert.equal(text.slice(0,patch.from)+patch.insert+text.slice(patch.to),
    '![[同一题]]\n!![[新题]]\n![[一组题]]\n');
});
test('manual command inserts !![] before an existing whole prompt without changing it',()=>{
  const f=fixture('## 课堂练习\n求 $x$。');
  f.manual();
  assert.equal(f.result(),'## 课堂练习\n!![]\n\n求 $x$。');
  const blocked=fixture('~~~markdown\n求 $x$。\n~~~');
  blocked.manual();
  assert.equal(blocked.writes.length,0);
  assert.match(blocked.error(),/受保护/);
});