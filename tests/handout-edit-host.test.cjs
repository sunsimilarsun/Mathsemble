'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const obsidian = {Plugin:class {}, Modal:class {}, Notice:class {}, MarkdownView:class {}};
const scope = {module:{exports:{}}, require:name => name === 'obsidian' ? obsidian : require(name)};
const bundle = fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
vm.runInNewContext(bundle + '\nglobalThis.edit = mwbEditCurrentHandout;',scope);

function fixture() {
  const lesson = {path:'讲义/第一课.md',extension:'md'};
  const card = {path:'题库/题 A.md',basename:'题 A',extension:'md',stat:{mtime:1,size:60}};
  const other = {...card,path:'另库/题 A.md'};
  const fm = new Map([[card,{question_type:'short_answer'}],[other,{question_type:'short_answer'}]]);
  const files = new Map([lesson,card,other].map(file => [file.path,file]));
  let text = '## 课堂练习\n\n', active;
  const writes = [];
  const editor = {
    getCursor:() => ({line:1,ch:0}), somethingSelected:() => false, getValue:() => text,
    offsetToPos:offset => offset,
    replaceRange(insert,from,to) { writes.push([from,to]); text = text.slice(0,from) + insert + text.slice(to); },
  };
  const view = {file:lesson,editor};
  active = view;
  const app = {
    workspace:{getActiveViewOfType:() => active},
    vault:{getAbstractFileByPath:p => files.get(p)},
    metadataCache:{
      getFileCache:file => ({frontmatter:fm.get(file)}),
      fileToLinktext:() => '题 A',
      getFirstLinkpathDest:target => target === '题 A' ? other : files.get(target + '.md'),
    },
  };
  const item = {kind:'question',path:card.path,title:'题 A',markdown:'---\nquestion_type: short_answer\n---\n求面积。'};
  const service = {browseIndex:async () => ({items:[{...item,kind:'knowledge'},{...item,identityConflict:true},item]})};
  const run = duringSelection => scope.edit(app,service,editor,view,(_app,_title,items) => {
    if (items[0].id) return items.find(row => row.id === 'insert');
    assert.deepEqual(Array.from(items,row => row.path),[card.path]);
    assert.match(items[0].detail,/求面积/);
    duringSelection?.();
    return items[0];
  });
  return {run,writes,card,files,lesson,getText:() => text,
    updateText:next => {text = next;}, switchView:() => {active = {editor:{},file:lesson};}};
}

test('host picker inserts an unambiguous question link in the live buffer with one undoable edit',async () => {
  const f = fixture();
  await f.run();
  assert.equal(f.getText(),'## 课堂练习\n!![[题库/题 A]]\n');
  assert.equal(f.writes.length,1);
});

test('switching the view or editing the lesson while the picker is open preserves newer work',async () => {
  for (const change of [f => f.updateText('并发编辑'),f => f.switchView(),f => f.files.delete(f.lesson.path)]) {
    const f = fixture();
    await assert.rejects(f.run(() => change(f)),/讲义已切换或正文已变化/);
    assert.equal(f.writes.length,0);
  }
});

test('a removed, replaced, or modified candidate cannot be inserted from an old picker',async () => {
  for (const change of [f => f.files.delete(f.card.path),f => f.files.set(f.card.path,{...f.card}),
    f => f.card.stat.mtime++]) {
    const f = fixture();
    await assert.rejects(f.run(() => change(f)),/所选题卡已变动/);
    assert.equal(f.writes.length,0);
  }
});
