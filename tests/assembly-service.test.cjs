'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../src/assembly-core.cjs');
const {compileMarkdown,collectMediaDependencies}=require('../src/assembly-markdown.cjs');
const createService=require('../src/assembly-service.cjs');
const createView=require('../src/assembly-view.cjs');

const source=(metadata,body)=>`---\n${JSON.stringify(metadata)}\n---\n${body}`;
const q=(id='Q1',body='函数最小值为 ?{1}。')=>source({id,subject:'高中数学',question_type:'fill_blank',role:'训练',knowledge_nodes:['[[集合]]']},body);
const k=(id='K1')=>source({id,type:'知识点',title:'集合',aliases:['集合表示']},'# 集合\n\n完整知识正文。\n\n## 子集\n\n每个小节保留。');

function fixture(initial={},saved={}) {
  const nodes=new Map(),writes=[],reads=[],opened=[],previews=[];
  const listeners=new Set();
  const trigger=(event,...args)=>{for(const ref of [...listeners])if(ref.event===event)ref.callback(...args);};
  function folder(path) {
    if(nodes.has(path))return nodes.get(path);
    const parent=path.includes('/')?folder(path.slice(0,path.lastIndexOf('/'))):null;
    const node={path,name:path.split('/').pop(),children:[]}; nodes.set(path,node); if(parent)parent.children.push(node); return node;
  }
  function file(path,content) {
    const parent=path.includes('/')?folder(path.slice(0,path.lastIndexOf('/'))):null;
    const name=path.split('/').pop();
    const node={path,name,basename:name.replace(/\.[^.]+$/,''),extension:name.split('.').pop(),content,parent,stat:{mtime:1,size:content.length}};
    nodes.set(path,node);if(parent)parent.children.push(node);return node;
  }
  Object.entries(initial).forEach(([path,body])=>file(path,body));
  const vault={getAbstractFileByPath:path=>nodes.get(path)||null,
    on:(event,callback)=>{const ref={event,callback};listeners.add(ref);return ref;},
    offref:ref=>listeners.delete(ref),
    getMarkdownFiles:()=>[...nodes.values()].filter(n=>n.extension==='md'),
    async read(node){if(!node||node.children)throw Error('not file');reads.push(node.path);return node.content;},
    async createFolder(path){if(nodes.has(path))throw Error('exists');writes.push(['folder',path]);return folder(path);},
    async create(path,text){if(nodes.has(path))throw Error('exists');writes.push(['create',path]);const node=file(path,text);trigger('create',node);return node;},
    async modify(node,text){if(node.children)throw Error('not file');writes.push(['modify',node.path]);node.content=text;node.stat.mtime++;trigger('modify',node);},
  };
  let stored=JSON.parse(JSON.stringify(saved));
  const plugin={app:{vault,metadataCache:{getFirstLinkpathDest:(target,from)=>{
    const direct=nodes.get(target)||nodes.get(target+'.md'); if(direct)return direct;
    const prefix=from.includes('/')?from.slice(0,from.lastIndexOf('/')+1):'';
    return nodes.get(prefix+target)||nodes.get(prefix+target+'.md')||null;
  }},workspace:{getLeaf:()=>({openFile:async node=>opened.push(node.path)})}},
    loadData:async()=>stored,saveData:async next=>{stored=JSON.parse(JSON.stringify(next));}};
  const deps={core,compileMarkdown,collectMediaDependencies,parseYaml:JSON.parse,previewFile:async node=>previews.push(node.path)};
  return {nodes,writes,reads,opened,previews,vault,plugin,deps,file,folder,trigger,listenerCount:()=>listeners.size,
    service:createService(plugin,deps),getStored:()=>stored,
    rename(oldPath,newPath){const node=nodes.get(oldPath);assert(node);nodes.delete(oldPath);node.parent.children=node.parent.children.filter(n=>n!==node);node.path=newPath;node.name=newPath.split('/').pop();node.basename=node.name.replace(/\.md$/,'');node.parent=folder(newPath.slice(0,newPath.lastIndexOf('/')));node.parent.children.push(node);nodes.set(newPath,node);trigger('rename',node,oldPath);},
    remove(path){const node=nodes.get(path);assert(node);nodes.delete(path);node.parent.children=node.parent.children.filter(n=>n!==node);trigger('delete',node);}
  };
}
const roots={questionRoots:['题库'],knowledgeRoots:['知识'],recursive:true};
const emptyGroup={questionRoots:[],knowledgeRoots:[],methodRoots:[]};
const unboundSettings={...roots,methodRoots:[],subjectRoots:{'初中数学':emptyGroup,'高中数学':emptyGroup}};
test('restored browsing reconciles edits, moves and deletions, while compiling still verifies original text',async t=>{
  const a='题库/A.md',b='题库/B.md',c='题库/C.md',d='题库/D.md';
  const f=fixture({[a]:q('A','甲题'),[b]:source({id:'B',question_type:'choice',教学阶段:['高二下','总复习']},'乙题'),[c]:q('C'),[d]:q('D')},{assemblySettings:roots});
  let saved;
  const store={load:async()=>structuredClone(saved),save:async value=>{saved=structuredClone(value);}};
  const start=()=>{const service=createService(f.plugin,{...f.deps,browseStore:store});t.after(()=>service.disposeBrowseIndex());return service;};
  const first=start(),initial=await first.browseIndex(roots);
  await first.flushBrowseStore();first.disposeBrowseIndex();
  assert.equal(saved.version,2);
  saved.version=1; // Restore a cache written by the original 0.6.0 release.
  const next=start();f.reads.length=0;
  const restored=await next.browseIndex(roots);
  assert.deepEqual(restored.items.map(i=>i.key),initial.items.map(i=>i.key));
  assert.equal(Object.hasOwn(saved.entries.find(row=>row.path===b).record,'teachingStages'),false);
  assert.deepEqual(core.filterItems(restored,{kind:'question',teachingStage:'高二下'}).map(i=>i.id),['B']);
  assert.deepEqual(f.reads,[]);
  next.disposeBrowseIndex();

  await f.vault.modify(f.nodes.get(b),q('B','修改后'));
  f.rename(c,'题库/迁移/C.md');f.remove(d);await f.vault.create('题库/E.md',q('E'));
  const changed=start();f.reads.length=0;let provisional;
  const updated=await changed.browseIndex(roots,{onCachedIndex:index=>{provisional=index;}});
  assert.deepEqual(provisional.items.map(i=>i.path),[a]);
  assert.deepEqual(f.reads.sort(),[b,'题库/E.md','题库/迁移/C.md'].sort());
  assert.deepEqual(updated.items.map(i=>i.id).sort(),['A','B','C','E']);
  const plan=core.addItem(core.createPlan('原文核对'),updated.items.find(i=>i.id==='A'));
  assert.match((await changed.compile(plan,updated)).markdown,/甲题/);
  // Editing tools can preserve timestamps and length. The source text must win at export.
  f.nodes.get(a).content=q('A','新题');
  await assert.rejects(changed.compile(plan,updated),/来源已变化/);
});

test('damaged cached rows are reread and a directory change only invalidates that subtree',async t=>{
  const a='题库/甲/A.md',b='题库/乙/B.md',f=fixture({[a]:q('A'),[b]:q('B')});
  const first=await f.service.browseIndex(roots);
  let stored={version:1,config:roots,entries:first.items.map(item=>({path:item.path,...f.nodes.get(item.path).stat,
    record:{path:item.path,kind:item.kind,markdown:item.markdown,metadata:item.metadata}}))};
  stored.entries.find(row=>row.path===a).record.markdown=null;
  const service=createService(f.plugin,{...f.deps,browseStore:{load:async()=>stored,save:async s=>{stored=s;}}});
  t.after(()=>{f.service.disposeBrowseIndex();service.disposeBrowseIndex();});
  f.reads.length=0;
  const repaired=await service.browseIndex(roots);
  assert.deepEqual(f.reads,[a]);assert.equal(repaired.items.length,2);
  f.reads.length=0;f.trigger('modify',f.nodes.get('题库/乙'));
  await service.browseIndex(roots);assert.deepEqual(f.reads,[b]);
});

test('a total browse deadline is a scan failure, independent of individual file timeouts',async t=>{
  const f=fixture({'题库/A.md':q('A')});
  t.after(()=>f.service.disposeBrowseIndex());
  f.vault.read=()=>new Promise(()=>{});
  await assert.rejects(f.service.browseIndex(roots,{timeoutMs:20,resourceTimeoutMs:1000}),
    {code:'MWB_ASSEMBLY_TIMEOUT',timeoutScope:'scan'});
});

test('a local storage failure still allows browsing, and a later save can recover',async t=>{
  const f=fixture({'题库/A.md':q('A')});
  let writes=0,last;
  const browseStore={load:async()=>{throw Error('索引不可读');},save:async snapshot=>{
    if(++writes===1) throw Error('磁盘不可用');
    last=snapshot;
  }};
  const service=createService(f.plugin,{...f.deps,browseStore});
  t.after(()=>service.disposeBrowseIndex());
  assert.equal((await service.browseIndex(roots)).items.length,1);
  await service.flushBrowseStore();
  await f.vault.create('题库/B.md',q('B'));
  assert.equal((await service.browseIndex(roots)).items.length,2);
  await service.flushBrowseStore();assert.equal(last.entries.length,2);
});

async function prepared(extra={}) {
  const f=fixture({'题库/题.md':q(),'知识/集合.md':k(),...extra});
  await f.service.saveSettings(roots); const index=await f.service.scan();
  let plan=core.createPlan('集合复习');
  plan=core.addItem(plan,index.items.find(i=>i.kind==='knowledge'));
  plan=core.addItem(plan,index.items.find(i=>i.id==='Q1'));
  return {...f,index,plan};
}

