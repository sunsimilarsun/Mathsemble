/** Runs in Chromium. The Obsidian adapter is simulated; all DOM, timers and IndexedDB are real. */
export async function runCases() {
  const code = await (await fetch('/main.js')).text();
  const results = [];
  function ok(value, message) { if (!value) throw Error(message); }
  function equal(actual,expected,label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw Error(label + ': ' + JSON.stringify(actual) + ' != ' + JSON.stringify(expected));
  }
  async function rejects(operation,pattern) {
    try { await operation(); } catch (error) {
      ok(pattern.test(error.message),'unexpected error: ' + error.message);
      return;
    }
    throw Error('expected rejection: ' + pattern);
  }
  async function until(predicate,label) {
    const end = performance.now() + 2000;
    while(!predicate() && performance.now() < end) await new Promise(resolve => setTimeout(resolve,5));
    ok(predicate(),label);
  }
  class Component {
    load() {}
    unload() { for(const cleanup of (this.cleanups ?? []).splice(0).reverse()) cleanup(); }
    register(fn) { (this.cleanups ??= []).push(fn); }
    addChild(c) { c.load(); }
    removeChild(c) { c.unload(); }
  }
  class Modal extends Component {
    constructor(app) {
      super(); this.app=app; this.modalEl=document.createElement('div'); this.contentEl=document.createElement('div');
      this.modalEl.append(this.contentEl);
    }
    open() { document.body.append(this.modalEl); this.onOpen(); }
    close() { this.onClose(); this.modalEl.remove(); }
  }
  class ItemView extends Component {
    constructor(leaf) { super(); this.app=leaf.app; this.contentEl=document.createElement('div'); document.body.append(this.contentEl); }
  }
  function createHost({android=true,path,reading=false}={}) {
    const nodes = new Map(), watchers = new Set(), commands=new Map(), views=new Map(), reads=[];
    let data={assemblySettings:{questionRoots:['题库'],knowledgeRoots:[],recursive:true}}, activeLeaf;
    const emit=(event,node) => { for(const ref of watchers) if(ref.event===event) ref.callback(node); };
    function folder(path) {
      if(nodes.has(path)) return nodes.get(path);
      const parent=path.includes('/') ? folder(path.slice(0,path.lastIndexOf('/'))) : null;
      const node={path,name:path.split('/').pop(),children:[],parent};
      nodes.set(path,node); parent?.children.push(node); return node;
    }
    function file(path,content) {
      if(nodes.has(path)) throw Error('File already exists');
      const parent=folder(path.slice(0,path.lastIndexOf('/'))),name=path.split('/').pop();
      const node={path,name,basename:name.replace(/\.[^.]+$/,''),extension:name.split('.').pop(),parent,
        content,stat:{mtime:123,ctime:120,size:content.length}};
      nodes.set(path,node); parent.children.push(node); emit('create',node); return node;
    }
    function remove(path) {
      const node=nodes.get(path);
      nodes.delete(path); node.parent.children=node.parent.children.filter(x=>x!==node); emit('delete',node);
    }
    const readerRoot=document.createElement('div');
    readerRoot.innerHTML='<div class="markdown-preview-view"><div class="markdown-preview-sizer"></div></div>';
    const reader={containerEl:readerRoot,file:{path:'题库/A.md'},getMode:()=>'preview',
      addAction(icon,label,callback) {const b=document.createElement('button');b.addEventListener('click',callback);readerRoot.append(b);return b;}};
    const app={vault:{adapter:path ? {getBasePath:()=>path} : {},getMarkdownFiles:()=>[...nodes.values()].filter(n=>n.extension==='md'),
      getAbstractFileByPath:path=>nodes.get(path),createFolder:async path=>folder(path),create:async(path,body)=>file(path,body),
      read:async node=>{reads.push(node.path);return node.content;},
      modify:async(node,body)=>{node.content=body;node.stat.mtime++;node.stat.size=body.length;emit('modify',node);},
      on:(event,callback)=>{const row={event,callback};watchers.add(row);return row;},offref:row=>watchers.delete(row)},
      metadataCache:{getCache:()=>({frontmatter:{type:'题卡',question_type:'fill_blank'}}),getFirstLinkpathDest:target=>nodes.get(target) || nodes.get(target+'.md') || null},
      workspace:{layoutReady:true,onLayoutReady:f=>f(),requestSaveLayout(){},on:()=>({}),
        getLeavesOfType:type=>type==='markdown' && reading ? [{view:reader}] : activeLeaf?.type===type ? [activeLeaf] : [],
        getLeaf:()=>({app, async setViewState({type}) {this.type=type; this.view=views.get(type)(this); activeLeaf=this; await this.view.onOpen();}}),
        revealLeaf:async()=>{}}};
    class Plugin extends Component {
      constructor() {super();this.app=app;}
      loadData() {return Promise.resolve(data);}
      async saveData(value) {data=structuredClone(value);}
      registerView(type,create) {views.set(type,create);}
      addCommand(command) {commands.set(command.id,command);}
      addRibbonIcon() {}
      registerEvent() {}
      registerMarkdownPostProcessor(fn) {this.readingProcessor=fn;}
      registerDomEvent(target,event,callback) {
        target.addEventListener(event,callback);this.register(()=>target.removeEventListener(event,callback));
      }
    }
    const required=[];
    const api={Plugin,Platform:{isAndroidApp:android},Component,ItemView,Modal,Notice:class {},parseYaml:JSON.parse,
      MarkdownRenderer:{async render(app,md,node){node.textContent=md;}}};
    const module={exports:{}};
    new Function('module','exports','require',code)(module,module.exports,name=>{
      required.push(name); if(name!=='obsidian') throw Error('Unavailable module: '+name); return api;
    });
    const instance=new module.exports();
    instance.onload();
    const addCard=(id,metadata={},body=id)=>file('题库/'+id+'.md','---\n'+JSON.stringify({id,question_type:'fill_blank',role:'训练',...metadata})+'\n---\n'+body);
    return {instance,commands,nodes,watchers,required,app,file,remove,addCard,reads,reader,
      async open() { await commands.get('open-knowledge-assembly').callback(); return activeLeaf.view; },
      async close() {if(activeLeaf) {await activeLeaf.view.onClose(); activeLeaf.view.contentEl.remove();} instance.unload();}};
  }
  async function run(name,options,operation) {
    let host;
    try {
      host=createHost(options);
      await operation(host); results.push({name});
    } catch(error) { results.push({name,error:String(error.stack||error)}); }
    finally { if(host) await host.close(); }
  }
  const button=(row,label)=>[...row.querySelectorAll('button')].find(x=>x.textContent===label);
  const ids=(view)=>[...view.results.querySelectorAll('[data-source-path]')].map(x=>x.dataset.sourcePath);
  await run('desktop registers no commands, service or reading styles',{android:false},async h=>{
    equal(h.required,['obsidian'],'required modules');equal(h.commands.size,0,'commands');
    ok(!h.instance.assemblyService&&!document.body.classList.contains('mathsemble-mobile-active'),'desktop startup');
  });
  await run('Android without a durable vault key starts offline and cleans up its listeners',{},async h=>{
    equal(h.required,['obsidian'],'required modules');
    ok(typeof process==='undefined' && typeof Buffer==='undefined','browser must lack Node');
    ok(h.commands.has('open-knowledge-assembly')&&!h.commands.has('clear-local-browse-index'),'available commands');
    ok(document.body.classList.contains('mathsemble-mobile-active'),'active class');
    h.addCard('A');
    const index=await h.instance.assemblyService.browseIndex();
    ok(index.items.length===1,'session index');
    ok(h.watchers.size>0,'expected browse invalidation listeners');
    h.instance.unload();
    ok(h.watchers.size===0 && !document.body.classList.contains('mathsemble-mobile-active'),'cleanup');
  });
  await run('reading toggle follows the active note and resets when another note opens',{reading:true},async h=>{
    const {reader}=h, root=reader.containerEl.querySelector('.markdown-preview-view');
    const para=root.querySelector('.markdown-preview-sizer').appendChild(document.createElement('p'));
    para.textContent='示例内容';
    h.instance.readingProcessor(para,{sourcePath:reader.file.path,getSectionInfo:()=>({text:para.textContent})});
    const toggle=reader.containerEl.querySelector('.mwb-reading-answer-toggle');
    ok(root.classList.contains('mwb-reading-view') && toggle.textContent==='显示答案','initial reading mode');
    toggle.click();ok(root.classList.contains('mwb-reading-show-answers'),'show action');
    reader.file={path:'题库/B.md'};reader.containerEl.dataset.mode='preview';
    await until(()=>!root.classList.contains('mwb-reading-show-answers'),'reset on note change');
    h.instance.unload();ok(!reader.containerEl.contains(toggle),'leaked reading button');
  });
  await run('mobile view honors custom selection metadata and saves a desktop-compatible Markdown handout',{},async h=>{
    h.addCard('A',{family_id:'FAM-0101-01',related_family_ids:['FAM-0202-02'],roles:['例题','训练'],
      chapter:'一章',section:'甲节',related_section_names:['乙节'],教学阶段:['高一上','总复习'],
      teaching_contexts:[{stage:'高一上',tier:'基础'},{stage:'总复习',tier:'培优'}]});
    h.addCard('B');
    const view=await h.open();
    const capabilities=h.instance.assemblyService;
    ok(!capabilities.preview && !capabilities.generateBlueprintCandidate && !capabilities.registerUsage,'desktop-only service');
    ok(!button(view.contentEl,'预览 A4') && !!button(view.contentEl,'保存方案'),'mobile actions');
    await view.setState({...view.getState(),usageFilter:{classId:'legacy',courseId:'example',mode:'unused',days:7}},{});
    equal(view.usageFilter.mode,'all','unavailable restored ledger filter');
    view.filters={kind:'question',chapter:'一章',section:'乙节',familyId:'FAM-0202-02',role:'例题',teachingStage:['总复习'],tier:'培优'};
    view.renderResults();equal(ids(view),['题库/A.md'],'custom query');
    view.filters.tier='基础';view.renderResults();equal(ids(view),[],'stage/tier pairing');
    view.filters.tier='培优';view.renderResults();button(view.results,'加入').click();
    await until(()=>view.plan.entries.length===1,'add button');
    const service=h.instance.assemblyService, saved=await service.savePlan(view.plan);
    equal((await service.loadPlan(saved)).entries[0].sourceId,'A','saved identity');
    const markdown=await service.exportMarkdown(view.plan,view.index);
    ok(h.nodes.get(markdown).content.includes('![[题库/A.md]]'),'reference handout');
  });
  await run('v1–v4 plans preserve entries, v4 scores and explicit fragment selections across save/reopen',{},async h=>{
    h.addCard('A');const view=await h.open();view.add(view.index.items[0]);
    const service=h.instance.assemblyService;
    for(const schemaVersion of [1,2,3,4]) {
      const raw=structuredClone(view.plan);raw.schemaVersion=schemaVersion;
      if(schemaVersion===1){delete raw.course;delete raw.output;}
      if(schemaVersion===4) {raw.entries[0].score=7;raw.entries[0].fragmentRef={kind:'question-part',ids:['a'],scores:{a:7}};}
      const path='Mathsemble/组题方案/v'+schemaVersion+'.json', bytes=JSON.stringify(raw);
      h.file(path,bytes);
      const session=service.createPlanSession(),loaded=await session.loadPlan(path);
      equal(h.nodes.get(path).content,bytes,'read-only open');
      const copy=await session.savePlan(loaded), reopened=await service.loadPlan(copy);
      equal(reopened.entries,loaded.entries,'round trip');
      if(schemaVersion===4) {equal(reopened.entries[0].fragmentRef,raw.entries[0].fragmentRef,'fragment');equal(reopened.entries[0].score,7,'score');}
      else {
        const promoted=structuredClone(loaded);promoted.schemaVersion=4;promoted.entries[0].score=3;
        await rejects(()=>session.savePlan(promoted,path),/另存/);
        equal(h.nodes.get(path).content,bytes,'v4 promotion preserved original');
      }
    }
  });
  await run('concurrent writes from two loaded sessions retain the winner and permit Save As',{},async h=>{
    h.addCard('A');const view=await h.open();view.add(view.index.items[0]);
    const service=h.instance.assemblyService,path=await service.savePlan(view.plan);
    const a=service.createPlanSession(),b=service.createPlanSession(),left=await a.loadPlan(path),right=await b.loadPlan(path);
    left.title='left';right.title='right';
    const statuses=await Promise.allSettled([a.savePlan(left,path),b.savePlan(right,path)]);
    equal(statuses.map(x=>x.status),['fulfilled','rejected'],'concurrent saves');
    equal(JSON.parse(h.nodes.get(path).content).title,'left','saved version');
    const path2=await b.savePlan(right);
    equal(JSON.parse(h.nodes.get(path2).content).title,'right','independent copy');
  });
  await run('Vault.process sees an inbound update before overwriting and preserves its bytes',{},async h=>{
    h.addCard('A');const view=await h.open();view.add(view.index.items[0]);
    const service=h.instance.assemblyService,path=await service.savePlan(view.plan);
    const session=service.createPlanSession(),loaded=await session.loadPlan(path);
    const external=JSON.stringify({...loaded,title:'Remote change'});
    let transactions=0;
    h.app.vault.process=async(file,transform)=>{
      transactions++;
      file.content=external;
      const next=transform(file.content);
      await h.app.vault.modify(file,next);
      return next;
    };
    await rejects(()=>session.savePlan({...loaded,title:'Local change'},path),/外部修改/);
    equal(transactions,1,'vault.process');equal(h.nodes.get(path).content,external,'synchronized bytes');
  });
  await run('synchronized deletion refuses stale overwrite and permits saving to a new path',{},async h=>{
    h.addCard('A');const view=await h.open();view.add(view.index.items[0]);
    const service=h.instance.assemblyService,path=await service.savePlan(view.plan);
    const session=service.createPlanSession(),loaded=await session.loadPlan(path);
    h.remove(path);await rejects(()=>session.savePlan(loaded,path),/删除|另存|不存在/);
    ok(!h.nodes.has(path),'deleted plan reappeared');
    const restored=service.createPlanSession();
    await rejects(()=>restored.savePlan(loaded,path),/删除|另存|不存在/);
    ok(!h.nodes.has(path),'fresh session recreated a deleted workspace path');
    loaded.title='Recovered';
    const copy=await session.savePlan(loaded);ok(h.nodes.has(copy)&&copy!==path,'new plan copy');
  });
  await run('unknown identity from an unreadable neighboring card blocks formal output until resolved',{},async h=>{
    h.addCard('A',{},'KNOWN_STEM');
    const duplicate=h.addCard('B',{id:'A'},'OTHER_STEM');
    const read=h.app.vault.read;
    let unavailable=true;
    h.app.vault.read=async node=>{
      if(unavailable && node===duplicate) throw Error('device file temporarily unavailable');
      return read(node);
    };
    const view=await h.open(),service=h.instance.assemblyService;
    equal(view.index.items.map(item=>item.id),['A'],'healthy card can be browsed');
    ok(view.index.issues.some(row=>row.code==='read-error' && row.path===duplicate.path),'missing read diagnostic');
    view.add(view.index.items[0]);
    await rejects(()=>service.compile(view.plan,view.index),/题库\/B\.md/);
    await rejects(()=>service.exportMarkdown(view.plan,view.index),/题库\/B\.md/);
    ok(![...h.nodes.keys()].some(path=>path.startsWith('Mathsemble/讲义/') && path.endsWith('.md')),'incomplete output was written');
    unavailable=false;
    await rejects(()=>service.compile(view.plan,view.index),/身份冲突|重复/);
    h.remove(duplicate.path);
    const prepared=await service.compile(view.plan,view.index);
    ok(prepared.markdown.includes('KNOWN_STEM') && !prepared.markdown.includes('OTHER_STEM'),'recovered compilation');
    const saved=await service.exportMarkdown(view.plan,view.index);
    ok(h.nodes.get(saved).content.includes('![[题库/A.md]]'),'recovered Markdown');
  });
  await run('presentation clears private answers when advancing and closes on backgrounding',{},async h=>{
    h.addCard('A',{},'FIRST ?{PRIVATE_SENTINEL_A}。'); h.addCard('B',{},'SECOND ?{PRIVATE_SENTINEL_B}。');
    const view=await h.open();for(const item of view.index.items)view.add(item);
    button(view.contentEl,'逐题投影').click();
    await until(()=>view.presentationModal?.status.textContent.includes('答案已隐藏'),'first student slide');
    const modal=view.presentationModal;
    ok(modal.body.textContent.includes('FIRST')&&!modal.body.textContent.includes('PRIVATE'),'student');
    await modal.toggle();ok(modal.body.textContent.includes('PRIVATE_SENTINEL_A'),'teacher');
    const next=modal.move(1);ok(!modal.body.textContent.includes('PRIVATE'),'cleared before render');await next;
    ok(modal.body.textContent.includes('SECOND')&&!modal.body.textContent.includes('PRIVATE'),'second student');
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    try { document.dispatchEvent(new Event('visibilitychange'));ok(modal.closed,'presentation stayed open'); }
    finally {delete document.hidden;}
    button(view.contentEl,'逐题投影').click();
    await until(()=>view.presentationModal!==modal && view.presentationModal?.status.textContent.includes('答案已隐藏'),'reopened student slide');
    const reopened=view.presentationModal;
    await reopened.toggle();ok(reopened.body.textContent.includes('PRIVATE_SENTINEL_A'),'reopened teacher');
    document.dispatchEvent(new Event('pause'));
    ok(reopened.closed&&!reopened.contentEl.textContent.includes('PRIVATE'),'Android pause retained teacher content');
  });
  await run('source changes invalidate a current presentation and prevent compiling the stale plan',{},async h=>{
    const source=h.addCard('A',{},'OLD ?{PRIVATE_T}');const view=await h.open();view.add(view.index.items[0]);
    button(view.contentEl,'逐题投影').click();
    await until(()=>view.presentationModal?.status.textContent.includes('答案已隐藏'),'student slide');
    const modal=view.presentationModal;
    await h.app.vault.modify(source,source.content+'\nChanged');
    ok(modal.invalid&&!modal.body.textContent,'stale projection');
    await rejects(()=>h.instance.assemblyService.compile(view.plan,view.index),/来源/);
  });
  await run('persistent storage separates two same-named vaults and supports explicit clearing',{path:'/first/School'},async first=>{
    first.addCard('A'); const service=first.instance.assemblyService;
    ok(first.commands.has('clear-local-browse-index'),'clear command missing');
    const warm=await service.browseIndex();await service.flushBrowseStore();equal(warm.items.map(i=>i.id),['A'],'first vault');
    const reopen=createHost({path:'/first/School'}),other=createHost({path:'/second/School'});
    try {
      reopen.addCard('A');other.addCard('B');
      const restored=await reopen.instance.assemblyService.browseIndex();
      equal(restored.items.map(i=>i.id),['A'],'restored cache');equal(reopen.reads,[],'restored read count');
      const second=await other.instance.assemblyService.browseIndex();await other.instance.assemblyService.flushBrowseStore();
      equal(second.items.map(i=>i.id),['B'],'second vault');
      await reopen.commands.get('clear-local-browse-index').callback();
      await reopen.instance.assemblyService.browseIndex();ok(reopen.reads.includes('题库/A.md'),'rebuild after clear');
    } finally {await reopen.close();await other.close();}
  });
  return results;
}
