import assert from 'node:assert/strict';
import desktopEdit from '../../src/handout-edit.cjs';

// Use the desktop editor's actual patches and a separately specified expected ordering.
export function desktopHandoutFixture() {
  const heading=['---','type: "讲义"','---','# 条件判断'];
  const first=['### 例1　充分条件','先观察方向。','!![[甲]]','> [!teacher]- 点拨','> 第一组的点评保持原位。'];
  const second=['### 例2　必要条件','只做第一问。','!![[甲]]','> [!teacher]- 点拨','> 先找必要条件，再举反例。',
    '#### 变式2　逆命题','!![[乙]]','> [!teacher]- 变式点评','> 写出反例并说明理由。'];
  const tail=['## 自测','','课后检查。',''];
  const original=[...heading,...first,...second,...tail].join('\n');
  const firstLine=heading.length, groupStart=firstLine+first.length;
  const groupEnd=groupStart+second.length-1, replaceLine=groupStart+2, insertLine=groupEnd+2;
  const patched=(text,p)=>text.slice(0,p.from)+p.insert+text.slice(p.to);
  const inserted=patched(original,desktopEdit.insertEmbed(original,insertLine,'题库/丁',true,insertLine,'question'));
  const replaced=patched(inserted,desktopEdit.replaceEmbed(inserted,replaceLine,'题库/丙'));
  const moved=patched(replaced,desktopEdit.moveLines(replaced,groupStart,groupEnd,firstLine));
  const finalSecond=second.map((s,i)=>i===2?'!![[题库/丙]]':s), finalTail=['## 自测','!![[题库/丁]]','课后检查。',''];
  assert.equal(inserted,[...heading,...first,...second,...finalTail].join('\n'));
  assert.equal(replaced,[...heading,...first,...finalSecond,...finalTail].join('\n'));
  assert.equal(moved,[...heading,...finalSecond,...first,...finalTail].join('\n'));
  return {original,inserted,replaced,moved,insertLine,replaceLine};
}