test('scan respects source roots, recursion and exclusions without writing notes',async()=>{
  const f=fixture({'题库/题.md':q(),'题库/子目录/二.md':q('Q2'),'题库/模板&规范/示例.md':q('Q3'),
    '题库/ExamExports/旧输出.md':q('Q4'),'题库/.trash/旧题.md':q('Q5'),
    '其他/无关.md':q('Q6'),'知识/集合.md':k(),'知识/README.md':k('K2'),
    '知识/_高中知识登记/索引.md':k('K3')});
  await f.service.saveSettings(roots);
  const before=[...f.nodes.values()].filter(n=>n.extension).map(n=>[n.path,n.content]);
  const index=await f.service.scan();
  assert.deepEqual(index.items.map(i=>i.id).sort(),['K1','Q1','Q2']);
  assert.equal(f.writes.length,0);
  assert.deepEqual(before,[...f.nodes.values()].filter(n=>n.extension).map(n=>[n.path,n.content]));
  assert(!f.reads.includes('其他/无关.md'));
  const shallow=await f.service.scan({...roots,recursive:false});
  assert.deepEqual(shallow.items.map(i=>i.id).sort(),['K1','Q1']);
});

test('browse reuses a warm snapshot, rereads only an edited file and leaves verification scans fresh',async t=>{
  const firstPath='题库/甲.md',otherPath='题库/乙.md',notePath='知识/集合.md';
  const f=fixture({[firstPath]:q('Q1','旧正文'),[otherPath]:q('Q2'),[notePath]:k()});
  t.after(()=>f.service.disposeBrowseIndex());
  const first=await f.service.browseIndex(roots);
  assert.deepEqual(f.reads.slice().sort(),[firstPath,otherPath,notePath].sort());
  f.reads.length=0;
  assert.equal(await f.service.browseIndex({...roots}),first);
  assert.deepEqual(f.reads,[]);
  const file=f.nodes.get(firstPath),originalStat={...file.stat};
  file.content=q('Q1','新正文');
  assert.equal(file.content.length,originalStat.size);
  f.trigger('modify',file); // Obsidian can report an edit within one filesystem timestamp tick.
  const changed=await f.service.browseIndex(roots);
  assert.deepEqual(file.stat,originalStat);
  assert.deepEqual(f.reads,[firstPath]);
  assert.match(first.items.find(item=>item.id==='Q1').markdown,/旧正文/);
  assert.match(changed.items.find(item=>item.id==='Q1').markdown,/新正文/);
  assert.equal(await f.service.browseIndex(roots),changed);
  assert.deepEqual(f.reads,[firstPath]);
  f.reads.length=0;
  file.content=q('Q1','外部编辑未发事件');
  const verified=await f.service.scan(roots);
  assert.deepEqual(f.reads.slice().sort(),[firstPath,otherPath,notePath].sort());
  assert.match(verified.items.find(item=>item.id==='Q1').markdown,/外部编辑未发事件/);
  f.service.disposeBrowseIndex();
  assert.equal(f.listenerCount(),0);
});

test('browse recomputes duplicate identities when notes are created, renamed in or out of scope, or deleted',async t=>{
  const f=fixture({'题库/A.md':q('A')});
  t.after(()=>f.service.disposeBrowseIndex());
  const duplicates=index=>index.issues.filter(issue=>issue.code==='duplicate-id').length;
  const first=await f.service.browseIndex(roots);
  assert.equal(first.items[0].key,'id:A');
  await f.vault.create('题库/B.md',q('A'));
  const created=await f.service.browseIndex(roots);
  assert.equal(duplicates(created),1);
  assert.deepEqual(created.items.map(item=>item.identityConflict),[true,true]);
  f.rename('题库/B.md','其他/B.md');
  const outside=await f.service.browseIndex(roots);
  assert.equal(duplicates(outside),0);
  assert.deepEqual(outside.items.map(item=>[item.path,item.key]),[['题库/A.md','id:A']]);
  f.rename('其他/B.md','题库/C.md');
  const returned=await f.service.browseIndex(roots);
  assert.equal(duplicates(returned),1);
  assert.deepEqual(returned.items.map(item=>item.path).sort(),['题库/A.md','题库/C.md']);
  f.remove('题库/A.md');
  const remaining=await f.service.browseIndex(roots);
  assert.equal(duplicates(remaining),0);
  assert.deepEqual(remaining.items.map(item=>[item.path,item.key]),[['题库/C.md','id:A']]);
});

test('an unreadable changed card is omitted, healthy cards stay available, and only the failed read is retried',async t=>{
  const path='题库/A.md',f=fixture({[path]:q('A','上次正文'),'题库/B.md':q('B','健康题卡')});
  t.after(()=>f.service.disposeBrowseIndex());
  const first=await f.service.browseIndex(roots);
  await f.vault.modify(f.nodes.get(path),q('A','修订正文'));
  const read=f.vault.read;
  let attempts=0;
  f.vault.read=async()=>{attempts++;throw Error('临时读取中断');};
  const progress=[];
  const attempt=await f.service.browseIndex(roots,{onProgress:p=>progress.push(p)});
  assert.equal(attempts,1);
  assert.deepEqual(attempt.items.map(item=>item.id),['B']);
  assert(attempt.issues.some(issue=>issue.path===path && issue.code==='read-error' && issue.retryable));
  assert.deepEqual(progress.at(-1),{processed:2,total:2,failed:1});
  assert.match(first.items[0].markdown,/上次正文/);
  f.vault.read=read;f.reads.length=0;
  const retried=await f.service.browseIndex(roots);
  assert.deepEqual(f.reads,[path]);
  assert.match(retried.items[0].markdown,/修订正文/);
  assert.deepEqual(retried.issues,[]);
  assert.equal(await f.service.browseIndex(roots),retried);
  assert.deepEqual(f.reads,[path]);
});

test('a normal browse retry recovers repaired frontmatter even when file stamps and size stay unchanged',async t=>{
  const path='题库/修复.md',good=q('FIXED'),bad=good.replace('"id":','"id"!');
  assert.equal(Buffer.byteLength(good),Buffer.byteLength(bad));
  const f=fixture({[path]:bad,'题库/正常.md':q('OK')});
  t.after(()=>f.service.disposeBrowseIndex());
  const failed=await f.service.browseIndex(roots);
  assert.deepEqual(failed.items.map(item=>item.id),['OK']);
  assert.ok(failed.issues.some(issue=>issue.path===path&&issue.retryable));
  const file=f.nodes.get(path),stamp={...file.stat};
  file.content=good; // External fix without an Obsidian modify event.
  f.reads.length=0;
  const repaired=await f.service.browseIndex(roots);
  assert.deepEqual(file.stat,stamp);
  assert.deepEqual(repaired.items.map(item=>item.id).sort(),['FIXED','OK']);
  assert.ok(!repaired.issues.some(issue=>issue.path===path));
  assert.deepEqual(f.reads,[path]);
});

test('a browse retries one concurrent source change, then rejects a second change without publishing',async t=>{
  for(const changes of [1,2])await t.test(changes+' changes while reading',async t=>{
    const path='题库/A.md',f=fixture({[path]:q('A','已发布正文')});
    t.after(()=>f.service.disposeBrowseIndex());
    const first=await f.service.browseIndex(roots),file=f.nodes.get(path),read=f.vault.read;
    await f.vault.modify(file,q('A','开始刷新'));
    let attempts=0;
    f.vault.read=async node=>{
      const captured=await read(node);
      if(++attempts<=changes)await f.vault.modify(node,q('A','并发修订'+attempts));
      return captured;
    };
    if(changes===1) {
      const refreshed=await f.service.browseIndex(roots);
      assert.match(refreshed.items[0].markdown,/并发修订1/);
      assert.equal(await f.service.browseIndex(roots),refreshed);
    } else {
      await assert.rejects(f.service.browseIndex(roots));
      f.vault.read=read;
      const later=await f.service.browseIndex(roots);
      assert.match(later.items[0].markdown,/并发修订2/);
    }
    assert.equal(attempts,2);
    assert.match(first.items[0].markdown,/已发布正文/);
  });
});

test('a single file timeout leaves a retryable issue without immediately rereading the file',async t=>{
  const path='题库/A.md',f=fixture({[path]:q('A','已发布正文')});
  t.after(()=>f.service.disposeBrowseIndex());
  const first=await f.service.browseIndex(roots),read=f.vault.read;
  await f.vault.modify(f.nodes.get(path),q('A','超时后恢复'));
  let attempts=0;
  f.vault.read=()=>{attempts++;return new Promise(()=>{});};
  const index=await f.service.browseIndex(roots,{resourceTimeoutMs:25});
  assert.equal(index.items.length,0);
  assert(index.issues.some(issue=>issue.path===path && issue.retryable && issue.message.includes('超时')));
  assert.equal(attempts,1);
  assert.match(first.items[0].markdown,/已发布正文/);
  f.vault.read=read;
  assert.match((await f.service.browseIndex(roots)).items[0].markdown,/超时后恢复/);
});

