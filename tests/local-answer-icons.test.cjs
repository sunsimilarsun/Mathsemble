'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname,'../src/plugin.js'),'utf8');
const key = 'getCssPropertyValue';
class Component {
  constructor(){ this.children = []; }
  addChild(c){ this.children.push(c); return c; }
  removeChild(c){ this.children.splice(this.children.indexOf(c),1); c.unloaded = true; }
}
class Box {
  constructor(value){this.value=value; this.lookups=[];}
  getCssPropertyValue(prop){this.lookups.push(prop);return prop==='--callout-icon'?this.value:'native';}
  closest(){return null;}
  querySelector(){return null;}
  getAttribute(){return 'answer';}
  get icon(){return this.getCssPropertyValue('--callout-icon');}
}
const original = Box.prototype[key];
function fixture(render) {
  const stages=[],published=[],owner=new Component();
  const host={Component,Plugin:class{},Modal:class{},Notice:class{},MarkdownView:class{},
    MarkdownRenderer:{render(_app,_src,root,_path,component){
      root.owner=component;return render(root,api,stages);
    }}};
  const ctx={console,performance,Buffer,setTimeout,clearTimeout,module:{exports:{}},require:n=>n==='obsidian'?host:require(n)};
  vm.runInNewContext(source+'\nglobalThis.api={mwbReadAnswerIcons,mwbRenderMarkdown,mwbAnswerIconBatches};',ctx);
  const {api}=ctx;
  const target={ownerDocument:{createElement(){
    const root={ownerDocument:{styleSheets:[],querySelector:()=>null},nodes:[new Box('star'),new Box('moon')],isConnected:false,closest:()=>({inert:true}),
      get firstChild(){return this.nodes[0];},remove(){this.isConnected=false;},contains(node){return this.nodes.includes(node);},
      querySelectorAll(){return this.nodes;}};
    stages.push(root);return root;
  }},appendChild(stage){stage.isConnected=true;},insertBefore(node,root){published.push(node);root.nodes.shift();}};
  return {owner,published,stages,run:(signal,enabled=true)=>api.mwbRenderMarkdown({},'body',target,'lesson.md',owner,3000,signal,false,enabled)};
}
test('cache belongs only to a registered staging root, each icon has one lookup and async continuations see native methods',async()=>{
  const f=fixture(async (root,api)=>{
    const other={...root,nodes:[new Box('x'),new Box('y')]};
    api.mwbReadAnswerIcons(other);
    assert.ok(other.nodes.every(n=>!Object.hasOwn(n,key)));
    api.mwbReadAnswerIcons(root);
    const [a,b]=root.nodes;
    assert.ok(Object.hasOwn(a,key)&&Object.hasOwn(b,key));
    assert.equal(a.getCssPropertyValue('--color'),'native');
    assert.equal(a.icon,'star');assert.ok(!Object.hasOwn(a,key));
    assert.deepEqual(a.lookups,['--callout-icon','--color']);
    assert.equal(Box.prototype[key],original);
    await Promise.resolve();
    assert.ok(!api.mwbAnswerIconBatches.has(root));
    assert.ok(!Object.hasOwn(b,key));
    assert.equal(b.icon,'moon');
  });
  await f.run();assert.equal(f.published.length,2);assert.equal(f.owner.children.length,1);
});
test('dynamic style invalidates the temporary tree, releases its owner and publishes only the single native replay',async()=>{
  const f=fixture((root,api,stages)=>{
    api.mwbReadAnswerIcons(root);
    const [a,b]=root.nodes;
    assert.equal(Object.hasOwn(a,key),stages.length===1);
    assert.equal(a.icon,'star');b.value='heart';
    b.chosen=b.icon;
    assert.equal(b.chosen,stages.length===1?'moon':'heart');
  });
  await f.run();assert.equal(f.stages.length,2);assert.equal(f.published.length,2);
  assert.ok(f.stages[0].owner.unloaded);assert.equal(f.owner.children.length,1);
  assert.equal(f.owner.children[0],f.stages[1].owner);assert.equal(f.published[1].chosen,'heart');
});
test('throw and cancellation leave no callable overlay or published nodes',async()=>{
  for(const cancel of [true,false]){
    const controller=new AbortController();
    const f=fixture((root,api)=>{
      api.mwbReadAnswerIcons(root);
      assert.ok(root.nodes.every(n=>Object.hasOwn(n,key)));
      if(!cancel)throw Error('renderer failed');
      controller.abort();assert.equal(root.nodes[0].icon,'star');
      assert.equal(root.nodes[0].lookups.length,2);
    });
    await assert.rejects(f.run(controller.signal));
    assert.ok(f.stages[0].nodes.every(n=>!Object.hasOwn(n,key)));
    assert.equal(f.published.length,0);assert.equal(f.owner.children.length,0);
  }
});
test('ordinary, incompatible and non-inert roots keep their own getters',async()=>{
  for(const type of ['ordinary','live','detached','own','fixed','nested','svg','missing','invalid']){
    const f=fixture((root,api)=>{
      const [a,b]=root.nodes;
      if(type==='live')root.closest=()=>({inert:false});
      if(type==='detached')root.isConnected=false;
      if(type==='own')b[key]=()=> 'custom';
      if(type==='fixed')Object.preventExtensions(b);
      if(type==='nested')b.closest=()=>({});
      if(type==='svg')b.querySelector=()=>({});
      if(type==='missing')b[key]=undefined;
      if(type==='invalid')b.value='url(invalid)';
      const ref=b[key];api.mwbReadAnswerIcons(root);
      assert.equal(a[key],original);assert.equal(b[key],ref);assert.equal(Box.prototype[key],original);
    });
    await f.run(undefined,type!=='ordinary');
  }
});

test('dynamic, inaccessible and indirect icon definitions never enter the fast path',async()=>{
  for(const mode of ['has','variable','nested','unreadable','theme','inline','adopted','static']){
    const f=fixture((root,api)=>{
      const doc=root.ownerDocument, [a,b]=root.nodes;
      const rule={selectorText:'.callout[data-callout="answer"]',style:{getPropertyValue:()=>mode==='variable'?'var(--symbol)':'star'}};
      if(mode==='has')rule.selectorText+='.callout:not(:has(svg))';
      if(mode==='nested')doc.styleSheets.push({cssRules:[{cssRules:[rule]}]});
      else if(mode==='unreadable')doc.styleSheets.push({get cssRules(){throw Error('cross origin')}});
      else if(mode==='theme')doc.querySelector=()=>({});
      else if(mode==='inline')a.style={getPropertyValue:()=>'heart'};
      else if(mode==='adopted')doc.adoptedStyleSheets=[{}];
      else doc.styleSheets.push({cssRules:[rule]});
      api.mwbReadAnswerIcons(root);
      assert.equal(Object.hasOwn(a,key),mode==='static');
      assert.equal(Object.hasOwn(b,key),mode==='static');
    });
    await f.run();
  }
});
test('cancellation during the final CSS check never publishes a tree',async()=>{
  const controller=new AbortController();
  const f=fixture((root,api)=>{
    const a=root.nodes[0];
    Object.defineProperty(a,'value',{get(){
      if(a.lookups.length===2)controller.abort();
      return 'star';
    }});
    api.mwbReadAnswerIcons(root);assert.equal(a.icon,'star');
  });
  await assert.rejects(f.run(controller.signal));
  assert.equal(f.published.length,0);assert.equal(f.owner.children.length,0);
});