// Stringified into Chromium by the installed-package harness. Only the candidate bundle implements the commands.
export async function runHandoutCases({run,ok,equal,until},fixture) {
  function lesson(h) {
    const cards=new Map();
    for(const [name,stem] of [['甲','判断原命题方向。'],['乙','写出逆命题。'],['丙','从反例判断条件。'],['丁','自测专用题干。']]) {
      cards.set(name,h.addCard(name,{},stem));
    }
    const course=h.file('讲义/条件判断.md',fixture.original);
    h.file('讲义/其他讲义.md','## 其他组\n![[甲]]\n');
    const files=()=>[...h.nodes.values()].filter(f=>f.extension).map(f=>[f.path,f.content]);
    const pristine=files();
    const cache=h.app.metadataCache;
    cache.getFileCache=f=>({frontmatter:f===course?{type:'讲义'}:f?.path.startsWith('题库/')?{question_type:'fill_blank'}:{}});
    cache.getFirstLinkpathDest=t=>h.nodes.get(t+'.md')||cards.get(t)||null;
    cache.fileToLinktext=f=>f.path.slice(0,-3);
    const view=new h.MarkdownView();
    view.file=course; view.getMode=()=>'source';
    h.app.workspace.getActiveViewOfType=type=>view instanceof type?view:null;
    let text=fixture.original,line=0;
    const writes=[];
    const toOffset=pos=>text.split('\n').slice(0,pos.line).reduce((n,s)=>n+s.length+1,0)+pos.ch;
    view.editor={
      getCursor:()=>({line,ch:0}),somethingSelected:()=>false,getValue:()=>text,
      offsetToPos(offset) {const parts=text.slice(0,offset).split('\n');return {line:parts.length-1,ch:parts.at(-1).length};},
      replaceRange(insert,from,to) {
        const start=toOffset(from),end=toOffset(to);writes.push({start,end,insert});
        text=text.slice(0,start)+insert+text.slice(end);
      }
    };
    const cmd=h.commands.get('edit-current-handout');
    ok(typeof cmd?.editorCallback==='function','installed editor command is registered');
    return {cards,writes,getText:()=>text,externalEdit:body=>{text=body;},start(at) {line=at;return cmd.editorCallback(view.editor,view);},
      assertSources:()=>equal(files(),pristine,'lesson on disk, other lesson and all original question sources remain unchanged')};
  }
  async function picker(title) {
    const active=()=>[...document.querySelectorAll('.prompt input')].find(el=>el.placeholder.includes(title));
    await until(active,'open picker '+title);
    return active().closest('.prompt');
  }
  async function tap(title,label,{query='',detail=''}={}) {
    const modal=await picker(title),input=modal.querySelector('input');
    if(query){input.value=query;input.dispatchEvent(new Event('input',{bubbles:true}));}
    const rows=[...modal.querySelectorAll('.suggestion-item')];
    const choice=rows.find(row=>row.firstElementChild?.textContent===label&&row.textContent.includes(detail));
    ok(choice,'missing choice '+label+' in '+title+' / '+rows.map(x=>x.textContent).join(', '));
    choice.click();
  }

  await run('installed tablet handout command inserts, replaces one repeated card, and moves an example with its variant and both notes',{},async h=>{
    const l=lesson(h);
    let pending=l.start(fixture.insertLine);
    await tap('编辑讲义','在光标处加题');
    await tap('加入讲义','丁',{query:'自测专用题干'});
    await pending;
    equal(l.getText(),fixture.inserted,'same insertion as desktop');
    pending=l.start(fixture.replaceLine);
    await tap('编辑讲义','替换讲义中的题卡');
    await tap('要替换的一处','甲',{detail:'光标所在题'});
    await tap('替换为','丙',{query:'从反例判断'});
    await tap('核对原题旁','替换为「丙」并保留原有文字',{detail:'先找必要条件，再举反例'});
    await pending;
    equal(l.getText(),fixture.replaced,'same replacement as desktop including the earlier occurrence and teacher notes');
    pending=l.start(fixture.replaceLine);
    await tap('编辑讲义','移动整组题目');
    await tap('选择要移动的第一道题','丙');
    await tap('最后一道题','乙',{detail:'2 道 · 丙 → 乙'});
    await tap('目标题位','例1　充分条件');
    await tap('将题组移动到「例1　充分条件」','放到标题之前',{detail:'2 道 · 丙 → 乙'});
    await pending;
    equal(l.getText(),fixture.moved,'same complete group rotation as desktop including variant and both teacher callouts');
    equal(l.writes.length,3,'one undoable buffer change per operation');
    l.assertSources();
  });

  await run('installed handout editor cancellation and stale lecture or source choices never apply a patch',{},async h=>{
    const l=lesson(h);
    let pending=l.start(fixture.replaceLine);
    await tap('编辑讲义','替换讲义中的题卡');
    await tap('要替换的一处','甲',{detail:'光标所在题'});
    const modal=await picker('替换为');
    modal.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await pending;
    equal(l.getText(),fixture.original,'cancelled choice preserves the whole note');
    pending=l.start(fixture.replaceLine);
    await tap('编辑讲义','移动整组题目');
    await tap('选择要移动的第一道题','甲',{detail:'光标所在题'});
    await tap('最后一道题','乙',{detail:'2 道 · 甲 → 乙'});
    await tap('目标题位','例1　充分条件');
    const finalChoice=await picker('将题组移动到「例1　充分条件」');
    finalChoice.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await pending;
    equal(l.getText(),fixture.original,'cancel at final group placement retains all lesson text');
    pending=l.start(fixture.insertLine);
    await tap('编辑讲义','在光标处加题');
    await picker('加入讲义');
    l.externalEdit(fixture.original+'独立编辑\n');
    await tap('加入讲义','丁');
    await pending;
    equal(l.getText(),fixture.original+'独立编辑\n','stale picker kept independent edit');
    ok(h.notices.some(text=>text.includes('讲义已切换或正文已变化')),'stale buffer notice');
    l.assertSources();
    pending=l.start(fixture.replaceLine);
    await tap('编辑讲义','替换讲义中的题卡');
    await tap('要替换的一处','甲',{detail:'光标所在题'});
    await tap('替换为','丙');
    await picker('核对原题旁');
    const card=l.cards.get('丙'),changed=card.content+'\n更新的题干';
    await h.app.vault.modify(card,changed);
    await tap('核对原题旁','替换为「丙」并保留原有文字');
    await pending;
    equal(h.nodes.get(card.path).content,changed,'external source edit survives');
    equal(l.getText(),fixture.original+'独立编辑\n','changed candidate rejected');
    ok(h.notices.some(text=>text.includes('所选题卡已变动')),'stale question notice');
    equal(l.writes.length,0,'no partial or stale buffer edits');
  });
}