test('a cancelled browse cannot publish bytes returned by an in-flight read', {timeout:5000},async t=>{
  const path='题库/A.md',f=fixture({[path]:q('A','上次正文')});
  t.after(()=>f.service.disposeBrowseIndex());
  const first=await f.service.browseIndex(roots),file=f.nodes.get(path);
  await f.vault.modify(file,q('A','取消版本'));
  const read=f.vault.read,controller=new AbortController();
  let started,release;
  const entered=new Promise(resolve=>{started=resolve;});
  f.vault.read=async node=>{
    const stale=await read(node);
    started();
    await new Promise(resolve=>{release=resolve;});
    return stale;
  };
  f.reads.length=0;
  const pending=f.service.browseIndex(roots,{signal:controller.signal});
  await entered;
  const rejected=assert.rejects(pending,{name:'AbortError'});
  controller.abort();release();await rejected;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.reads,[path]);
  assert.match(first.items[0].markdown,/上次正文/);
  f.vault.read=read;f.reads.length=0;
  file.content=q('A','当前版本');
  const next=await f.service.browseIndex(roots);
  assert.deepEqual(f.reads,[path]);
  assert.match(next.items[0].markdown,/当前版本/);
  assert.equal(await f.service.browseIndex(roots),next);
});

test('an explicitly selected knowledge directory includes whole notes without YAML or invented IDs',async()=>{
  const f=fixture({'题库/题.md':q(),'知识/纯正文.md':'# 集合表示\n\n无元信息的完整知识正文。','知识/README.md':'目录导航'});
  await f.service.saveSettings(roots);
  const index=await f.service.scan(),item=index.items.find(item=>item.path==='知识/纯正文.md');
  assert(item,'Plain knowledge notes must be discoverable in the explicitly selected directory');
  assert.equal(item.kind,'knowledge');assert.equal(item.id,'');
  const plan=core.addItem(core.createPlan('普通知识讲义'),item);
  assert.match((await f.service.compile(plan,index)).markdown,/无元信息的完整知识正文/);
  assert.equal(f.writes.length,0);
});

test('chapter and section filters use the scanned question folders and optional card fields',async()=>{
  const f=fixture({
    '题库/第一章函数/题卡/A.md':q('A'),
    '题库/同步题库/C03函数/C03-S07奇偶性/题卡/B.md':q('B'),
    '题库/复习题库/题卡/C03/S07/C.md':q('C'),
    '题库/专题几何/基本性质/D.md':q('D'),
    '题库/专题代数/基本性质/E.md':q('E'),
    '题库/旧目录/F.md':source({id:'F',question_type:'choice',chapter_id:'旧章',section_id:'旧节'},'题干'),
    '题库/平铺.md':q('G'),
  });
  const index=await f.service.scan({...roots,questionRoots:['题库/专题几何','题库']});
  const byId=new Map(index.items.map(item=>[item.id,[item.chapter,item.section]]));
  assert.deepEqual(byId.get('A'),['第一章函数','']);
  assert.deepEqual(byId.get('B'),['C03函数','C03-S07奇偶性']);
  assert.deepEqual(byId.get('C'),['C03','S07']);
  assert.deepEqual(byId.get('D'),['专题几何','基本性质']);
  assert.deepEqual(byId.get('F'),['旧章','旧节']);
  assert.deepEqual(byId.get('G'),['','']);
  const filters={kind:'question',chapter:'专题几何',section:'基本性质',knowledge:'集合'};
  assert.deepEqual(core.filterItems(index,filters).map(item=>item.id),['D']);
  assert.deepEqual(core.selectQuestions(index,filters,core.createPlan(),1).items.map(item=>item.id),['D']);
  assert.equal(core.filterItems(index,{...filters,chapter:'第一章函数'}).length,0);
  assert.equal(core.filterItems(index,{kind:'question'}).length,7);
  const nested=await f.service.scan({...roots,questionRoots:['题库/同步题库/C03函数/C03-S07奇偶性/题卡']});
  assert.deepEqual(nested.items.map(item=>[item.chapter,item.section]),[byId.get('B')]);
  assert.equal(f.writes.length,0);
});

test('empty Obsidian properties preserve the whole knowledge note through scan and compilation',async()=>{
  const body='第一段正文\n\n---\n\n第二段正文';
  const files={'知识/直接闭合.md':'---\n---\n完整正文',
    '知识/带分隔线.md':'\uFEFF---\r\n---\r\n'+body.replace(/\n/g,'\r\n'),
    '知识/另一闭合符.md':'---\n...\n'+body};
  const f=fixture(files),config={questionRoots:[],knowledgeRoots:['知识'],recursive:true};
  const index=await f.service.scan(config);
  assert.deepEqual(index.items.map(item=>item.path).sort(),Object.keys(files).sort());
  for(const item of index.items) {
    const plan=core.addItem(core.createPlan(),item);
    const result=await f.service.compile(plan,index,{config});
    assert(result.markdown.includes(item.path==='知识/直接闭合.md'?'完整正文':body));
  }
  assert.equal(f.writes.length,0);
});

test('settings reject traversal and non-folders, preserving unrelated plugin data',async()=>{
  const f=fixture({'题库/题.md':q(),'知识/集合.md':k()},{unrelated:{keep:true}});
  for(const path of ['', '/绝对路径','../题库','题库/../知识','题库//子目录','题库/题.md','不存在']){
    // Empty lists are valid disabled scopes; an explicit empty root is filtered.
    if(!path)continue;
    await assert.rejects(f.service.saveSettings({...roots,questionRoots:[path]}));
  }
  await f.service.saveSettings(roots);
  assert.deepEqual(f.getStored().unrelated,{keep:true});
  assert.deepEqual(await f.service.loadSettings(),unboundSettings);
  assert.equal(f.writes.length,0);
});

test('concurrent numbering, embedded-card and assembly preferences preserve each other and other settings',async()=>{
  const f=fixture({'题库/题.md':q(),'知识/集合.md':k()},{unrelated:{keep:true}});
  const prefs={showTitle:false,metaSelections:{reading:['source'],student:[],teacher:['difficulty']}};
  await Promise.all([f.service.saveSettings(roots),f.service.saveShowQuestionNumbers(false),f.service.saveEmbeddedCardDisplay(prefs)]);
  assert.deepEqual(f.getStored(),{unrelated:{keep:true},assemblySettings:unboundSettings,showQuestionNumbers:false,embeddedCardDisplay:prefs});
  const changed={...prefs,showFilename:false};
  await Promise.all([f.service.saveEmbeddedCardDisplay(changed),f.service.saveSettings({...roots,recursive:false}),f.service.saveShowQuestionNumbers(true)]);
  assert.throws(()=>f.service.saveShowQuestionNumbers('false'),/布尔值/);
  assert.deepEqual(f.getStored(),{unrelated:{keep:true},assemblySettings:{...unboundSettings,recursive:false},showQuestionNumbers:true,embeddedCardDisplay:changed});
  assert.deepEqual(f.writes,[]);
});

test('subject directories discover existing teaching folders and migrate only recognizable legacy roots',async()=>{
  const junior={questionRoots:['数学教学/初中题库'],knowledgeRoots:['数学教学/初中知识'],methodRoots:[]};
  const senior={questionRoots:['数学教学/高中题库'],knowledgeRoots:['数学教学/高中知识'],methodRoots:[]};
  const f=fixture();
  for(const group of [junior,senior])for(const root of [...group.questionRoots,...group.knowledgeRoots])f.folder(root);
  assert.deepEqual((await f.service.loadSettings()).subjectRoots,{'初中数学':junior,'高中数学':senior});
  const old={questionRoots:['自选/高中数学/晚练','数学教学/初中题库/章节题','讲座高中题库'],knowledgeRoots:['未分类'],recursive:false};
  const saved=fixture({}, {assemblySettings:old});
  const config=await saved.service.loadSettings();
  assert.deepEqual(config,{...old,methodRoots:[],subjectRoots:{
    '初中数学':{...emptyGroup,questionRoots:['数学教学/初中题库/章节题']},
    '高中数学':{...emptyGroup,questionRoots:['自选/高中数学/晚练']}}});
  assert.deepEqual(saved.getStored().assemblySettings,old);
});

test('editing one subject keeps other bindings and legacy folders, including concurrent preference writes',async()=>{
  const f=fixture({}, {keep:42,assemblySettings:roots});
  for(const root of ['题库','知识','七年级/周测','高一/题卡','高一/知识','混合题'])f.folder(root);
  assert.equal(await f.service.loadLastSubject(),null);
  const junior={questionRoots:['七年级/周测','题库'],knowledgeRoots:[],methodRoots:[]};
  const senior={questionRoots:['高一/题卡'],knowledgeRoots:['高一/知识'],methodRoots:[]};
  await Promise.all([f.service.saveSubjectRoots('高中数学',senior),f.service.saveSubjectRoots('初中数学',junior),
    f.service.saveLastSubject('高中数学')]);
  const config=await f.service.loadSettings();
  assert.deepEqual(config.subjectRoots,{'初中数学':junior,'高中数学':senior});
  assert.deepEqual(config.questionRoots,['题库','高一/题卡','七年级/周测']);
  assert.deepEqual(config.knowledgeRoots,['知识','高一/知识']);
  assert.equal(await f.service.loadLastSubject(),'高中数学');
  await assert.rejects(f.service.saveSubjectRoots('初中数学',{...junior,questionRoots:['高一']}),/重叠/);
  await assert.rejects(f.service.saveSubjectRoots('初中数学',{...junior,knowledgeRoots:['不存在']}),/不存在/);
  await assert.rejects(f.service.saveSubjectRoots('',{...emptyGroup,questionRoots:['题库']}),/已绑定/);
  assert.deepEqual((await f.service.loadSettings()),config);
  const edited=await f.service.saveSubjectRoots('',{questionRoots:['混合题'],knowledgeRoots:[],recursive:false});
  assert.deepEqual(edited.subjectRoots,config.subjectRoots);
  assert.deepEqual(edited.knowledgeRoots,['高一/知识']);
  assert.equal(edited.recursive,false);
  const cleared=await f.service.saveSubjectRoots('初中数学',emptyGroup);
  assert.deepEqual(cleared.questionRoots,['高一/题卡','混合题']);
  assert.deepEqual(cleared.subjectRoots['高中数学'],senior);
  await f.service.saveLastSubject('');
  assert.equal(await f.service.loadLastSubject(),'');
  await assert.rejects(f.service.saveLastSubject('未知'));
  assert.equal(f.getStored().keep,42);
  assert.deepEqual(await createService(f.plugin,f.deps).loadSettings(),cleared);
});

