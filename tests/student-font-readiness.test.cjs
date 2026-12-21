'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname,'../src/plugin.js'),'utf8');
let finishCount = 0;
const api = vm.runInNewContext(source+'\n({mwbWithAnswerMeasurement,mwbStableHandoutProjection,handoutPlan,active:()=>!!mwbAnswerMeasurement})',{
  module:{exports:{}}, require:name=>name==='obsidian'?{
    Plugin:class{},Modal:class{},ItemView:class{},renderMath:()=>({}),
    finishRenderMath:async()=>{finishCount++;}
  }:require(name),console,performance,setTimeout,clearTimeout
});
function fixture(status='loaded',trigger=false,glyph=null) {
  const probes = new Set();
  const fonts = {status,ready:Promise.resolve()};
  const doc = {nodeType:9,fonts,defaultView:{getComputedStyle:()=>({fontSize:'10px'})},
    body:{appendChild:probe=>probes.add(probe)},
    createElement:()=>({
      style:{},setAttribute(){},appendChild(){},querySelector:()=>null,
      querySelectorAll:s=>s==='mjx-c'&&glyph?[glyph]:[],
      getBoundingClientRect(){
        if(trigger){trigger=false;fonts.status='loading';return {width:10,height:10};}
        return {width:60,height:10};
      },
      remove(){probes.delete(this);}
    })
  };
  let passes=0;
  const run=(signal,markdown='填写 ?{$a_{n+1}$}。')=>api.mwbStableHandoutProjection(doc,()=>{
    passes++;return api.handoutPlan(markdown,'student',{});
  },signal);
  return {doc,fonts,run,get passes(){return passes;},clean(){
    assert.equal(probes.size,0);
    assert.equal(api.active(),false);
  }};
}
test('student handout discards estimated widths and releases all answer material before awaiting fonts',async()=>{
  const before = finishCount;
  const cold=fixture('loading'),hot=fixture();
  let resolve; cold.fonts.ready=new Promise(r=>{resolve=r;});
  const p=cold.run();
  cold.clean();
  const warm=await hot.run();
  assert.equal(hot.passes,1);
  cold.fonts.status='loaded';resolve();
  const stable=await p;
  assert.equal(stable.markdown,warm.markdown);
  assert.match(stable.markdown,/width:6\.36em/);
  assert.doesNotMatch(stable.markdown,/a_|\?\{/);
  assert.equal(finishCount-before,1);
  assert.equal(cold.passes,2);cold.clean();hot.clean();
});
test('a rectangle read starting a new font load invalidates even a finite first width',async()=>{
  const s=fixture('loaded',true);
  const p=s.run();
  assert.equal(s.fonts.status,'loading');
  s.fonts.status='loaded';
  assert.match((await p).markdown,/width:6\.36em/);
  assert.equal(s.passes,2);s.clean();
});
test('no fill does not await unrelated fonts, cancelled retry never returns a projection',async()=>{
  const s=fixture('loading');
  s.fonts.ready=new Promise(()=>{});
  const controller=new AbortController();
  const p=s.run(controller.signal);s.clean();controller.abort();
  await assert.rejects(p,e=>e.code==='MWB_RENDER_ABORTED');
  assert.equal(s.passes,1);
  const plain=await s.run(undefined,'普通正文。');
  assert.match(plain.markdown,/普通正文/);assert.equal(s.passes,2);s.clean();
});
test('unsettled measurements stop at a bounded retry count and do not expose a fallback',async()=>{
  const s=fixture('loading');
  await assert.rejects(s.run(),/字体尚未稳定/);
  assert.equal(s.passes,3);s.clean();
});

test('loaded fonts with one unstyled CHTML glyph invalidate a nonzero formula measurement',async()=>{
  const before=finishCount;
  const s=fixture('loaded',false,{textContent:'∪',getBoundingClientRect(){
    return finishCount===before ? {width:0,height:0} : {width:8,height:7};
  }});
  const p=s.run(undefined,'范围 ?{$(0,2)\\cup(2,+\\infty)$}。');
  s.clean();
  const ready=await p;
  assert.equal(s.fonts.status,'loaded');
  assert.equal(finishCount-before,1);
  assert.equal(s.passes,2);
  assert.match(ready.markdown,/width:6\.36em/);
  assert.doesNotMatch(ready.markdown,/cup|infty/);
  s.clean();
});
test('persistent missing metrics stop output, while legitimate zero advances need no retry',async()=>{
  const s=fixture('loaded',false,{textContent:'∞',getBoundingClientRect:()=>({width:0,height:0})});
  await assert.rejects(s.run(),/字体尚未稳定/);
  assert.equal(s.passes,3);s.clean();
  for(const [textContent,height] of [['\u2061',0],['̂',3]]) {
    const normal=fixture('loaded',false,{textContent,getBoundingClientRect:()=>({width:0,height})});
    await normal.run();assert.equal(normal.passes,1);normal.clean();
  }
});

test('synchronous projections outside the student handout keep their original measurement path',()=>{
  let reads=0;
  const s=fixture('loaded',false,{textContent:'∞',getBoundingClientRect(){reads++;return {width:0,height:0};}});
  const plan=api.mwbWithAnswerMeasurement(s.doc,()=>api.handoutPlan('填写 ?{$x$}。','student',{}));
  assert.match(plan.markdown,/width:6\.36em/);
  assert.equal(reads,0);
  s.clean();
});
