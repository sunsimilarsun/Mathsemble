/** Runs in Chromium. The Obsidian adapter is simulated; all DOM, timers and IndexedDB are real. */
export async function runCases(extraCases,manifest,{onlyExtra=false}={}) {
  const code = await (await fetch('/main.js')).text();
  const results = [];
  HTMLElement.prototype.createEl = function(tag,{text,cls,attr,type}={}) {
    const node=this.ownerDocument.createElement(tag);
    if(text!==undefined)node.textContent=text;
    if(cls)node.className=cls;
    if(type)node.setAttribute('type',type);
    for(const [name,value] of Object.entries(attr||{}))node.setAttribute(name,value);
    return this.appendChild(node);
  };
  HTMLElement.prototype.createDiv = function(options) { return this.createEl('div',options); };
  HTMLElement.prototype.createSpan = function(options) { return this.createEl('span',options); };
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
  async function until(predicate,label,timeoutMs=2000) {
    const end = performance.now() + timeoutMs;
    while(!predicate() && performance.now() < end) await new Promise(resolve => setTimeout(resolve,5));
    ok(predicate(),label);
  }
  const parseYaml = raw => raw.trimStart().startsWith('{') ? JSON.parse(raw) :
    Object.fromEntries(raw.trim().split(/\r?\n/).map(line => {
      const [,key,value]=/^([a-z_]+): (.+)$/.exec(line);
      return [key,JSON.parse(value)];
    }));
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
    setTitle(title) { this.modalEl.setAttribute('aria-label',title); }
  }
  class SuggestModal extends Modal {
    constructor(app) {
      super(app);
      this.modalEl.classList.add('prompt');
      this.inputEl=this.contentEl.createEl('input');
      this.rows=this.contentEl.createDiv();
      this.inputEl.addEventListener('input',()=>this.update());
      this.inputEl.addEventListener('keydown',event=>{if(event.key==='Escape')this.close();});
    }
    setPlaceholder(value) { this.inputEl.placeholder=value; }
    onOpen() { this.update(); }
    onClose() {}
    update() {
      this.rows.replaceChildren();
      for(const item of this.getSuggestions(this.inputEl.value)) {
        const row=this.rows.createEl('button',{cls:'suggestion-item'});
        this.renderSuggestion(item,row);
        row.addEventListener('click',event=>{
          // Obsidian can close the modal before delivering the chosen item.
          this.close(); this.onChooseSuggestion(item,event);
        });
      }
    }
  }
  class ItemView extends Component {
    constructor(leaf) { super(); this.app=leaf.app; this.contentEl=document.createElement('div'); document.body.append(this.contentEl); }
  }
  async function createHost({android=true,path,reading=false,renderMarkdown,assemblySettings,embeddedCardDisplay,showQuestionNumbers}={}) {
    const nodes = new Map(), watchers = new Set(), commands=new Map(), views=new Map(), reads=[];
    const encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{ignoreBOM:true});
    const byteCount=body=>typeof body==='string'?encoder.encode(body).byteLength:body.byteLength;
    let data={assemblySettings:assemblySettings ?? {questionRoots:['题库'],knowledgeRoots:[],recursive:true}}, activeLeaf;
    if(showQuestionNumbers!==undefined)data.showQuestionNumbers=showQuestionNumbers;
    if(embeddedCardDisplay!==undefined)data.embeddedCardDisplay=embeddedCardDisplay;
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
        content,stat:{mtime:123,ctime:120,size:byteCount(content)}};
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
    const app={vault:{adapter:path ? {getBasePath:()=>path} : {},getFiles:()=>[...nodes.values()].filter(n=>n.extension),
      getMarkdownFiles:()=>[...nodes.values()].filter(n=>n.extension==='md'),
      getAbstractFileByPath:path=>nodes.get(path),createFolder:async path=>folder(path),create:async(path,body)=>file(path,body),
      createBinary:async(path,body)=>file(path,new Uint8Array(body).slice()),
      readBinary:async node=>typeof node.content==='string' ? encoder.encode(node.content).buffer : node.content.slice().buffer,
      delete:async node=>remove(node.path),
      read:async node=>{reads.push(node.path);return typeof node.content==='string'?node.content:decoder.decode(node.content);},
      modify:async(node,body)=>{node.content=body;node.stat.mtime++;node.stat.size=byteCount(body);emit('modify',node);},
      on:(event,callback)=>{const row={event,callback};watchers.add(row);return row;},offref:row=>watchers.delete(row)},
      metadataCache:{getCache:()=>({frontmatter:{type:'题卡',question_type:'fill_blank'}}),getFirstLinkpathDest:target=>nodes.get(target) || nodes.get(target+'.md') || null},
      workspace:{layoutReady:true,onLayoutReady:f=>f(),requestSaveLayout(){},on:()=>({}),
        getLeavesOfType:type=>type==='markdown' && reading ? [{view:reader}] : activeLeaf?.type===type ? [activeLeaf] : [],
        getLeaf:()=>({app, async setViewState({type,state}) {
          this.type=type;this.view=views.get(type)(this);activeLeaf=this;
          if(state)await this.view.setState(state,{});
          await this.view.onOpen();
        }}),
        revealLeaf:async()=>{}}};
    class Plugin extends Component {
      constructor() {super();this.app=app;this.manifest={...manifest};}
      loadData() {return Promise.resolve(data);}
      async saveData(value) {data=structuredClone(value);}
      registerView(type,create) {views.set(type,create);}
      addCommand(command) {commands.set(command.id,command);}
      addRibbonIcon() {}
      addSettingTab(tab) {
        this.settingTab=tab;
        document.body.append(tab.containerEl);
        this.register(()=>tab.containerEl.remove());
      }
      registerEvent(ref) {this.register(()=>watchers.delete(ref));}
      registerMarkdownPostProcessor(fn) { (this.processors??=[]).push(fn); }
      registerDomEvent(target,event,callback) {
        target.addEventListener(event,callback);this.register(()=>target.removeEventListener(event,callback));
      }
    }
    const required=[],notices=[];
    const api={Plugin,Platform:{isAndroidApp:android,isIosApp:!android,isMobileApp:true,isDesktopApp:false},Component,ItemView,Modal,SuggestModal,MarkdownView:class {},
      PluginSettingTab:class {constructor(){this.containerEl=document.createElement('div');}},
      Notice:class {constructor(message){notices.push(message);}},parseYaml,
      MarkdownRenderer:{render:renderMarkdown || (async (app,md,node)=>{node.textContent=md;})}};
    const module={exports:{}};
    new Function('module','exports','require',code)(module,module.exports,name=>{
      required.push(name); if(name!=='obsidian') throw Error('Unavailable module: '+name); return api;
    });
    const instance=new module.exports();
    await instance.onload();
    const addCard=(id,metadata={},body=id)=>file('题库/'+id+'.md','---\n'+JSON.stringify({id,question_type:'fill_blank',role:'训练',...metadata})+'\n---\n'+body);
    return {instance,commands,nodes,watchers,required,app,file,remove,addCard,reads,reader,notices,MarkdownView:api.MarkdownView,
      async open() { await commands.get('open-knowledge-assembly').callback(); return activeLeaf.view; },
      async close() {if(activeLeaf) {await activeLeaf.view.onClose(); activeLeaf.view.contentEl.remove();} instance.unload();}};
  }
  async function run(name,options,operation) {
    let host;
    try {
      host=await createHost(options);
      await operation(host); results.push({name});
    } catch(error) { results.push({name,error:String(error.stack||error)}); }
    finally { if(host) await host.close(); }
  }
  const button=(row,label)=>[...row.querySelectorAll('button')].find(x=>x.textContent===label);
  const suite={run,ok,equal,rejects,until,button};
  if (onlyExtra) { await extraCases(suite); return results; }
  const ids=(view)=>[...view.results.querySelectorAll('[data-source-path]')].map(x=>x.dataset.sourcePath);
  const juniorQuestions='数学教学/初中题库', seniorQuestions='数学教学/高中题库';
  const juniorKnowledge='数学教学/初中知识', seniorKnowledge='数学教学/高中知识';
  const juniorMethods='数学教学/初中方法', seniorMethods='数学教学/高中方法';
  await run('mobile knowledge directory opens the selected chapter and follows subsection changes',{
    assemblySettings:{questionRoots:[seniorQuestions],knowledgeRoots:[seniorKnowledge],recursive:true}
  },async h=>{
    for(const [id,section,title] of [['U','运算','并集'],['R','表示','列举法']]){
      h.file(seniorQuestions+'/'+id+'.md','---\n'+JSON.stringify({id,chapter:'集合',section,knowledge_nodes:['[['+title+']]'],question_type:'choice'})+'\n---\n题干');
      h.file(seniorKnowledge+'/'+title+'.md','---\n'+JSON.stringify({id:'K'+id,title,chapter:'集合'})+'\n---\n知识正文');
    }
    const view=await h.open();
    const select=(key,value)=>{const field=view.filterSelects[key];field.value=value;field.dispatchEvent(new Event('change',{bubbles:true}));};
    const titles=()=>[...view.tree.querySelectorAll('.mwb-assembly-tree-item')].map(node=>node.textContent).sort();
    select('chapter','集合');
    equal(titles(),['并集','列举法'].sort(),'chapter includes its knowledge notes');
    ok(!view.tree.querySelector('details .mwb-assembly-tree-item'),'chapter needs a second touch to open');
    select('section','运算');equal(titles(),['并集'],'section excludes sibling notes');
    button(view.tree,'关联题').click();
    await until(()=>view.filters.knowledge==='id:KU','related-question filter');
    equal(ids(view),[seniorQuestions+'/U.md'],'related question stays in section');
    select('section','表示');equal(titles(),['列举法'],'changing sections updates the directory');
    button(view.left,'清除筛选').click();
    await until(()=>view.tree.querySelector('details .mwb-assembly-tree-item'),'clearing chapter restores the folder list');
  });
  await run('mobile subject and category buttons scope mounted directories, results and the restored arrangement',{
    assemblySettings:{questionRoots:[juniorQuestions,seniorQuestions],knowledgeRoots:[seniorKnowledge,juniorKnowledge],recursive:true}
  },async h=>{
    const source=(path,metadata)=>h.file(path,'---\n'+JSON.stringify(metadata)+'\n---\n'+metadata.title).path;
    const high=source(seniorQuestions+'/数列/QH.md',{id:'QH',title:'等差数列',question_type:'fill_blank'});
    const low=source(juniorQuestions+'/三角形/QJ.md',{id:'QJ',title:'三角形内角',question_type:'fill_blank'});
    const highNote=source(seniorKnowledge+'/KH.md',{id:'KH',title:'数列通项'});
    const lowNote=source(juniorKnowledge+'/KJ.md',{id:'KJ',title:'三角形内角和'});
    const highMethod=source(seniorMethods+'/MH.md',{id:'MH',title:'错位相减',type:'方法'});
    const lowMethod=source(juniorMethods+'/MJ.md',{id:'MJ',title:'角平分线辅助线',type:'方法'});
    const anotherRoot='备课/方法资料';
    const otherMethod=source(anotherRoot+'/M2.md',{id:'M2',title:'添辅助线',type:'方法'});
    let view=await h.open();
    const checkScope=(name,category,path)=>{
      for(const subject of ['初中数学','高中数学'])
        equal(button(view.left,subject)?.getAttribute('aria-pressed'),String(subject===name),'active subject '+subject);
      for(const label of ['知识点','方法','题库'])
        equal(button(view.left,label)?.getAttribute('aria-pressed'),String(label===category),'active category '+label);
      equal(view.configDetails.querySelectorAll('textarea').length,1,'only the selected category has a directory editor');
      equal(view.categoryRootsInput.value,path,'mounted directory for '+name+category);
    };
    const resultIs=path=>ids(view).length===1&&ids(view)[0]===path;
    equal([...view.left.querySelectorAll('button,input,summary,select,textarea')].slice(0,5).map(el=>el.textContent),
      ['初中数学','高中数学','知识点','方法','题库'],'subject and category buttons precede the directory editor');
    checkScope('高中数学','题库',seniorQuestions);
    equal(ids(view),[high],'initial high-school questions');
    button(view.results,'加入').click();
    await until(()=>view.plan.entries.length===1,'added high-school question');
    button(view.left,'方法').click();
    await until(()=>resultIs(highMethod),'existing two-category settings discover the standard senior method folder');
    checkScope('高中数学','方法',seniorMethods);
    button(view.left,'知识点').click();
    await until(()=>resultIs(highNote),'high-school knowledge tab');
    checkScope('高中数学','知识点',seniorKnowledge);
    button(view.left,'初中数学').click();
    await until(()=>resultIs(lowNote),'switching school updates the open knowledge tab');
    checkScope('初中数学','知识点',juniorKnowledge);
    ok(button(view.tree,'三角形内角和')&&!button(view.tree,'数列通项'),'knowledge tree follows the subject');
    button(view.left,'题库').click();
    await until(()=>resultIs(low),'junior questions in their nested question directory');
    view.searchInput.value='无此题';
    view.searchInput.dispatchEvent(new Event('input',{bubbles:true}));
    await until(()=>!ids(view).length,'junior search with no matches');
    button(view.left,'清除筛选').click();
    await until(()=>resultIs(low),'clearing criteria recovers only junior questions');
    checkScope('初中数学','题库',juniorQuestions);
    button(view.results,'加入').click();
    await until(()=>view.plan.entries.length===2,'added junior question');
    button(view.left,'方法').click();
    await until(()=>resultIs(lowMethod),'junior method tab');
    checkScope('初中数学','方法',juniorMethods);
    view.categoryRootsInput.value=anotherRoot;
    view.categoryRootsInput.dispatchEvent(new Event('input',{bubbles:true}));
    button(view.configDetails,'应用目录并刷新').click();
    await until(()=>!view.scanBusy&&resultIs(otherMethod),'replacing the junior method mount refreshes its results');
    button(view.results,'加入').click();
    await until(()=>view.plan.entries.length===3,'added method from a custom mount');
    const state=JSON.parse(JSON.stringify(view.getState())), type=view.getViewType();
    await view.onClose();
    view.contentEl.remove();
    const leaf=h.app.workspace.getLeaf();
    await leaf.setViewState({type,state});
    view=leaf.view;
    checkScope('初中数学','方法',anotherRoot);
    equal(ids(view),[otherMethod],'restored method list');
    equal(view.plan.entries.map(entry=>entry.sourceId),['QH','QJ','M2'],'plan across subject and category changes and reopen');
    button(view.left,'知识点').click();
    await until(()=>resultIs(lowNote),'remounting methods preserves the sibling knowledge directory');
    checkScope('初中数学','知识点',juniorKnowledge);
    button(view.left,'题库').click();
    await until(()=>resultIs(low),'remounting methods preserves the sibling question directory');
    button(view.left,'高中数学').click();
    await until(()=>resultIs(high),'switch back to high-school questions');
    ok(button(view.results,'已加入')?.disabled,'high-school question remains in arrangement');
    button(view.left,'方法').click();
    await until(()=>resultIs(highMethod),'remounting junior methods preserves the senior method directory');
    checkScope('高中数学','方法',seniorMethods);
  });
  await run('mobile starts in junior mathematics when only junior directories are configured',{
    assemblySettings:{questionRoots:[juniorQuestions],knowledgeRoots:[],recursive:true}
  },async h=>{
    const only=h.file(juniorQuestions+'/Q.md','---\n{"id":"Q","question_type":"fill_blank"}\n---\n初中题');
    const view=await h.open();
    equal(button(view.left,'初中数学')?.getAttribute('aria-pressed'),'true','junior subject selected');
    equal(ids(view),[only.path],'junior-only library opens directly');
  });
  await run('unsupported iOS registers no commands, service or reading styles',{android:false},async h=>{
    equal([...new Set(h.required)],['obsidian'],'required modules');equal(h.commands.size,0,'commands');
    ok(!h.instance.assemblyService&&!document.body.classList.contains('mathsemble-mobile-active'),'iOS startup');
  });
  await run('Android without a durable vault key starts offline and cleans up its listeners',{},async h=>{
    equal([...new Set(h.required)],['obsidian'],'required modules');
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
    for(const process of h.instance.processors)await process(para,{sourcePath:reader.file.path,getSectionInfo:()=>({text:para.textContent})});
    const toggle=reader.containerEl.querySelector('.mwb-reading-answer-toggle');
    ok(root.classList.contains('mwb-reading-view') && toggle.textContent==='显示答案','initial reading mode');
    toggle.click();ok(root.classList.contains('mwb-reading-show-answers'),'show action');
    reader.file={path:'题库/B.md'};reader.containerEl.dataset.mode='preview';
    await until(()=>!root.classList.contains('mwb-reading-show-answers'),'reset on note change');
    h.instance.unload();ok(!reader.containerEl.contains(toggle),'leaked reading button');
  });
  await run('Android numbers reading and live preview occurrences without editing source',{reading:true},async h=>{
    const {reader,instance}=h;
    const source='##### 【例3】\n!![[题库/A]]\n\n!![]\n\n手写题干';
    const card=h.addCard('A');
    reader.file=h.file('讲义/课堂.md',source);
    h.app.metadataCache.getFileCache=file=>({frontmatter:file===card?{type:'题卡'}:{type:'讲义'}});
    reader.getViewData=()=>reader.file.content;
    const root=reader.containerEl.querySelector('.markdown-preview-sizer');
    const embed='<span class="internal-embed" src="题库/A"><div class="markdown-embed-content"><div class="markdown-preview-sizer"><p>题卡题干</p></div></div></span>';
    root.innerHTML='<h5>【例3】</h5><div class="el-p">'+embed+'</div><p>手写题干</p>';
    for(const [node,row] of [[root.children[1],1],[root.children[2],5]]) {
      const ctx={sourcePath:reader.file.path,getSectionInfo:()=>({text:source,lineStart:row,lineEnd:row})};
      for(const process of instance.processors)await process(node,ctx);
    }
    const numbers=el=>[...el.querySelectorAll('.mwb-note-ordinal')].map(node=>node.textContent.trim());
    await until(()=>numbers(root).length===2,'render reading numbers');
    equal(numbers(root),['1.','2.'],'reading order');
    equal(root.querySelector('h5').textContent,'【例3】','original H5');
    const live=reader.containerEl.createDiv({cls:'markdown-source-view mod-cm6 is-live-preview'});
    live.innerHTML=embed+'<div class="cm-line">手写题干</div>';
    reader.getMode=()=>'source';
    reader.editor={cm:{dom:live,posAtDOM:node=>node.matches('.cm-line')?5:1,
      state:{doc:{toString:()=>source,lineAt:row=>({number:row+1})}}}};
    const line=live.querySelector('.cm-line');
    await until(()=>line.dataset.mwbManualNumber==='2.'&&numbers(live).length===1,'live preview numbers');
    equal(numbers(live),['1.'],'live card');
    instance.settingTab.display();
    instance.settingTab.containerEl.querySelector('input').click();
    await until(()=>!line.hasAttribute('data-mwb-manual-number')&&!numbers(live).length,'clear live numbers');
    equal(reader.file.content,source,'no source changes');
  });
  await run('mobile view honors custom selection metadata and saves a desktop-compatible Markdown handout',{},async h=>{
    h.addCard('A',{family_id:'FAM-0101-01',related_family_ids:['FAM-0202-02'],roles:['例题','训练'],
      chapter:'一章',section:'甲节',related_section_names:['乙节'],教学阶段:['高一上','总复习'],
      teaching_contexts:[{stage:'高一上',tier:'基础'},{stage:'总复习',tier:'培优'}]});
    h.addCard('B');
    const view=await h.open();
    const capabilities=h.instance.assemblyService;
    ok(capabilities.preview && capabilities.generateBlueprintCandidate && capabilities.updateEntryContent,'mobile assembly operations');
    ok(button(view.contentEl,'预览 A4') && button(view.contentEl,'保存方案') && button(view.contentEl,'按配额组卷'),'mobile actions');
    await view.setState({...view.getState(),usageFilter:{classId:'legacy',courseId:'example',mode:'unused',days:7}},{});
    equal(view.usageFilter.mode,'unused','restored ledger filter');
    await until(()=>view.usageState==='ready','restored ledger is available');
    const family=view.filterSelects.familyId;
    const picker=family.parentElement.querySelector('details');
    picker.querySelector('summary').click();
    const option=value=>picker.querySelector('button[data-option-value="'+value+'"]');
    await until(()=>option('id:FAM-0101-01')&&option('id:FAM-0202-02'),'show primary and secondary families in touch picker');
    const search=picker.querySelector('input[type="search"]');
    search.value='0202-02';search.dispatchEvent(new Event('input',{bubbles:true}));
    await until(()=>option('id:FAM-0202-02')&&!option('id:FAM-0101-01'),'search narrows the family options');
    equal(ids(view).sort(),['题库/A.md','题库/B.md'],'typing in the picker preserves the visible questions');
    ok(!view.filters.familyId,'option search has not committed a family');
    option('id:FAM-0202-02').click();
    await until(()=>view.filters.familyId==='FAM-0202-02','touch selection commits the secondary family');
    equal(ids(view),['题库/A.md'],'specific secondary family selected through the combined mobile control');
    button(view.left,'知识点').click();
    await until(()=>view.filters.kind==='knowledge','switch to knowledge');
    ok(family.parentElement.hidden&&!view.results.querySelector('.mwb-assembly-family-overview'),'family filter suspended on the knowledge tab');
    button(view.left,'题库').click();
    await until(()=>view.filters.kind==='question','switch back to questions');
    equal(ids(view),['题库/A.md'],'active family restored on mobile');
    view.filters={kind:'question',chapter:'一章',section:'乙节',familyId:'FAM-0202-02',role:'例题',teachingStage:['总复习'],tier:'培优'};
    view.renderResults();equal(ids(view),['题库/A.md'],'custom query');
    view.filters.tier='基础';view.renderResults();equal(ids(view),[],'stage/tier pairing');
    view.filters.tier='培优';view.renderResults();button(view.results,'加入').click();
    await until(()=>view.plan.entries.length===1,'add button');
    const service=h.instance.assemblyService, saved=await service.savePlan(view.plan);
    equal((await service.loadPlan(saved)).entries[0].sourceId,'A','saved identity');
    const markdown=await service.exportMarkdown(view.plan,view.index);
    ok(h.nodes.get(markdown).content.split('\n').includes('!![[题库/A.md]]'),'reference handout');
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
  await run('mobile touch quota locks survive v4 scoring and constrain family and similarity replacement',{},async h=>{
    const family='FAM-0101-01';
    const card={subject:'高中数学',question_type:'choice',family_id:family,difficulty:2};
    h.addCard('A',card,'A 原题');
    h.addCard('D',{...card,family_id:'FAM-0202-01'},'另一题族');
    const view=await h.open(),service=h.instance.assemblyService;
    button(view.contentEl,'按配额组卷').click();
    await until(()=>view.blueprintModal && !view.blueprintModal.busy,'mobile blueprint opened');
    const modal=view.blueprintModal, familyFilter=modal.rowsEl.querySelector('details[data-filter="familyId"]');
    familyFilter.open=true;
    await until(()=>familyFilter.querySelector('input[type="checkbox"]'),'touch family filter expanded');
    [...familyFilter.querySelectorAll('label')].find(label=>label.textContent===family).querySelector('input').click();
    const typeFilter=modal.rowsEl.querySelector('details[data-filter="questionType"]');
    typeFilter.open=true;
    await until(()=>typeFilter.querySelector('input[type="checkbox"]'),'touch question-type filter expanded');
    [...typeFilter.querySelectorAll('label')].find(label=>label.textContent==='单选').querySelector('input').click();
    modal.familyLimitInput.value='1';
    modal.familyLimitInput.dispatchEvent(new Event('change'));
    button(modal.contentEl,'生成候选').click();
    await until(()=>modal.candidate?.status==='complete','candidate completed');
    equal(modal.candidate.allocation.assignments.map(row=>row.sourceId),['A'],'quota candidate');
    modal.results.querySelector('input[type="checkbox"]').click();
    await until(()=>modal.candidate?.allocation?.locks.length===1,'quota candidate locked');
    button(modal.contentEl,'应用完整配额').click();
    await until(()=>view.plan.entries.length===1 && view.pendingBlueprintRun && modal.closed,'quota applied');
    const originalRun=view.pendingBlueprintRun, oldPlan=structuredClone(view.plan), entryId=oldPlan.entries[0].entryId;
    const planPath=await service.savePlan(oldPlan), runPath=await service.saveBlueprintRun(originalRun,{planPath});
    const oldBytes=h.nodes.get(planPath).content, runBytes=h.nodes.get(runPath).content;
    h.addCard('B',card,'B 同族可用');
    h.addCard('C',{...card,question_type:'fill_blank'},'C 同族但题型不符');
    const scored=await service.updateEntryContent(oldPlan,entryId,{score:8.25});
    equal(scored.plan.schemaVersion,4,'v4 promotion');
    equal(scored.run.locks,originalRun.locks,'score edit retained lock');
    await service.verifyBlueprintRun(scored.run,scored.plan);
    const request={plan:scored.plan,entryId,run:scored.run};
    ok((await service.prepareFamilyReplacement(request)).status!=='ready','lock enforced');
    const familyPool=await service.prepareFamilyReplacement({...request,unlock:true});
    const ranked=await service.prepareSimilarityReplacement({...request,unlock:true,mode:'family'});
    for(const pool of [familyPool,ranked])equal(pool.candidates.map(row=>row.id),['B'],'quota-compatible replacement');
    const sameFamily=await service.applyFamilyReplacement(scored.plan,familyPool,'id:B');
    const similar=await service.applySimilarityReplacement(scored.plan,ranked,'id:B');
    for(const result of [sameFamily,similar]) {
      equal(result.plan.entries.map(row=>[row.entryId,row.sourceId,row.score]),[[entryId,'B',8.25]],'replacement identity and score');
      equal(result.run.locks,[],'only selected lock removed');
      await service.verifyBlueprintRun(result.run,result.plan);
    }
    equal(h.nodes.get(planPath).content,oldBytes,'v3 plan unchanged');
    equal(h.nodes.get(runPath).content,runBytes,'old run unchanged');
    const source=h.nodes.get('题库/B.md');
    await h.app.vault.modify(source,source.content+'\n外部更新');
    await rejects(()=>service.applyFamilyReplacement(scored.plan,familyPool,'id:B'),/来源内容或题库身份已变化/);
  });
  await run('mobile quota filters retain teaching stages, chapter and related sections after saving and reopening',{},async h=>{
    const base={chapter:'集合',section:'表示',教学阶段:['总复习']};
    h.addCard('direct',base);
    h.addCard('related',{...base,section:'概念',related_section_names:['表示'],教学阶段:['高一下']});
    h.addCard('wrong-stage',{...base,教学阶段:['高二上']});
    h.addCard('wrong-chapter',{...base,chapter:'函数'});
    h.addCard('wrong-section',{...base,section:'运算'});
    const view=await h.open();
    const openEditor=async()=>{
      button(view.contentEl,'按配额组卷').click();
      await until(()=>view.blueprintModal&&!view.blueprintModal.busy,'open quota editor');
      return view.blueprintModal;
    };
    const stages=['总复习','高一下'];
    const expectedFilters={teachingStage:stages,chapter:['集合'],section:['表示']};
    const showFilter=async(editor,key)=>{
      const filter=editor.rowsEl.querySelector('details[data-filter="'+key+'"]');
      const more=filter.parentElement.closest('details');
      if(!more.open)more.querySelector('summary').click();
      filter.querySelector('summary').click();
      await until(()=>filter.querySelector('input[type="checkbox"]'),'render touch filter '+key);
      return [...filter.querySelectorAll('.mwb-blueprint-touch-choice')];
    };
    const editor=await openEditor();
    const count=editor.rowsEl.querySelector('[aria-label="题数"]');
    count.value='2';count.dispatchEvent(new Event('change'));
    for(const [key,wanted] of Object.entries(expectedFilters)){
      const choices=await showFilter(editor,key);
      for(const value of wanted)choices.find(label=>label.textContent===value).querySelector('input').click();
    }
    button(editor.contentEl,'保存蓝图').click();
    await until(()=>editor.blueprintPath&&!editor.busy,'save quota with all three scope fields');
    const path=editor.blueprintPath;
    const saved=JSON.parse(h.nodes.get(path).content).rows[0];
    equal(saved.count,2,'saved count');
    for(const [key,wanted] of Object.entries(expectedFilters))
      equal(saved.filters[key].slice().sort(),wanted.slice().sort(),'saved '+key);
    editor.close();
    const restored=await openEditor();
    restored.savedSelect.value=path;button(restored.contentEl,'打开蓝图').click();
    await until(()=>restored.blueprintPath===path&&!restored.busy,'reload saved quota');
    for(const [key,wanted] of Object.entries(expectedFilters)){
      const choices=await showFilter(restored,key);
      equal(choices.filter(label=>label.querySelector('input').checked).map(label=>label.textContent).sort(),wanted.slice().sort(),'restored '+key);
    }
    button(restored.contentEl,'生成候选').click();
    await until(()=>restored.candidate?.allocation?.status==='complete','generate using restored filters');
    const allocation=restored.candidate.allocation;
    equal(allocation.rowStats[0].available,2,'excluded a nonmatching stage, chapter and section from the pool');
    equal(allocation.assignments.map(row=>row.sourceId).sort(),['direct','related'],'both primary and related section match');
    button(restored.contentEl,'应用完整配额').click();
    await until(()=>restored.closed&&view.pendingBlueprintRun,'apply saved quota');
    equal(view.plan.entries.map(entry=>entry.sourceId).sort(),['direct','related'],'applied only eligible questions');
  });
  await run('mobile arrangement edits stable question parts and compiles only the selected part',{},async h=>{
    const body=['<!-- mathsemble:stem -->','共同条件','<!-- mathsemble:end -->','','<!-- mathsemble:part one -->',
      'ONE ?{1}。','<!-- mathsemble:end -->','','<!-- mathsemble:part two -->','TWO ?{2}。','<!-- mathsemble:end -->'].join('\n');
    const item=h.addCard('A',{},body), original=item.content;
    const view=await h.open(),service=h.instance.assemblyService;
    view.add(view.index.items[0]);
    view.switchWorkspaceMode('arrangement');
    const content=view.contentEl.querySelector('.mwb-assembly-part-settings');
    content.open=true;
    content.querySelector('[data-part-id="one"]').checked=true;
    content.querySelector('[data-part-score="one"]').value='4.5';
    button(content,'应用内容与分值').click();
    await until(()=>view.plan.schemaVersion===4 && !view.actionBusy,'part edit applied');
    equal(view.plan.entries[0].fragmentRef,{kind:'question-part',ids:['one'],scores:{one:4.5}},'stable selected fragment');
    equal(view.plan.entries[0].score,4.5,'part score');
    const {markdown}=await service.compile(view.plan,view.index);
    ok(markdown.includes('共同条件')&&markdown.includes('ONE')&&!markdown.includes('TWO'),'selected source content');
    const saved=h.nodes.get(await service.exportMarkdown(view.plan,view.index)).content;
    ok(saved.includes('!![]')&&!saved.includes('mwb-auto-question-number'),'selected fragment should renumber on reopen');
    equal(item.content,original,'source bytes preserved');
  });
  await run('Android installed blueprints allow more than 10,000 source records with a matching Web Crypto digest',{},async h=>{
    const first=h.addCard('A',{title:'ONLY_TARGET'},'目标');
    for(let i=0;i<10000;i++)h.addCard('extra-'+i,{},'合成题库记录');
    const service=h.instance.assemblyService;
    const plan={schemaVersion:1,title:'大题库验证',entries:[]};
    const blueprint={schemaVersion:1,blueprintId:'large-vault',revision:1,title:'大题库配额',
      rows:[{rowId:'R',label:'目标',count:1,filters:{query:'ONLY_TARGET'}}],
      constraints:{uniqueQuestion:true,maxPerFamily:null}};
    const candidate=await service.generateBlueprintCandidate({plan,blueprint,seed:'large'});
    equal(candidate.status,'complete','large candidate');
    equal(candidate.index.items.length,10001,'checked inventory');
    equal(candidate.allocation.assignments[0].sourcePath,first.path,'matched quota');
    const items=candidate.index.items.map(({kind,markdown,path})=>({kind,markdown,path})).sort((a,b)=>a.path.localeCompare(b.path));
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({issues:[],items})));
    const expected=[...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    equal(candidate.sourceSnapshotDigest,expected,'canonical digest');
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
    ok(h.nodes.get(saved).content.split('\n').includes('!![[题库/A.md]]'),'recovered Markdown');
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
    const reopen=await createHost({path:'/first/School'}),other=await createHost({path:'/second/School'});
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
  await extraCases?.(suite);
  return results;
}