test('existing libraries discover or migrate method mounts while remembering explicitly cleared folders',async()=>{
  const legacy={...roots,knowledgeRoots:['知识','数学教学/初中方法/通用']};
  const f=fixture({}, {assemblySettings:legacy});
  for(const root of ['知识','题库','数学教学/初中方法/通用','数学教学/高中方法','我的方法'])f.folder(root);
  const before=await f.service.loadSettings();
  assert.deepEqual(before.knowledgeRoots,['知识']);
  assert.deepEqual(before.methodRoots,['数学教学/初中方法/通用','数学教学/高中方法']);
  assert.deepEqual(before.subjectRoots['初中数学'].methodRoots,['数学教学/初中方法/通用']);
  assert.deepEqual(f.getStored().assemblySettings,legacy);
  await Promise.all([f.service.saveCategoryRoots('初中数学','method',[]),
    f.service.saveCategoryRoots('高中数学','method',['我的方法']),
    f.service.saveCategoryRoots('高中数学','knowledge',['知识'])]);
  const reopened=createService(f.plugin,f.deps),updated=await reopened.loadSettings();
  assert.deepEqual(updated.methodRoots,['我的方法']);
  assert.deepEqual(updated.subjectRoots['初中数学'].methodRoots,[]);
  assert.deepEqual(updated.subjectRoots['高中数学'].knowledgeRoots,['知识']);
  await reopened.saveSubjectRoots('高中数学',{questionRoots:['题库'],knowledgeRoots:['知识']});
  assert.deepEqual((await reopened.loadSettings()).subjectRoots['高中数学'].methodRoots,['我的方法']);
});

test('the closest nested category mount wins and an identical method mount leaves previous settings intact',async()=>{
  const f=fixture({'材料/A.md':k('K0'),'材料/策略/B.md':k('M'),'材料/策略/题卡/C.md':q('Q'),
    '材料/策略/知识/D.md':k('K')});
  const save=(category,roots)=>f.service.saveCategoryRoots('高中数学',category,roots);
  await save('knowledge',['材料','材料/策略/知识']);
  await save('method',['材料/策略']);
  const before=await save('question',['材料/策略/题卡']);
  await assert.rejects(save('method',['材料/策略/题卡']),/同一目录/);
  await assert.rejects(save('knowledge',['材料/策略']),/同一目录/);
  assert.deepEqual(await f.service.loadSettings(),before);
  const items=(await f.service.scan()).items;
  assert.deepEqual(Object.fromEntries(items.map(item=>[item.id,item.contentCategory])),{K0:'knowledge',M:'method',Q:'question',K:'knowledge'});
});

test('methods are independently browsable and compilable without becoming knowledge nodes, including after a cached restart',async t=>{
  const folder='数学教学/高中方法',path=folder+'/数学归纳法.md';
  const f=fixture({[path]:source({id:'M',type:'讲义',subject:'初中数学',title:'集合',知识点:['[[集合]]'],方法:['[[分类讨论法]]']},'完整方法步骤'),
    [folder+'/README.md']:'---\ninvalid\n---',[folder+'/维护记录/旧稿.md']:'旧稿',
    [folder+'/规范/甲.md']:'规范',[folder+'/其他索引.md']:source({type:'索引'},'导航'),
    '知识/集合.md':k(),'题库/A.md':q('A')},{assemblySettings:roots});
  let snapshot;
  const open=()=>{
    const service=createService(f.plugin,{...f.deps,browseStore:{load:async()=>snapshot,save:async value=>{snapshot=structuredClone(value);}}});
    t.after(()=>service.disposeBrowseIndex());return service;
  };
  const service=open(),index=await service.browseIndex();
  const methods=core.filterItems(index,{subject:'高中数学',kind:'knowledge',contentCategory:'method'});
  assert.deepEqual(methods.map(item=>[item.id,item.kind,item.contentCategory,item.subject]),[['M','knowledge','method','高中数学']]);
  assert.equal(methods[0].knowledgeRefs[0].nodeKey,'id:K1');
  assert.deepEqual(methods[0].methods,['[[分类讨论法]]']);
  assert.deepEqual(core.filterItems(index,{kind:'knowledge'}).map(item=>item.id),['K1']);
  assert.deepEqual(core.filterItems(index,{kind:'question',subject:'高中数学'}).map(item=>item.id),['A']);
  assert.equal(index.items.find(item=>item.id==='A').knowledgeRefs[0].nodeKey,'id:K1');
  assert.deepEqual(index.issues,[]);
  assert.equal(f.reads.some(path=>path.includes('维护记录') || path.includes('规范') || path.endsWith('README.md')),false);
  const plan=core.addItem(core.createPlan('方法选材'),methods[0]);
  assert.match((await service.compile(plan,index)).markdown,/完整方法步骤/);
  await service.flushBrowseStore();f.reads.length=0;
  const restored=await open().browseIndex();
  assert.deepEqual(core.filterItems(restored,{contentCategory:'method'}).map(item=>item.path),[path]);
  assert.deepEqual(f.reads,[]);
});

test('a directory binding overrides missing or conflicting metadata for browse and full scan, including restored source rows',async t=>{
  const a='自选/周测/A.md',b='自选/周测补充/B.md',c='资料/C.md';
  const f=fixture({[a]:q('A'),[b]:q('B'),[c]:k('C')},{assemblySettings:{
    questionRoots:['自选/周测','自选/周测补充'],knowledgeRoots:['资料']}});
  let snapshot;
  const store={load:async()=>structuredClone(snapshot),save:async data=>{snapshot=structuredClone(data);}};
  const start=()=>{
    const service=createService(f.plugin,{...f.deps,browseStore:store});
    t.after(()=>service.disposeBrowseIndex());return service;
  };
  const first=start();
  await first.browseIndex();await first.flushBrowseStore();f.reads.length=0;
  await first.saveSubjectRoots('初中数学',{questionRoots:['自选/周测'],knowledgeRoots:['资料']});
  const subjects=index=>Object.fromEntries(index.items.map(item=>[item.id,item.subject]));
  const expected={A:'初中数学',B:'高中数学',C:'初中数学'};
  assert.deepEqual(subjects(await first.browseIndex()),expected);
  assert.deepEqual(f.reads,[]);
  await first.flushBrowseStore();
  const restarted=start(),index=await restarted.browseIndex();
  assert.deepEqual(subjects(index),expected);assert.deepEqual(f.reads,[]);
  assert.equal(index.items.find(item=>item.id==='A').metadata.subject,'高中数学');
  assert(!Object.hasOwn(index.items.find(item=>item.id==='C').metadata,'subject'));
  assert.deepEqual(subjects(await restarted.scan()),expected);
  assert.equal(f.writes.length,0);
});

test('plans save and reload under their dedicated folder with no source writes',async()=>{
  const f=await prepared(); const path=await f.service.savePlan(f.plan);
  assert.match(path,/^Mathsemble\/组题方案\/集合复习_.*\.json$/);
  assert.deepEqual(await f.service.loadPlan(path),f.plan);
  assert.equal((await f.service.listPlans())[0].path,path);
  assert(f.writes.every(([,p])=>p.startsWith('Mathsemble')));
  const changed={...f.plan,title:'新标题'};
  assert.equal(await f.service.savePlan(changed,path),path);
  assert.equal((await f.service.loadPlan(path)).title,'新标题');
  await assert.rejects(f.service.savePlan(f.plan,'题库/题.md'),/方案只能/);
  await assert.rejects(f.service.loadPlan('知识/集合.md'),/方案只能/);
  assert.equal(f.nodes.get('题库/题.md').content,q());
});

test('v4 requires Save As from every old plan version, leaving original bytes unchanged',async()=>{
  for(const version of [1,2,3]) {
    const f=await prepared(),raw={...f.plan,schemaVersion:version};
    if(version===1){delete raw.course;delete raw.output;}
    const path='Mathsemble/组题方案/旧'+version+'.json',original=JSON.stringify(raw)+'\n';f.file(path,original);
    const session=f.service.createPlanSession(),loaded=await session.loadPlan(path),id=loaded.entries.find(e=>e.kind==='question').entryId;
    const scored=core.updateEntry(loaded,id,{score:12.5});
    await assert.rejects(session.savePlan(scored,path),error=>error.code==='PLAN_V4_SAVE_AS_REQUIRED');
    assert.equal(f.nodes.get(path).content,original);
    const nextPath=await session.savePlan(scored);assert.notEqual(nextPath,path);assert.equal(JSON.parse(f.nodes.get(nextPath).content).schemaVersion,4);
    assert.deepEqual(await session.loadPlan(nextPath),scored);
    const revised=core.updateEntry(scored,id,{score:13});await session.savePlan(revised,nextPath);
    assert.equal(JSON.parse(f.nodes.get(nextPath).content).entries.find(e=>e.entryId===id).score,13);
    assert.equal(f.nodes.get(path).content,original);
  }
});
test('feature-free legacy plans continue normal v3 save without source mutations',async()=>{
  const f=await prepared(),raw={schemaVersion:1,title:f.plan.title,entries:f.plan.entries};
  const path='Mathsemble/组题方案/旧.json';f.file(path,JSON.stringify(raw));const loaded=await f.service.loadPlan(path);
  await f.service.savePlan({...loaded,title:'改名'},path);assert.equal(JSON.parse(f.nodes.get(path).content).schemaVersion,3);
  assert.equal(f.nodes.get('题库/题.md').content,q());
});
test('v1-v4 stored plans keep private card and occurrence metadata while all materialized questions omit it',async()=>{
  const originalCard=source({id:'Q1',subject:'高中数学',question_type:'fill_blank',role:'训练',
    title:'原卡标题',source:'私人题目来源'},'# 首行原题名\n\n##### 首行题标\n\n函数题干 ?{1}。');
  for(const version of [1,2,3,4]){
    const f=await prepared({'题库/题.md':originalCard});
    const plan={...f.plan,schemaVersion:version};if(version===1){delete plan.course;delete plan.output;}
    const question=plan.entries.find(e=>e.kind==='question');
    question.title='方案内标题';question.role='变式';if(version===4)question.score=6.5;
    const path='Mathsemble/组题方案/原方案.json',json=JSON.stringify(plan);f.file(path,json);
    const loaded=await f.service.loadPlan(path),before=JSON.stringify(loaded);
    const preview=await f.service.compile(loaded,f.index);
    const reference=await f.service.exportMarkdown(loaded,f.index),expanded=await f.service.exportMarkdown(loaded,f.index,{questionFormat:'expanded'});
    for(const output of [preview.markdown,f.nodes.get(reference).content,f.nodes.get(expanded).content]){
      for(const privateText of ['原卡标题','私人题目来源','首行原题名','首行题标','方案内标题','变式','6.5 分'])assert(!output.includes(privateText));
      assert(output.includes('完整知识正文'));
    }
    assert(f.nodes.get(reference).content.includes('!![[题库/题.md]]'));
    assert(preview.markdown.includes('>1.</span>\n\n函数题干 ?{1}。'));
    if(version===4)assert.equal(preview.sourceMap.find(row=>row.kind==='question').score,6.5);
    assert.equal(before,JSON.stringify(loaded));assert.equal(f.nodes.get(path).content,json);assert.equal(f.nodes.get('题库/题.md').content,originalCard);
  }
});
test('entry content edits recheck live sources and publish score/fragment changes atomically with no writes',async()=>{
  const body='<!-- mathsemble:stem -->\n\n共同题干\n\n<!-- mathsemble:end -->\n\n<!-- mathsemble:part p1 -->\n\n小问 ?{1}\n\n> [!answer]- 答案\n> 完整步骤\n\n<!-- mathsemble:end -->';
  const f=await prepared({'题库/题.md':q('Q1',body)}),id=f.plan.entries.find(e=>e.kind==='question').entryId,before=JSON.stringify(f.plan),writes=f.writes.length;
  const updated=await f.service.updateEntryContent(f.plan,id,{fragmentRef:{kind:'question-part',ids:['p1'],scores:{p1:2.5}}});
  assert.equal(updated.plan.schemaVersion,4);assert.equal(updated.plan.entries.find(e=>e.entryId===id).score,2.5);
  assert.equal(JSON.stringify(f.plan),before);assert.equal(f.writes.length,writes);assert.equal(f.listenerCount(),0);
  await f.vault.modify(f.nodes.get('题库/题.md'),q('Q1',body+'\n来源发生变化'));
  await assert.rejects(f.service.updateEntryContent(updated.plan,id,{score:2.5}),/变化|片段契约/);
  assert.equal(updated.plan.entries.find(e=>e.entryId===id).score,2.5);assert.equal(f.listenerCount(),0);
});
test('fragment deletion blocks preview, even after accepting whole source fingerprint',async()=>{
  const body='<!-- mathsemble:stem -->\n\n题干\n\n<!-- mathsemble:end -->\n\n<!-- mathsemble:part p1 -->\n\n小问 ?{1}\n\n<!-- mathsemble:end -->';
  const f=await prepared({'题库/题.md':q('Q1',body)}),id=f.plan.entries.find(e=>e.kind==='question').entryId;
  let plan=core.updateEntry(f.plan,id,{fragmentRef:{kind:'question-part',ids:['p1']}});
  await f.vault.modify(f.nodes.get('题库/题.md'),q('Q1',body.replace('part p1','part p2')));
  const fresh=await f.service.scan();plan=core.updateEntry(plan,id,{sourceFingerprint:fresh.items.find(i=>i.id==='Q1').fingerprint});
  await assert.rejects(f.service.compile(plan,fresh),/稳定片段已缺失/);
  const whole=await f.service.updateEntryContent(plan,id,{fragmentRef:null});assert.equal(whole.plan.schemaVersion,3);
  assert.match((await f.service.compile(whole.plan,whole.index)).markdown,/小问/);
});
test('source edits during content-update final read reject the entire UI patch',async()=>{
  const f=await prepared(),id=f.plan.entries.find(e=>e.kind==='question').entryId,original=JSON.stringify(f.plan),read=f.vault.read;
  let n=0;f.vault.read=async file=>{const value=await read(file);if(file.path==='题库/题.md'&&++n===2){file.content=q('Q1','并发编辑');return file.content;}return value;};
  await assert.rejects(f.service.updateEntryContent(f.plan,id,{score:5}),/源文发生变化/);
  assert.equal(JSON.stringify(f.plan),original);assert.equal(f.listenerCount(),0);
});

test('saving a plan refuses to overwrite edits made outside the current service',async()=>{
  const f=await prepared(),path=await f.service.savePlan(f.plan);
  const external={...f.plan,title:'另一窗口修改'};
  await f.vault.modify(f.nodes.get(path),JSON.stringify(external,null,2)+'\n');
  const externalBytes=f.nodes.get(path).content,before=f.writes.length;
  await assert.rejects(f.service.savePlan({...f.plan,title:'本窗口修改'},path));
  assert.equal(f.nodes.get(path).content,externalBytes);assert.equal(f.writes.length,before);
  const loaded=await f.service.loadPlan(path);
  assert.equal(loaded.title,'另一窗口修改');
  await f.service.savePlan({...loaded,title:'重新读取后的修改'},path);
  assert.equal((await f.service.loadPlan(path)).title,'重新读取后的修改');
});

test('a service must load an existing plan before saving over its path',async()=>{
  const f=await prepared(),path=await f.service.savePlan(f.plan);
  const restarted=createService(f.plugin,f.deps),before=f.nodes.get(path).content;
  await assert.rejects(restarted.savePlan({...f.plan,title:'未读取的修改'},path));
  assert.equal(f.nodes.get(path).content,before);
  const loaded=await restarted.loadPlan(path);
  await restarted.savePlan({...loaded,title:'已读取的修改'},path);
  assert.equal((await restarted.loadPlan(path)).title,'已读取的修改');
});

test('legacy plan loading does not write and explicit saving persists course and output across sessions',async()=>{
  const f=await prepared(),path='Mathsemble/组题方案/旧方案.json';
  const legacy={schemaVersion:1,title:f.plan.title,entries:f.plan.entries};
  const original=JSON.stringify(legacy,null,2)+'\n';f.file(path,original);
  const loaded=await f.service.loadPlan(path);
  assert.equal(loaded.schemaVersion,3);assert.equal(f.nodes.get(path).content,original);assert.equal(f.writes.length,0);
  loaded.course={teacher:'李老师',student:'小甲',time:'周六',subject:'数学',grade:'高一',title:null,objectives:'目标一\n目标二'};
  loaded.output={layout:'two-column',mode:'student',spaceSettings:{ratio:125,minimumCm:2},solutionOptions:{studentBlankCallouts:['solution'],teacherVisibleCallouts:[]}};
  await f.service.savePlan(loaded,path);
  const restarted=createService(f.plugin,f.deps),reloaded=await restarted.loadPlan(path);
  assert.deepEqual(reloaded,loaded);
  assert.equal(reloaded.entries[0].entryId,legacy.entries[0].entryId);
  assert.equal(JSON.parse(f.nodes.get(path).content).schemaVersion,3);
  assert(f.writes.every(([,target])=>target.startsWith('Mathsemble/组题方案')));
  assert.equal(f.nodes.get('题库/题.md').content,q());
});

test('one view cannot overwrite another view using its stale loaded plan',async()=>{
  const f=await prepared(),path=await f.service.savePlan(f.plan);
  const viewA=f.service.createPlanSession(),viewB=f.service.createPlanSession();
  const planA=await viewA.loadPlan(path),planB=await viewB.loadPlan(path);
  await viewA.savePlan({...planA,title:'窗口 A 已保存'},path);
  const before=f.nodes.get(path).content,writes=f.writes.length;
  await assert.rejects(viewB.savePlan({...planB,title:'窗口 B 旧编排'},path),/已被外部修改/);
  assert.equal(f.nodes.get(path).content,before);
  assert.equal(f.writes.length,writes);
  assert.equal(JSON.parse(before).title,'窗口 A 已保存');
});

test('concurrent view saves have one winner, and reloading permits a later save',async()=>{
  const f=await prepared(),path=await f.service.savePlan(f.plan);
  const viewA=f.service.createPlanSession(),viewB=f.service.createPlanSession();
  const [planA,planB]=await Promise.all([viewA.loadPlan(path),viewB.loadPlan(path)]);
  const before=f.writes.length;
  const outcomes=await Promise.allSettled([
    viewA.savePlan({...planA,title:'并发 A'},path),
    viewB.savePlan({...planB,title:'并发 B'},path)
  ]);
  assert.deepEqual(outcomes.map(result=>result.status),['fulfilled','rejected']);
  assert.match(outcomes[1].reason.message,/已被外部修改/);
  assert.equal(f.writes.length,before+1,'Only the winning save writes the plan');
  assert.equal(JSON.parse(f.nodes.get(path).content).title,'并发 A');
  const refreshed=await viewB.loadPlan(path);
  assert.equal(refreshed.title,'并发 A');
  await viewB.savePlan({...refreshed,title:'重开后的 B'},path);
  assert.equal(JSON.parse(f.nodes.get(path).content).title,'重开后的 B');
});

test('compile follows renamed IDs, keeps whole knowledge notes and does not create output until requested',async()=>{
  const f=await prepared();f.rename('题库/题.md','题库/改名.md');
  const result=await f.service.compile(f.plan,f.index);
  assert.match(result.markdown,/完整知识正文/);assert.match(result.markdown,/每个小节保留/);
  assert.match(result.markdown,/函数最小值为 \?\{1\}/);
  assert(result.markdown.indexOf('完整知识正文')<result.markdown.indexOf('函数最小值'));
  assert.equal(f.writes.length,0);
});

test('compile re-reads sources and blocks stale, removed or conflicted entries',async()=>{
  const f=await prepared();const original=f.nodes.get('题库/题.md').content;
  f.nodes.get('题库/题.md').content=q('Q1','内容变化');
  await assert.rejects(f.service.compile(f.plan,f.index),/来源已变化/);
  f.nodes.get('题库/题.md').content=original;
  f.file('题库/重复.md',q('Q1'));
  await assert.rejects(f.service.exportMarkdown(f.plan,f.index),/身份冲突/);
  f.nodes.delete('题库/重复.md');f.nodes.delete('题库/题.md');
  await assert.rejects(f.service.compile(f.plan,f.index),/缺失/);
  assert.equal(f.writes.length,0);
});

test('source edits during asynchronous compilation prevent output writes',async()=>{
  const f=await prepared();
  const service=createService(f.plugin,{...f.deps,compileMarkdown:async(...args)=>{
    const result=await compileMarkdown(...args);f.nodes.get('题库/题.md').content=q('Q1','异步期间变化');return result;
  }});
  await assert.rejects(service.exportMarkdown(f.plan,f.index),/生成期间源文发生变化/);
  assert.equal(f.writes.length,0);
});

test('default Markdown export links whole questions, while the expanded copy and preview freeze their content',async()=>{
  const f=await prepared();const before=new Map([...f.nodes].filter(([,n])=>n.extension==='md').map(([p,n])=>[p,n.content]));
  const first=await f.service.exportMarkdown(f.plan,f.index),second=await f.service.exportMarkdown(f.plan,f.index);
  assert.notEqual(first,second);assert.match(first,/^Mathsemble\/讲义\/.*\.md$/);
  assert.match(f.nodes.get(first).content,/完整知识正文/);
  assert.match(f.nodes.get(first).content,/^!!\[\[题库\/题\.md\]\]$/m);
  assert.doesNotMatch(f.nodes.get(first).content,/<!-- 题目 -->|^!!\[\]$|mwb-auto-question-number/m);
  assert(!f.nodes.get(first).content.includes('最小值'));
  const expanded=await f.service.exportMarkdown(f.plan,f.index,{questionFormat:'expanded'});
  assert.match(f.nodes.get(expanded).content,/函数最小值为 \?\{1\}/);
  assert.match(f.nodes.get(expanded).content,/^!!\[\]$/m);
  assert.doesNotMatch(f.nodes.get(expanded).content,/mwb-auto-question-number/);
  assert(!f.nodes.get(expanded).content.includes('!![[题库/题.md]]'));
  assert.match((await f.service.compile(f.plan,f.index)).markdown,/函数最小值为 \?\{1\}/);
  for(const [path,content]of before)assert.equal(f.nodes.get(path).content,content);
  assert(f.writes.every(([,path])=>path.startsWith('Mathsemble')));
  assert.equal((await f.service.scan()).items.length,2,'Generated files must not become source records');
});

test('saving a whole-card link does not resolve nested note embeds or copy broken images',async()=>{
  const f=await prepared({'题库/外层.md':q('Q2','嵌套整题\n\n![[题库/题]]\n\n![旧配图](未捕获.png)')});
  const plan=core.addItem(core.createPlan('嵌入示例'),f.index.items.find(item=>item.id==='Q2'));
  const path=await f.service.exportMarkdown(plan,f.index);
  assert.deepEqual(f.nodes.get(path).content.split('\n').filter(l=>l.startsWith('!')),['!![[题库/外层.md]]']);
  assert(!f.nodes.get(path).content.includes('嵌套整题'));
  await assert.rejects(f.service.exportMarkdown(plan,f.index,{questionFormat:'expanded'}),/暂不支持嵌入 Markdown/);
});

test('repeated previews stay in memory, and openSource uses the original file',async()=>{
  const f=await prepared();await f.service.preview(f.plan,f.index);await f.service.preview(f.plan,f.index);
  assert.deepEqual(f.previews,['Mathsemble/讲义/__preview__.md','Mathsemble/讲义/__preview__.md']);
  assert.equal(f.writes.length,0);assert(!f.nodes.has('Mathsemble'));
  assert.equal(f.listenerCount(),0,'an unopened preview must retain no source subscriptions');
  await f.service.openSource('知识/集合.md');assert.deepEqual(f.opened,['知识/集合.md']);
  await assert.rejects(f.service.openSource('不存在.md'),/不存在/);
});

test('preview passes a detached settings snapshot and explicit apply callback without altering plan or source',async()=>{
  const f=await prepared(),callback=()=>{};let received;
  f.plan.course.teacher='李老师';f.plan.output.layout='trial';f.plan.output.mode='teacher';
  const service=createService(f.plugin,{...f.deps,previewFile:async(file,options)=>{received={file,options};}});
  const promise=service.preview(f.plan,f.index,{onApplyPlanSettings:callback});
  f.plan.course.teacher='用户之后修改';f.plan.output.layout='two-column';
  await promise;
  assert.equal(received.options.onApplyPlanSettings,callback);
  assert.equal(received.options.planSettings.course.teacher,'李老师');
  assert.equal(received.options.planSettings.output.layout,'trial');
  assert.equal(received.options.planSettings.output.mode,'teacher');
  assert.match(received.options.assemblyPreview.markdown,/author: "李老师"/);
  assert.match(received.options.assemblyPreview.markdown,/titile: "集合复习"/);
  assert.equal(received.file.basename,'集合复习');assert.equal(received.file.content,undefined);
  received.options.planSettings.output.spaceSettings.ratio=150;
  assert.equal(f.plan.output.spaceSettings.ratio,100);
  assert.equal(f.nodes.get('题库/题.md').content,q());
  assert.equal(f.writes.length,0);
  assert(![...f.nodes.keys()].some(path=>path.endsWith('.json')),'Preview must not implicitly save a plan');
});

async function temporaryPreview(options = {},extra = {}) {
  const f=await prepared(extra);let received;
  const service=createService(f.plugin,{...f.deps,previewFile:async(file,settings)=>{received={file,...settings};}});
  await service.preview(f.plan,f.index,options);
  return {...f,service,received,preview:received.assemblyPreview};
}

test('virtual preview path never reads or overwrites an existing note and preserves frozen source evidence',async()=>{
  const path='Mathsemble/讲义/__preview__.md';
  const f=await temporaryPreview({}, {[path]:'用户自己的文件'});
  assert.equal(f.nodes.get(path).content,'用户自己的文件');
  assert(!f.reads.includes(path));assert.equal(f.writes.length,0);
  assert(Object.isFrozen(f.preview)&&Object.isFrozen(f.preview.sources)&&Object.isFrozen(f.preview.sourceMap));
  assert(f.preview.sources.every(source=>Object.isFrozen(source)&&!Object.isFrozen(source.live)));
  assert.deepEqual(f.preview.sources.map(source=>source.path),['知识/集合.md','题库/题.md']);
  assert.equal(f.preview.sourceMap.length,2);
  assert.deepEqual(f.preview.sourceMap.map(row=>row.path),f.preview.sources.map(row=>row.path));
  await f.preview.assertCurrent();assert.equal(f.listenerCount(),0);
  const saved=await f.service.exportMarkdown(f.plan,f.index);
  assert.notEqual(saved,path);assert.match(f.nodes.get(saved).content,/完整知识正文/);
  assert.equal(f.nodes.get(path).content,'用户自己的文件');
});

test('archive evidence clones captured sources and plan without re-reading or changing v3',async()=>{
  const f=await temporaryPreview({}, {'题库/题.md':q('Q1','![图](图.png)\n\n题干 ?{42}。'),'题库/图.png':'binary'});
  const reads=f.reads.length,writes=f.writes.length;
  const evidence=f.preview.getEvidence();
  assert.equal(f.reads.length,reads);assert.equal(f.writes.length,writes);
  assert.equal(evidence.planSnapshot.schemaVersion,3);
  assert.deepEqual(evidence.planSnapshot,f.plan);
  assert.equal(evidence.compiledMarkdown,f.preview.markdown);
  assert.equal(evidence.compiledPathContext,'Mathsemble/讲义/__preview__.md');
  assert.deepEqual(evidence.sourceMap,f.preview.sourceMap);
  assert.deepEqual(evidence.sources.map(Object.keys),[['path','markdown'],['path','markdown']]);
  assert.deepEqual(evidence.declaredDependencies,[{sourcePath:'题库/题.md',syntax:'markdown-image',
    rawTarget:'图.png',target:'图.png',status:'declared',reasonCode:''}]);
  f.nodes.get('题库/题.md').content=q('Q1','后来修改 ![新图](missing.png)');
  f.plan.title='后来修改方案';
  evidence.sources[1].markdown='调用方篡改';evidence.sourceMap[0].path='篡改.md';
  evidence.planSnapshot.entries.length=0;evidence.declaredDependencies[0].target='篡改.png';
  const again=f.preview.getEvidence();
  assert.equal(f.reads.length,reads,'getEvidence does not perform a freshness check');
  assert.equal(again.sources[1].markdown,q('Q1','![图](图.png)\n\n题干 ?{42}。'));
  assert.equal(again.planSnapshot.title,'集合复习');assert.equal(again.planSnapshot.entries.length,2);
  assert.equal(again.sourceMap[0].path,'知识/集合.md');assert.equal(again.declaredDependencies[0].target,'图.png');
  assert(!Object.hasOwn(again.planSnapshot,'declaredDependencies'));
  await assert.rejects(f.preview.assertCurrent(),/来源/);
});

test('archive evidence refuses to silently omit declarations when the collector was not injected',async()=>{
  const f=await prepared();let preview;
  const service=createService(f.plugin,{...f.deps,collectMediaDependencies:undefined,
    previewFile:async(_file,options)=>{preview=options.assemblyPreview;}});
  await service.preview(f.plan,f.index);
  assert.throws(()=>preview.getEvidence(),/收集器未配置/);
});

test('nested generated Markdown and archive source copies are excluded from scanning and invalidation',async()=>{
  const f=await prepared({'题库/Mathsemble/归档/run/sources/original.md':q('Q1'),
    '知识/Mathsemble/归档/run/compiled.md':k('K1'),'题库/ExamExports/run/source.md':q('Q1')});
  assert.deepEqual(f.index.items.map(row=>row.id).sort(),['K1','Q1']);
  assert(!f.reads.some(path=>path.includes('/Mathsemble/')||path.includes('/ExamExports/')));
  let changed=0;const guard=f.service.beginSourceCheck(roots,()=>changed++);
  f.trigger('modify',f.nodes.get('题库/Mathsemble/归档/run/sources/original.md'));
  f.trigger('create',f.nodes.get('知识/Mathsemble/归档/run/compiled.md'));
  assert.equal(changed,0);assert.equal(guard.isCurrent(),true);guard.dispose();
});

test('temporary source verification rejects changed, deleted, renamed, replaced and conflicted origins without writes',async t=>{
  for (const [name,mutate] of [
    ['changed',f=>{f.nodes.get('题库/题.md').content=q('Q1','后来修改');}],
    ['deleted',f=>f.remove('题库/题.md')],
    ['renamed',f=>f.rename('题库/题.md','题库/新名.md')],
    ['replaced',f=>{f.nodes.delete('题库/题.md');f.file('题库/题.md',q());}],
    ['duplicate identity',f=>f.file('题库/重复.md',q())],
  ]) await t.test(name,async()=>{
    const f=await temporaryPreview();await f.preview.assertCurrent();
    const snapshot=f.preview.sources.map(source=>({path:source.path,markdown:source.markdown}));
    mutate(f);await assert.rejects(f.preview.assertCurrent(),/来源|身份冲突/);
    assert.deepEqual(f.preview.sources.map(source=>({path:source.path,markdown:source.markdown})),snapshot);
    assert.equal(f.writes.length,0);assert.equal(f.listenerCount(),0);
  });
});

test('temporary preview watches its captured library scope and releases every listener',async()=>{
  const changes=[],f=await temporaryPreview(),stop=f.preview.watch((event,file,oldPath)=>changes.push([event,file.path,oldPath]));
  assert.equal(f.listenerCount(),4);
  f.trigger('modify',{path:'其他/笔记.md',extension:'md'});
  f.trigger('create',{path:'Mathsemble/讲义/输出.md',extension:'md'});
  assert.equal(changes.length,0);
  f.trigger('modify',f.nodes.get('题库/题.md'));
  f.trigger('create',f.file('题库/重复.md',q()));
  f.trigger('rename',{path:'另一个题库',children:[]},'题库');
  assert.equal(changes.length,3,'library changes may introduce duplicate identities or move the source root');
  stop();stop();assert.equal(f.listenerCount(),0);
  f.trigger('modify',f.nodes.get('知识/集合.md'));assert.equal(changes.length,3);
});

test('temporary verification retains its own plan and library settings after caller changes',async()=>{
  const f=await temporaryPreview({}, {'其他/题.md':q('Q2')});
  f.plan.entries.length=0;f.plan.course.teacher='后来编辑';
  f.received.planSettings.course.teacher='另一次编辑';
  await f.service.saveSettings({questionRoots:['其他'],knowledgeRoots:[],recursive:false});
  await f.preview.assertCurrent();
  const changes=[],stop=f.preview.watch((event,file)=>changes.push(file.path));
  f.trigger('modify',f.nodes.get('其他/题.md'));assert.equal(changes.length,0);
  f.trigger('modify',f.nodes.get('题库/题.md'));assert.deepEqual(changes,['题库/题.md']);
  stop();assert.equal(f.listenerCount(),0);assert.equal(f.writes.length,0);
  assert.equal(f.preview.sources.length,2);
});

test('a source change during the final verification pass prevents publication and releases subscriptions',async()=>{
  const f=await prepared(),read=f.vault.read;let questionReads=0;
  f.vault.read=async file=>{
    const result=await read(file);
    if(file.path==='题库/题.md'&&++questionReads===2){
      const knowledge=f.nodes.get('知识/集合.md');knowledge.content+='\n并发修改';f.trigger('modify',knowledge);
    }
    return result;
  };
  await assert.rejects(f.service.preview(f.plan,f.index),/生成期间源文发生变化/);
  assert.equal(f.previews.length,0);assert.equal(f.writes.length,0);assert.equal(f.listenerCount(),0);
});

test('a silent file replacement during the last read cannot pass source verification',async()=>{
  const f=await temporaryPreview(),read=f.vault.read;let questionReads=0;
  f.vault.read=async file=>{
    const markdown=await read(file);
    if(file.path==='题库/题.md'&&++questionReads===2){
      f.nodes.delete(file.path);f.file(file.path,markdown);
    }
    return markdown;
  };
  await assert.rejects(f.preview.assertCurrent(),/生成期间源文发生变化/);
  assert.equal(f.listenerCount(),0);assert.equal(f.writes.length,0);
});

test('origin guards cancel stale preview publication and pass the explicit return action unchanged',async()=>{
  const f=await prepared();let current=true,started,release;
  const entered=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const service=createService(f.plugin,{...f.deps,compileMarkdown:async(...args)=>{started();await gate;return compileMarkdown(...args);}});
  await assert.rejects(service.preview(f.plan,f.index,{isCurrent:()=>false}),/旧预览已取消/);
  const task=service.preview(f.plan,f.index,{isCurrent:()=>current});await entered;current=false;release();
  await assert.rejects(task,/旧预览已取消/);
  assert.equal(f.previews.length,0);assert.equal(f.writes.length,0);assert.equal(f.listenerCount(),0);
  const onReturnToAssembly=()=>{};
  const live=await temporaryPreview({onReturnToAssembly});
  assert.equal(live.received.onReturnToAssembly,onReturnToAssembly);
});

test('aborted and timed-out source checks release listeners and cannot publish late results',async t=>{
  await t.test('abort a hanging verification read',async()=>{
    const f=await temporaryPreview(),read=f.vault.read;let started,release;
    const entered=new Promise(resolve=>{started=resolve;});
    f.vault.read=file=>file.path==='题库/题.md'?new Promise(resolve=>{release=()=>resolve(file.content);started();}):read(file);
    const controller=new AbortController(),task=f.preview.assertCurrent(controller.signal);
    await entered;assert.equal(f.listenerCount(),4);controller.abort();
    await assert.rejects(task,error=>error.name==='AbortError');assert.equal(f.listenerCount(),0);
    release();f.vault.read=read;await f.preview.assertCurrent();assert.equal(f.listenerCount(),0);
    assert.equal(f.writes.length,0);
  });
  await t.test('bound a hanging read and recover on a later check',async()=>{
    const f=await temporaryPreview({timeoutMs:1000,resourceTimeoutMs:100}),read=f.vault.read;
    f.vault.read=file=>file.path==='题库/题.md'?new Promise(()=>{}):read(file);
    await assert.rejects(f.preview.assertCurrent(),/超时/);assert.equal(f.listenerCount(),0);
    f.vault.read=read;await f.preview.assertCurrent();assert.equal(f.listenerCount(),0);
  });
  await t.test('abort preview creation before any modal is opened',async()=>{
    const f=await prepared(),read=f.vault.read;let started;
    const entered=new Promise(resolve=>{started=resolve;});
    f.vault.read=file=>file.path==='题库/题.md'?new Promise(()=>{started();}):read(file);
    const controller=new AbortController(),task=f.service.preview(f.plan,f.index,{signal:controller.signal});
    await entered;controller.abort();await assert.rejects(task,error=>error.name==='AbortError');
    assert.equal(f.listenerCount(),0);assert.equal(f.previews.length,0);assert.equal(f.writes.length,0);
  });
});

test('read errors remain visible and block output when a selected source cannot be read',async()=>{
  const f=await prepared();f.nodes.get('题库/题.md').content='---\ninvalid json metadata\n---\n正文';
  const index=await f.service.scan();
  assert.equal(index.items.length,1);assert.equal(index.issues[0].code,'read-error');
  assert.equal(index.issues[0].path,'题库/题.md');
  await assert.rejects(f.service.compile(f.plan,index),/来源已变化、缺失/);
});

test('source-relative links are resolved against the original source context',async()=>{
  const f=await prepared({'题库/图片.svg':'<svg/>'});
  f.nodes.get('题库/题.md').content=q('Q1','![题图](图片.svg)');
  const index=await f.service.scan();
  const plan=core.addItem(core.createPlan('题图讲义'),index.items.find(i=>i.id==='Q1'));
  const {markdown}=await f.service.compile(plan,index);
  assert.match(decodeURIComponent(markdown),/题库\/图片\.svg/);
  assert.equal(f.writes.length,0);
});

test('host compilation decodes Markdown URI paths once and keeps Wiki paths literal',async()=>{
  const f=await prepared({'题库/题.md':q('Q1','![literal](a%2520b.png)\n![space](a%20b.png)\n![[a%20b.png|120]]\n![percent](rate%25.png)\n![Chinese](%E5%9B%BE.png)\n[note](n%2520x.md)\n[[n%20x]]'),
    '题库/a%20b.png':'literal percent image','题库/a b.png':'space image','题库/rate%.png':'percent image','题库/图.png':'Chinese image',
    '题库/n%20x.md':'literal percent note','题库/n x.md':'space note'});
  const lookups=[],lookup=f.plugin.app.metadataCache.getFirstLinkpathDest;
  f.plugin.app.metadataCache.getFirstLinkpathDest=(target,from)=>{lookups.push(target);return lookup(target,from);};
  const {markdown}=await f.service.compile(f.plan,f.index);
  assert.deepEqual(lookups.toSorted(),['a%20b.png','a b.png','a%20b.png','rate%.png','图.png','n%20x.md','n%20x'].toSorted());
  assert(markdown.includes('![literal](../../%E9%A2%98%E5%BA%93/a%2520b.png)'));
  assert(markdown.includes('![space](../../%E9%A2%98%E5%BA%93/a%20b.png)'));
  assert(markdown.includes('![[题库/a%20b.png|120]]'));
  assert(markdown.includes('![percent](../../%E9%A2%98%E5%BA%93/rate%25.png)'));
  assert(markdown.includes('![Chinese](../../%E9%A2%98%E5%BA%93/%E5%9B%BE.png)'));
  assert(markdown.includes('[note](../../%E9%A2%98%E5%BA%93/n%2520x.md)'));
  assert(markdown.includes('[[题库/n%20x.md]]'));
  assert.equal(f.writes.length,0);
});

async function selectionFixture() {
  const initial=Object.fromEntries(Array.from({length:21},(_,i)=>[`题库/Q${String(i).padStart(2,'0')}.md`,q('Q'+i)]));
  const f=fixture(initial,{assemblySettings:roots});
  class ItemView {constructor(){this.app=f.plugin.app;this.contentEl={replaceChildren(){}};}}
  const View=createView({ItemView,Notice:class{},core,service:f.service});
  const view=new View({},f.plugin);view.closed=false;view.settings=roots;view.index=await f.service.scan(roots);
  for(const method of ['renderSelection','populateFilters','renderTree','renderOutline','renderResults','updateSummary'])view[method]=()=>{};
  view.setStatus=message=>{view.lastStatus=message;};
  view.plan=core.addSection(core.createPlan(),'保留已有编排');
  const result=core.selectQuestions(view.index,view.filters,view.plan,2,()=>0);
  view.selection={...result,index:view.index,context:view.selectionContext()};
  return {...f,view};
}

test('candidate application rejects source changes during later scan batches without publishing a stale index',async t=>{
  for(const [name,change] of [
    ['modify',async f=>{const node=f.nodes.get('题库/Q00.md');await f.vault.modify(node,node.content+'\n已修改');}],
    ['delete',f=>f.remove('题库/Q00.md')],
    ['rename',f=>f.rename('题库/Q00.md','题库/Q00-renamed.md')],
    ['create duplicate ID',f=>f.vault.create('题库/新增冲突.md',q('Q0'))],
    ['rename source root',f=>{const folder=f.nodes.get('题库');folder.path='其他';f.trigger('rename',folder,'题库');}],
  ]) await t.test(name,async()=>{
    const f=await selectionFixture(),{view}=f,planBefore=JSON.stringify(view.plan),indexBefore=view.index;
    const read=f.vault.read;let release,reached;
    const paused=new Promise(resolve=>{reached=resolve;});
    f.vault.read=async node=>{if(node.path==='题库/Q20.md'){reached();await new Promise(resolve=>{release=resolve;});}return read(node);};
    const applying=view.applySelection();await paused;
    const listenersDuringScan=f.listenerCount();
    try{await change(f);}finally{release();}
    await applying;
    assert.equal(JSON.stringify(view.plan),planBefore,'no selected candidate may be inserted');
    assert.equal(view.index,indexBefore,'the invalidated scan must not be published');
    assert.equal(view.selection,null);assert.match(view.lastStatus,/来源在核对期间发生变化/);
    assert.equal(listenersDuringScan,4);assert.equal(f.listenerCount(),0);assert.equal(view.actionBusy,false);
  });
});

test('candidate source watchers are released on success, scan error and close',async t=>{
  await t.test('successful application ignores unrelated files and releases listeners',async()=>{
    const f=await selectionFixture(),read=f.vault.read;
    f.vault.read=async node=>{if(node.path==='题库/Q20.md')f.trigger('modify',{path:'其他/笔记.md',extension:'md'});return read(node);};
    await f.view.applySelection();
    assert.equal(f.view.plan.entries.length,3);assert.equal(f.view.selection,null);
    assert.match(f.view.lastStatus,/已将 2 道题加入编排/);assert.equal(f.listenerCount(),0);
  });
  await t.test('scan error preserves plan and index and releases listeners',async()=>{
    const f=await selectionFixture(),planBefore=JSON.stringify(f.view.plan),indexBefore=f.view.index;
    f.vault.getMarkdownFiles=()=>{throw Error('模拟扫描异常');};
    await f.view.applySelection();
    assert.equal(JSON.stringify(f.view.plan),planBefore);assert.equal(f.view.index,indexBefore);
    assert.equal(f.view.selection,null);assert.equal(f.listenerCount(),0);assert.match(f.view.lastStatus,/模拟扫描异常/);
  });
  await t.test('close releases listeners before pending scan finishes',async()=>{
    const f=await selectionFixture(),planBefore=JSON.stringify(f.view.plan),indexBefore=f.view.index;
    const read=f.vault.read;let release,reached;
    const paused=new Promise(resolve=>{reached=resolve;});
    f.vault.read=async node=>{if(node.path==='题库/Q20.md'){reached();await new Promise(resolve=>{release=resolve;});}return read(node);};
    const applying=f.view.applySelection();await paused;
    assert.equal(f.listenerCount(),4);await f.view.onClose();assert.equal(f.listenerCount(),0);
    release();await applying;
    assert.equal(JSON.stringify(f.view.plan),planBefore);assert.equal(f.view.index,indexBefore);
    assert.equal(f.listenerCount(),0);assert.equal(f.view.actionBusy,false);
  });
});

test('v1 skips are reread for new teaching types, while recognized v1 rows remain reusable',async t=>{
  const values = ['choice','thought','concept_discrimination','condition_conversion'];
  const contents = Object.fromEntries(values.map(type=>['题库/'+type+'.md',source({id:type,question_type:type},'正文')]));
  const f=fixture(contents,{assemblySettings:roots});
  const entries=Object.entries(contents).map(([path,markdown])=>({
    path,...f.nodes.get(path).stat,
    record:path==='题库/choice.md'?{path,markdown,kind:'question',metadata:{id:'choice',question_type:'choice'}}:null
  }));
  let persisted = {version:1,config:roots,entries};
  const store = {load:async()=>persisted,save:async value=>{persisted=value;}};
  const read = async () => {
    const service=createService(f.plugin,{...f.deps,browseStore:store});
    try {
      const index=await service.browseIndex(roots);
      await service.flushBrowseStore();
      assert.deepEqual(index.items.map(item=>item.questionType).sort(),values.slice().sort());
    } finally {service.disposeBrowseIndex();}
  };
  await read();
  assert.deepEqual(f.reads.sort(),Object.keys(contents).filter(path=>path!=='题库/choice.md').sort());
  assert.equal(persisted.version,2);
  f.reads.length=0;
  await read();
  assert.deepEqual(f.reads,[]);
});

test('temporary A4 captures the real card title and immutable metadata at the compiled question line',async()=>{
  const metadata={id:'Q1',question_type:'fill_blank',source:{title:'单元卷'},methods:['配方']};
  const f=await temporaryPreview({}, {'题库/题.md':source(metadata,'# 文件\n\n##### 配方与最值\n求最小值。')});
  const cards=f.preview.embeddedCards;
  assert.equal(cards.length,1);
  const [card]=cards,line=f.preview.sourceMap.find(row=>row.kind==='question').startLine;
  assert.equal(card.line,line);assert.equal(card.path,'题库/题.md');assert.equal(card.title,'配方与最值');
  assert.deepEqual(card.metadata,metadata);
  assert.match(f.preview.markdown.split('\n')[line-1],/^##### .*1\./);
  assert(Object.isFrozen(cards)&&Object.isFrozen(card)&&Object.isFrozen(card.metadata.source)&&Object.isFrozen(card.metadata.methods));
  f.nodes.get(card.path).content=source({...metadata,source:'新卷'},'##### 新题名\n新题干。');
  assert.equal(card.metadata.source.title,'单元卷');assert.equal(card.title,'配方与最值');
  assert.equal(f.writes.length,0);
});
