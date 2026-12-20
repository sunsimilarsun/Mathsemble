'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const root=path.resolve(__dirname,'..');
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));

// Real service + core + both engines in Chrome. Only Vault/Obsidian/rendering
// are controlled host seams. A loopback endpoint supplies actual node:crypto
// SHA-256 synchronously, preserving the service's strong-digest and WeakMap
// contracts instead of reimplementing its candidate/run rules in a UI mock.
async function browserCases(sources) {
  const results=[],fixtures=[],clone=v=>JSON.parse(JSON.stringify(v));
  const ok=(v,message)=>{if(!v)throw Error(message);},eq=(a,b,message)=>ok(JSON.stringify(a)===JSON.stringify(b),message+'\n'+JSON.stringify(a)+' != '+JSON.stringify(b));
  const pause=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
  const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
  const until=async(fn,message)=>{const end=Date.now()+3000;while(!fn()&&Date.now()<end)await pause(10);ok(fn(),message);};
  const nodeCrypto={randomUUID:()=>crypto.randomUUID(),createHash(name){ok(name==='sha256','unexpected hash algorithm');let text='';return {update(value){text+=value;return this;},digest(format){ok(format==='hex','unexpected digest format');const xhr=new XMLHttpRequest();xhr.open('POST','/sha256',false);xhr.send(text);ok(xhr.status===200,'SHA endpoint failed');return xhr.responseText;}};}};
  let fragmentApi;
  const load=source=>{const module={exports:{}};new Function('module','require','MWB_ASSEMBLY_FRAGMENTS',source)(module,name=>{if(name==='node:crypto')return nodeCrypto;throw Error('Unexpected browser require '+name);},fragmentApi);return module.exports;};
  fragmentApi=load(sources.fragments);
  const core=load(sources.core),blueprintEngine=load(sources.blueprint).createBlueprintEngine({core}),familyEngine=load(sources.family).createFamilyEngine({core});
  const createService=load(sources.service),createModal=load(sources.ui),createView=load(sources.view);
  const button=(node,label)=>[...node.querySelectorAll('button')].find(el=>el.textContent.trim()===label);
  const change=(node,value)=>{node.value=String(value);node.dispatchEvent(new Event('change',{bubbles:true}));};
  const check=async(name,fn)=>{const before=fixtures.length;try{await fn();results.push({name,ok:true});}catch(error){results.push({name,ok:false,error:String(error.stack||error)});}finally{for(const f of fixtures.splice(before)){await f.close();f.finish();f.host.remove();}await pause();}};
  class Component {constructor(){this.loaded=false;this.callbacks=[];this.children=new Set();}register(fn){this.callbacks.push(fn);}load(){this.loaded=true;}unload(){if(!this.loaded)return;this.loaded=false;for(const c of [...this.children])this.removeChild(c);for(const fn of this.callbacks.splice(0).reverse())fn();}addChild(c){this.children.add(c);c.load();}removeChild(c){this.children.delete(c);c.unload();}}
  class Modal {constructor(app){this.app=app;this.modalEl=document.createElement('div');this.contentEl=document.createElement('div');this.modalEl.append(this.contentEl);app.host.append(this.modalEl);}open(){return this.onOpen();}close(){if(this._closing)return;this._closing=true;this.onClose();this.modalEl.remove();}}
  class ItemView extends Component {constructor(leaf){super();this.app=leaf.app;this.contentEl=document.createElement('div');leaf.app.host.append(this.contentEl);}}
  const question=(id,{family='同族甲',type='choice',difficulty=2,...other}={})=>'---\n'+JSON.stringify({id,title:id==='A'?'卷内原题标题':'候选 '+id,subject:'高中数学',question_type:type,difficulty,role:id==='A'?'例题':'训练',family_id:family,...other})+'\n---\n'+id+' 合成题干 $1+1=?{2}$。';
  async function fixture({mode='none',locked=false,filters={kind:'question',query:''},extra=0,previewDeferred=false,open=true}={}) {
    const host=document.createElement('section');host.style.cssText='width:1200px;height:860px;';document.body.append(host);
    const nodes=new Map(),listeners=new Set(),writes=[],owners=[],renderCalls=[],pending=[];
    const trigger=(event,...args)=>{for(const row of [...listeners])if(row.event===event)row.fn(...args);};
    const folder=path=>{if(nodes.has(path))return nodes.get(path);const parent=path.includes('/')?folder(path.slice(0,path.lastIndexOf('/'))):null,node={path,name:path.split('/').pop(),children:[]};nodes.set(path,node);parent?.children.push(node);return node;};
    const file=(path,content)=>{const parent=folder(path.slice(0,path.lastIndexOf('/'))),name=path.split('/').pop(),node={path,name,basename:name.replace(/\.[^.]+$/,''),extension:name.split('.').pop(),content,parent};nodes.set(path,node);parent.children.push(node);trigger('create',node);return node;};
    file('题库/A.md',question('A'));let stored={assemblySettings:{questionRoots:['题库'],knowledgeRoots:[],recursive:true}};
    const app={host,workspace:{requestSaveLayout(){}}};app.vault={getAbstractFileByPath:path=>nodes.get(path)||null,getMarkdownFiles:()=>[...nodes.values()].filter(n=>n.extension==='md'),
      on:(event,fn)=>{const row={event,fn};listeners.add(row);return row;},offref:row=>listeners.delete(row),read:async node=>node.content,
      createFolder:async path=>{if(nodes.has(path))throw Error('exists');writes.push(path);return folder(path);},create:async(path,text)=>{if(nodes.has(path))throw Error('exists');writes.push(path);return file(path,text);},modify:async(node,text)=>{writes.push(node.path);node.content=text;trigger('modify',node);}};
    const plugin={app,loadData:async()=>stored,saveData:async value=>{stored=value;},addChild(owner){owners.push(owner);owner.load();},removeChild(owner){owner.unload();}};
    const service=createService(plugin,{core,blueprintEngine,familyEngine,parseYaml:JSON.parse}),base=core.addSection(core.createPlan('原讲义'),'原分区');let index=await service.scan(),plan,run,paths=[];
    if(mode!=='none'){
      const blueprint={schemaVersion:1,blueprintId:'ui-family',revision:1,title:'原选择配额',rows:[{rowId:'R',label:'选择题',count:1,filters:{questionType:['choice']}}],constraints:{uniqueQuestion:true,maxPerFamily:1}};
      let candidate=await service.generateBlueprintCandidate({plan:base,blueprint,seed:'ui-family'});if(locked)candidate=service.updateBlueprintLocks(candidate,candidate.allocation.assignments.map(clone));
      const applied=await service.applyBlueprintCandidate(base,candidate);plan=applied.plan;run=applied.run;
      if(mode!=='pending'){
        const planPath=await service.savePlan(plan);paths.push(await service.saveBlueprintRun(run,{planPath}));
        if(mode==='multiple')paths.push(await service.saveBlueprintRun(run,{planPath}));
      }
    }else plan=core.addItem(base,index.items[0]);
    file('题库/B.md',question('B'));file('题库/C.md',question('C',{type:'fill_blank',difficulty:4}));file('题库/D.md',question('D',{family:'另一族'}));
    for(let i=0;i<extra;i++)file('题库/X'+i+'.md',question('X'+i));index=await service.scan();
    const view={plan,settings:clone(stored.assemblySettings),filters:clone(filters),index,closed:false,actionBusy:false,scanBusy:false,
      pendingBlueprintRun:mode==='pending'?run:null,populateFilters(){},renderTree(){},setPlan(value,_label,run){this.plan=value;this.pendingBlueprintRun=run;this.dirty=true;},setStatus(text){this.status=text;}};
    const calls={list:[],load:[],prepare:[],apply:[]},control={listGate:null,prepareGate:null,applyGate:null,applyResultReady:false},original={};
    for(const [key,method]of [['list','listMatchingBlueprintRuns'],['load','loadBlueprintRun'],['prepare','prepareFamilyReplacement'],['apply','applyFamilyReplacement']]){
      original[key]=service[method].bind(service);service[method]=async(...args)=>{
        calls[key].push(args);if(key==='list'&&control.listGate)await control.listGate.promise;if(key==='prepare'&&control.prepareGate)await control.prepareGate.promise;
        const result=await original[key](...args);if(key==='apply'){control.applyResultReady=true;if(control.applyGate)await control.applyGate.promise;}return result;
      };
    }
    const renderMarkdown=(md,node,path,owner,signal)=>{const gate=deferred();renderCalls.push({md,node,path,owner,signal});pending.push(gate);if(!previewDeferred)gate.resolve();return gate.promise.then(()=>{if(!signal?.aborted)node.textContent=md;});};
    const Type=createModal({Modal,Component,core,service,renderMarkdown}),entryId=plan.entries.find(e=>e.kind==='question').entryId,modal=new Type(app,plugin,view,entryId);view.familyModal=modal;
    const f={host,nodes,file,app,plugin,service,index,view,entryId,modal,run,paths,calls,control,owners,renderCalls,listeners,writes,renderMarkdown,
      close(){if(!modal.closed)modal.close();},finish(){for(const gate of pending)gate.resolve();for(const key of ['listGate','prepareGate','applyGate'])control[key]?.resolve();},unload(){for(const owner of [...owners])owner.unload();}};
    fixtures.push(f);if(open)await modal.open();return f;
  }
  const cards=f=>[...f.modal.results.querySelectorAll('.mwb-family-candidate')];
  const chooseCard=(f,id)=>cards(f).find(card=>card.dataset.candidateKey==='id:'+id);
  const refresh=async f=>{button(f.modal.contentEl,'刷新候选').click();await until(()=>!f.modal.busy&&f.modal.candidate,'candidate refresh did not complete');};

  await check('no matching sidecar uses same family and current filters with actual service wrappers',async()=>{
    const f=await fixture(),before=clone(f.view.plan),wrapper=f.modal.candidate;
    ok(f.modal.runSelect.value==='legacy'&&f.modal.runSelect.disabled,'legacy path is not explicit');ok(f.calls.load.length===0&&f.calls.prepare[0][0].run===undefined,'legacy path fabricated a run');
    eq(cards(f).map(card=>card.dataset.candidateKey),['id:B','id:C'],'wrong same-family candidates');
    ok(f.modal.results.textContent.includes('不推断历史配额'),'legacy boundary not explained');
    button(chooseCard(f,'B'),'选用此题').click();await until(()=>f.modal.closed,'ordinary replacement did not finish');
    ok(f.calls.apply[0][1]===wrapper,'UI cloned the WeakMap-issued wrapper');const expected=clone(before),item=f.view.index.items.find(i=>i.id==='B');
    Object.assign(expected.entries[1],{sourceId:item.id,sourcePath:item.path,sourceFingerprint:item.fingerprint});eq(f.view.plan,expected,'replacement changed position/title/role or other plan data');
    ok(!f.view.pendingBlueprintRun&&f.view.dirty,'ordinary replacement fabricated a run or lost dirty state');
  });

  await check('one exact saved run is selected automatically and its row constraints remain active',async()=>{
    const f=await fixture({mode:'single'});ok(f.modal.runSelect.value===f.paths[0]&&f.calls.load.length===1,'unique run not loaded automatically');
    eq(cards(f).map(card=>card.dataset.candidateKey),['id:B'],'saved choice row was relaxed');
    ok(f.modal.run.runId===f.run.runId&&f.modal.results.textContent.includes('保留原配额行条件'),'loaded run not retained');
    const old=clone(f.run);await f.modal.apply('id:B');ok(f.modal.closed&&f.view.pendingBlueprintRun.runId!==old.runId,'run replacement not queued as a new immutable run');
    eq(f.run,old,'old run mutated');ok(f.view.pendingBlueprintRun.assignments[0].sourceId==='B','new run binding is wrong');
  });

  await check('multiple exact records require explicit selection before any preparation',async()=>{
    const f=await fixture({mode:'multiple'});ok(f.modal.runSelect.value===''&&!f.modal.candidate&&f.calls.prepare.length===0,'ambiguous run was silently selected');
    await f.modal.prepare();ok(f.calls.prepare.length===0&&f.modal.statusEl.classList.contains('is-error'),'missing selection fell back to legacy');
    change(f.modal.runSelect,f.paths[1]);await refresh(f);ok(f.calls.load.at(-1)[0]===f.paths[1]&&f.modal.run.runId===f.run.runId,'explicit record choice was not used');
    eq(cards(f).map(card=>card.dataset.candidateKey),['id:B'],'selected row constraints were omitted');
  });

  await check('pending run takes precedence over persisted lookup and locked replacement requires explicit unlock',async()=>{
    const f=await fixture({mode:'pending',locked:true}),old=clone(f.run);ok(f.calls.list.length===0&&f.calls.load.length===0,'pending record still triggered persisted selection');
    ok(f.modal.runSelect.value==='pending'&&f.modal.runSelect.disabled&&f.modal.run===f.run,'pending identity not retained');
    ok(f.modal.candidate.status==='conflict'&&cards(f).length===0&&!f.modal.unlockInput.checked,'locked candidate was offered or implicitly unlocked');
    f.modal.unlockInput.click();await pause();ok(!f.modal.candidate,'unlock choice did not invalidate old candidates');await refresh(f);
    ok(f.calls.prepare.at(-1)[0].unlock===true&&cards(f).length===1,'explicit unlock did not reprepare under row constraints');eq(f.run,old,'checking unlock mutated old run');
    await f.modal.apply('id:B');ok(f.view.pendingBlueprintRun.runId!==old.runId&&!f.view.pendingBlueprintRun.locks.length,'new pending run lost explicit unlock');eq(f.run,old,'replacement rewrote old pending record');
  });

  await check('turning off current filters still preserves known quota filters and no-candidate state cannot apply',async()=>{
    const f=await fixture({mode:'single',filters:{kind:'question',questionType:'fill_blank',query:''}});
    ok(f.modal.candidate.status==='ready'&&!cards(f).length&&f.modal.statusEl.textContent.includes('没有满足'),'empty intersection was hidden or relaxed');
    ok(!button(f.modal.results,'选用此题'),'zero matches offered an apply control');
    f.modal.useFiltersInput.click();await pause();await refresh(f);eq(cards(f).map(card=>card.dataset.candidateKey),['id:B'],'disabling current filters also removed original row filter');
    eq(f.calls.prepare.at(-1)[0].filters,{kind:'question'},'current UI filter opt-out not reflected in request');
  });

  await check('a corrupted selected record fails explicitly and never falls back to an unconstrained candidate',async()=>{
    const f=await fixture({mode:'multiple'});f.nodes.get(f.paths[0]).content='{"schemaVersion":99}';change(f.modal.runSelect,f.paths[0]);await f.modal.prepare();
    ok(!f.modal.candidate&&!cards(f).length&&f.calls.prepare.length===0&&f.modal.statusEl.classList.contains('is-error'),'invalid selected record fell back or failed silently');
    ok(f.view.plan.entries[1].sourceId==='A','bad record changed the plan');
  });

  await check('plan, settings, filters and pending-record changes during apply prevent late publication atomically',async()=>{
    for(const mutation of ['plan','settings','filters','pending']){
      const f=await fixture({mode:'single'});f.control.applyGate=deferred();const work=f.modal.apply('id:B');await until(()=>f.control.applyResultReady,'actual service apply did not complete');
      if(mutation==='plan')f.view.plan=core.addSection(f.view.plan,'并发修改');else if(mutation==='settings')f.view.settings={...f.view.settings,recursive:false};else if(mutation==='filters')f.view.filters={...f.view.filters,query:'不同条件'};else f.view.pendingBlueprintRun={runId:'newer-pending'};
      const before=clone(f.view.plan),pending=f.view.pendingBlueprintRun;ok(!f.calls.apply[0][3].isCurrent(),'concurrent context remains current');
      f.control.applyGate.resolve();await work;eq(f.view.plan,before,'late result overwrote concurrent plan');ok(f.view.pendingBlueprintRun===pending&&!f.modal.closed&&f.modal.statusEl.classList.contains('is-error'),'late result overwrote pending or falsely closed');
    }
  });

  await check('close and plugin unload abort preparation and release preview ownership without late work',async()=>{
    const f=await fixture({open:false});f.control.prepareGate=deferred();const opening=f.modal.open();await until(()=>f.calls.prepare.length===1,'initial prepare not started');f.modal.close();
    ok(f.calls.prepare[0][1].signal.aborted,'closing did not abort preparation');f.control.prepareGate.resolve();await opening;ok(!f.modal.candidate&&!f.modal.contentEl.childElementCount&&!f.view.familyModal,'late preparation revived modal');ok(f.listeners.size===0,'cancel leaked service source listeners');
    const g=await fixture({extra:4,previewDeferred:true});ok(g.renderCalls.length===2,'preview queue was not bounded');const old=g.renderCalls.slice();g.unload();g.finish();await pause();
    ok(g.modal.closed&&old.every(call=>call.signal.aborted&&!call.owner.loaded)&&g.owners.every(owner=>!owner.loaded),'unload did not release component/preview lifetimes');
    ok(g.renderCalls.length===2&&!g.modal.candidate&&!g.view.familyModal,'unload restarted queued previews or retained candidate');
  });

  await check('preview uses original source paths and card actions use candidate identity independently of index UI keys',async()=>{
    const f=await fixture();ok(f.renderCalls.length===2&&f.renderCalls.every(call=>call.path.startsWith('题库/')&&!call.md.startsWith('---')),'preview source context/frontmatter boundary incorrect');
    const wrapper=f.modal.candidate,original=wrapper.index.items.find(item=>item.id==='B');original.key='path:'+original.path;f.modal.renderCandidates();
    ok(chooseCard(f,'B'),'candidate card depended on a presentation index key');await f.modal.apply('id:B');ok(f.modal.closed&&f.view.plan.entries[1].sourceId==='B','candidate identity not forwarded to actual service');
  });

  await check('actual AssemblyView exposes family filters, family navigation and per-entry replacement without changing plan schema',async()=>{
    const f=await fixture({open:false});f.modal.close();const opened=[];
    const Type=createView({ItemView,Component,Notice:class{},core,service:f.service,renderMarkdown:f.renderMarkdown,openFamily:(view,entryId)=>opened.push({view,entryId})});
    const view=new Type({app:f.app},f.plugin);f.realView=view;await view.onOpen();
    ok(view.filterSelects.familyId&&!view.filterSelects.familyState,'family id and status should share one control');
    const option=[...view.filterSelects.familyId.options].find(option=>option.value==='id:同族甲');ok(option&&option.textContent.includes('3 题'),'family filter group count incorrect');
    const card=[...view.results.querySelectorAll('.mwb-assembly-result')].find(card=>card.dataset.sourcePath==='题库/A.md');button(card,'查看题族').click();await pause();
    ok(view.filters.familyId==='同族甲'&&view.filterSelects.familyId.value===option.value&&view.filters.kind==='question'&&view.results.querySelectorAll('.mwb-assembly-result').length===3,'family navigation did not filter actual cards or synchronize the dropdown');
    const restored=clone(view.getState());const Type2=createView({ItemView,Component,Notice:class{},core,service:f.service,renderMarkdown:f.renderMarkdown});const other=new Type2({app:f.app},f.plugin);await other.setState(restored,{});ok(other.filters.familyId==='同族甲','family filter did not round-trip workspace state');
    view.setPlan(clone(f.view.plan));view.switchWorkspaceMode('arrangement');const action=view.contentEl.querySelector('[data-arrangement-action="family"]')||button(view.contentEl,'同族换题');ok(action,'entry replacement action absent');action.click();await pause();
    ok(opened.length===1&&opened[0].view===view&&opened[0].entryId===f.entryId,'replacement entry callback used wrong identity');
    eq(Object.keys(view.plan).sort(),['course','entries','output','schemaVersion','title'],'family UI extended plan v3');await view.onClose();await other.onClose();
  });

  const questionCards=view=>[...view.results.querySelectorAll('.mwb-assembly-result')];
  const activeFilters=view=>Object.fromEntries(Object.entries(view.filters).filter(([key,value])=>key!=='subject'&&(key==='kind'||key==='query'||value!=='')));
  const familyButton=(view,path)=>button(questionCards(view).find(card=>card.dataset.sourcePath===path),'查看题族');
  async function openNavigationView(f,extra={}) {
    f.modal.close();const Type=createView({ItemView,Component,Notice:class{},core,service:f.service,renderMarkdown:f.renderMarkdown,...extra});
    const view=new Type({app:f.app},f.plugin),close=f.close;f.realView=view;
    f.close=async()=>{if(!view.closed)await view.onClose();await close();};
    await view.onOpen();view.setPlan(clone(f.view.plan));return view;
  }
  const navigationSnapshot=f=>({plan:clone(f.realView.plan),writes:[...f.writes],sources:[...f.nodes.values()].filter(node=>node.extension==='md').map(node=>[node.path,node.content])});
  const assertNoNavigationWrite=(f,before)=>eq(navigationSnapshot(f),before,'family navigation changed the plan or source notes');

  await check('three quick libraries share the question mount, retain scope and add ordinary question entries',async()=>{
    const f=await fixture({open:false});
    const cases=[['辨析库','concept_discrimination','P'],['转化库','condition_conversion','T'],['思考库','thought','S']];
    for(const [,type,id] of cases)f.file('题库/'+id+'.md',question(id,{type}));
    const view=await openNavigationView(f),paths=()=>questionCards(view).map(card=>card.dataset.sourcePath).sort();
    const pick=async label=>{button(view.tabs,label).click();await pause();eq([...view.tabs.querySelectorAll('[aria-pressed=true]')].map(b=>b.textContent),[label],'active category');};
    const root=view.categoryRootsInput.value;
    await pick('题库');eq(paths().length,7,'all original and special cards');
    change(view.filterSelects.questionType,'choice');
    for(const [label,type,id] of cases){
      await pick(label);
      eq(view.categoryRootsInput.value,root,'special library created a mount');
      ok(!view.selection&&view.filterSelects.questionType.parentElement.hidden,'stale candidates or unlocked question type');
      eq(paths(),['题库/'+id+'.md'],'scope after switch');
      view.clearBrowseFilters();
      eq(view.browseFilters().questionType,type,'clear must preserve scope');
      eq(view.getState().contentCategory,type,'category missing from workspace');
      view.selectionCount='1';view.drawSelection();
      eq(view.selection?.items.map(item=>item.id),[id],'selection outside scope');
    }
    const saved=clone(view.getState());
    await pick('知识点');await pick('题库');eq(paths().length,7,'forced type leaked back');
    await view.setState(saved,{});await pause();
    eq(view.activeLibrary(),'thought','workspace scope lost');
    eq(paths(),['题库/S.md'],'workspace results lost');
    view.switchSubject('初中数学');eq(paths(),[],'empty library leaked other items');
    eq(view.filters.questionType,'thought','empty scope reset');
    view.switchSubject('高中数学');
    for(const [label,,id] of cases){
      await pick(label);
      questionCards(view)[0].querySelector('.mwb-assembly-add').click();await pause();
      ok(view.plan.entries.some(e=>e.sourceId===id&&e.kind==='question'),'wrong entry kind for '+id);
    }
    await pick('题库');eq(paths().length,7,'regular bank is incomplete');
    eq(view.plan.entries.filter(e=>['P','T','S'].includes(e.sourceId)).length,3,'switch lost entries');
    eq(f.writes,[],'selection must not write notes');
  });

  await check('quick libraries reset stale exam filters and combine exact exam rows with legacy citations',async()=>{
    const f=await fixture({open:false}),cases=[['辨析库','concept_discrimination','P'],['转化库','condition_conversion','T'],['思考库','thought','S']];
    const final={exam_type:'期末考试',title:'市统考'},national={exam_type:'高考真题',title:'全国卷'};
    for(const [,type,prefix] of cases){
      const put=(suffix,source,exam_sources,chapter='函数')=>{
        const id=prefix+suffix;
        f.file('题库/'+id+'.md',question(id,{type,source,exam_sources,chapter,family:'交叉题族'}));
      };
      put('1','甲卷',[final,national]);
      put('2','乙卷',[final]);
      put('3','甲卷',[national]);
      put('4','甲卷',[{...final,relation:'改编'}]);
      put('5','甲卷',[final],'数列');
    }
    const view=await openNavigationView(f),before=navigationSnapshot(f);
    const ids=()=>questionCards(view).map(row=>row.dataset.sourcePath.slice(3,-3)).sort();
    const select=(key,value)=>{change(view.filterSelects[key],value);eq(view.filterSelects[key].value,value,'missing '+key+' option');};
    view.switchSubject('高中数学');
    view.searchInput.value='合成题干';view.commitSearch();
    select('chapter','函数');select('examType','高考真题');select('source','甲卷');
    eq(ids(),['P1','P3','S1','S3','T1','T3'],'ordinary bank exam match');
    for(const [label,type,prefix] of cases){
      button(view.tabs,label).click();await pause();
      eq([view.filters.subject,view.filters.chapter,view.filters.query,view.filters.questionType],
        ['高中数学','函数','合成题干',type],'lost teaching scope on entering '+label);
      ok(!view.filters.examType&&!view.filters.source&&!view.filterSelects.examType.parentElement.hidden,'stale exam or hidden selector');
      eq(ids(),['1','2','3','4'].map(n=>prefix+n),'library, chapter or source leaked');
      select('examType','期末考试');
      eq(ids(),[prefix+'1',prefix+'2'],'typed exam must include multi-source cards and exclude adaptations');
      select('source','甲卷');
      eq(ids(),[prefix+'1'],'legacy text and structured exam must intersect');
      view.selectionCount='3';view.drawSelection();
      eq(view.selection?.items.map(item=>item.id),[prefix+'1'],'draw does not match combined filters');
    }
    const saved=clone(view.getState());
    familyButton(view,'题库/S1.md').click();await pause();
    ok(!view.filters.examType&&!view.filters.source&&view.activeLibrary()==='question'&&ids().length===15,'family navigation retained a hidden predicate');
    if(typeof view.returnToResults==='function'){
      button(view.results,'返回上次结果').click();
      await until(()=>view.activeLibrary()==='thought'&&ids().join()==='S1','Mac family return did not restore the library and both source filters');
    }
    button(view.tabs,'知识点').click();await pause();
    await view.setState(saved,{});await pause();
    eq([view.activeLibrary(),view.filterSelects.examType.value,view.filterSelects.source.value,ids()],
      ['thought','期末考试','甲卷',['S1']],'workspace restore lost library or source controls');
    view.activeFilters.querySelector('[data-filter-key="examType"]').click();await pause();
    eq(ids(),['S1','S3','S4'],'removing exam chip also removed the citation filter');
    select('examType','高考真题');view.clearBrowseFilters();
    eq(ids(),['S1','S2','S3','S4','S5'],'clear should keep only subject and library');
    ok(!view.filters.examType&&!view.filters.source&&view.filters.questionType==='thought','clear lost library or retained hidden sources');
    assertNoNavigationWrite(f,before);
  });

  await check('one family selector distinguishes statuses, reserved-looking family IDs and secondary families',async()=>{
    const f=await fixture({open:false});
    f.file('题库/E.md',question('E',{family:null}));
    f.file('题库/F.md',question('F',{family:42}));
    f.file('题库/G.md',question('G',{family:'state:invalid',related_family_ids:['FAM-0101-01']}));
    const view=await openNavigationView(f),before=navigationSnapshot(f),select=view.filterSelects.familyId;
    const groups=[...select.querySelectorAll('optgroup')];eq(groups.map(group=>group.label),['归族状态','具体题族'],'family groups');
    for(const [option,field,value,expected] of [
      ['state:classified','familyState','classified',['A','B','C','D','G']],
      ['state:unclassified','familyState','unclassified',['E']],
      ['state:invalid','familyState','invalid',['F']],
      ['id:state:invalid','familyId','state:invalid',['G']],
      ['id:FAM-0101-01','familyId','FAM-0101-01',['G']],
    ]){
      change(select,option);
      eq(activeFilters(view),{kind:'question',query:'',[field]:value},'stale or misparsed family filter for '+option);
      eq(questionCards(view).map(card=>card.dataset.sourcePath),expected.map(id=>'题库/'+id+'.md'),'membership for '+option);
      const chips=[...view.activeFilters.querySelectorAll('button')];
      ok(chips.length===1&&chips[0].textContent.includes(select.selectedOptions[0].textContent),'family chip differs from selected option');
    }
    change(select,'');ok(questionCards(view).length===7,'unrestricted selector did not clear the family');
    assertNoNavigationWrite(f,before);
  });

  await check('restored family and status conditions keep old intersections until explicitly changed',async()=>{
    const f=await fixture({open:false}),view=await openNavigationView(f),before=navigationSnapshot(f);
    const restore=async filters=>view.setState({...view.getState(),filters:{kind:'question',query:'',...filters}},{});
    await restore({familyId:'同族甲',familyState:'classified'});
    eq(activeFilters(view),{kind:'question',query:'',familyId:'同族甲'},'implied classified state survived');
    ok(view.filterSelects.familyId.value==='id:同族甲'&&questionCards(view).length===3,'restored concrete family');
    await restore({familyId:'同族甲',familyState:'unclassified'});
    ok(questionCards(view).length===0&&view.filterSelects.familyId.selectedOptions[0].textContent.includes('无匹配'),'conflicting legacy layout was broadened or hidden');
    const staleChip=view.activeFilters.querySelector('button');
    ok(view.activeFilters.childElementCount===1&&staleChip.textContent.includes('未归族'),'contradictory layout did not explain both conditions');
    staleChip.click();await pause();
    eq(activeFilters(view),{kind:'question',query:''},'clearing the legacy chip left a hidden predicate');
    await restore({familyId:'已移出的题族'});
    ok(view.filterSelects.familyId.selectedOptions[0].textContent.includes('0 题')&&questionCards(view).length===0,'missing family lost its identity');
    await restore({familyState:'classified'});
    await view.setState(view.getState(),{});
    ok(view.filterSelects.familyId.value==='state:classified'&&questionCards(view).length===4&&!view.filters.familyId,'restoring a status retained stale family id');
    assertNoNavigationWrite(f,before);
  });

  await check('undoing an explicitly unlocked replacement restores the pending allocation and its exact locks',async()=>{
    const f=await fixture({mode:'pending',locked:true,open:false}),view=await openNavigationView(f);
    view.pendingBlueprintRun=f.run;await view.setState(view.getState(),{});
    ok(view.pendingBlueprintRun===f.run,'same-view layout refresh lost pending allocation');
    const before=clone(view.plan),runBefore=clone(f.run),writes=[...f.writes];
    view.switchWorkspaceMode('arrangement');
    const step=view.undoStep,row=view.arrangementList.querySelector('[data-entry-id="'+f.entryId+'"]');
    await view.applyEntryContent(f.entryId,{score:null,fragmentRef:null},row);
    ok(view.statusEl.textContent.includes('没有变化')&&view.undoStep===step&&view.pendingBlueprintRun===f.run,'unchanged score generated a new allocation or replaced undo');
    const Type=createModal({Modal,Component,core,service:f.service,renderMarkdown:f.renderMarkdown});
    const modal=new Type(f.app,f.plugin,view,f.entryId);view.familyModal=modal;await modal.open();
    view.undoButton.click();await pause();eq(view.plan,before,'workspace undo changed a draft behind a live modal');
    modal.unlockInput.click();await pause();button(modal.contentEl,'刷新候选').click();
    await until(()=>!modal.busy&&modal.candidate,'explicit unlock did not prepare');
    await modal.apply('id:B');ok(view.plan.entries[1].sourceId==='B'&&!view.pendingBlueprintRun.locks.length,'replacement failed');
    view.undoButton.click();await pause();eq(view.plan,before,'undo did not restore replaced source and position');
    ok(view.dirty&&view.pendingBlueprintRun===f.run,'undo lost pending record identity or prior dirty state');
    eq(view.pendingBlueprintRun,runBefore,'lock or assignment changed');eq(f.writes,writes,'undo wrote a plan or quota file');
  });

  await check('view-family click presents a focused family overview and re-enters an already selected family',async()=>{
    const f=await fixture({open:false}),view=await openNavigationView(f),before=navigationSnapshot(f);
    view.filters={kind:'question',query:'A',subject:'高中数学'};view.searchInput.value='A';view.populateFilters();view.renderResults();
    familyButton(view,'题库/A.md').click();await pause();
    const overview=view.results.querySelector('.mwb-assembly-family-overview'),heading=overview?.querySelector('.mwb-assembly-family-title');
    ok(heading&&heading.textContent==='题族：同族甲','view-family click did not show the family destination');
    eq(activeFilters(view),{kind:'question',query:'',familyId:'同族甲'},'family navigation retained old content filters');
    ok(view.filters.subject==='高中数学','family navigation left the selected subject');
    ok(questionCards(view).length===3&&document.activeElement===heading,'family overview did not receive focus or show all three members');
    ok(typeof view.showFamily==='function'&&typeof view.navigateQuestionResults==='function','family navigation is not routed through the shared navigation methods');
    const sameFamilyButton=familyButton(view,'题库/A.md'),source=view.index.items.find(item=>item.id==='A');
    await view.showItem(source,'results');view.resultsDisclosure.open=false;
    view.workspaceAnchors.library={path:source.path,kind:'question',top:300};view.workspaceScroll.library=300;
    view.switchPane('filters');
    sameFamilyButton.click();await pause();
    const nextHeading=view.results.querySelector('.mwb-assembly-family-title');
    ok(view.workspaceMode==='library'&&view.activePane==='library','same-family click did not return to the selection pane');
    ok(!view.center.classList.contains('is-previewing')&&!view.selectedItem&&!view.previewReturn,'old preview still hides the family list');
    ok(view.resultsDisclosure.open&&document.activeElement===nextHeading,'same-family click did not expand and focus the destination');
    ok(view.workspaceAnchors.library===null,'old reading anchor survived family navigation');
    assertNoNavigationWrite(f,before);
  });

  for(const usageState of ['ready','error','loading'])await check('view-family clears P2 usage filtering in '+usageState+' state before showing the complete family',async()=>{
    const f=await fixture({open:false}),usageCalls=[];
    const usageService={loadUsage:async()=>({events:[]}),summarizeUsage:()=>[],filterUsage(items,ledger,options){usageCalls.push(options.mode);return options.mode==='all'?items:items.filter(item=>item.id==='A');}};
    const view=await openNavigationView(f,{usageService}),before=navigationSnapshot(f);
    view.usageFilter={classId:'C1',courseId:'M1',mode:'unused',days:30};view.usageState='ready';view.usageLedger={events:[]};view.renderResults();
    ok(questionCards(view).length===1,'usage seam did not limit the initial visible cards');
    const target=familyButton(view,'题库/A.md');
    view.usageState=usageState;view.usageError='合成读取错误';if(usageState!=='ready')view.usageLedger=null;
    const generation=view.usageGeneration;target.click();await pause();
    ok(view.usageFilter.mode==='all'&&view.usageGeneration>generation,'view-family did not cancel the old usage condition');
    ok(questionCards(view).length===3,'usage '+usageState+' state still hides members of the family');
    ok(view.results.querySelector('.mwb-assembly-family-title')?.textContent==='题族：同族甲','usage state prevented family destination rendering');
    ok(!view.results.textContent.includes('使用记录待核对'),'family destination is blocked by an irrelevant usage ledger');
    assertNoNavigationWrite(f,before);
  });

  await check('single-member family explains the empty alternatives and return-all restores all four questions',async()=>{
    const f=await fixture({open:false}),view=await openNavigationView(f),before=navigationSnapshot(f);
    familyButton(view,'题库/D.md').click();await pause();
    const overview=view.results.querySelector('.mwb-assembly-family-overview');
    ok(overview?.querySelector('.mwb-assembly-family-title')?.textContent==='题族：另一族','singleton family destination missing');
    ok(overview.textContent.includes('当前仅收录这一题，暂无其他同族题。'),'singleton family looks like a non-working button');
    ok(questionCards(view).length===1&&questionCards(view)[0].dataset.sourcePath==='题库/D.md','singleton lookup removed its own source');
    const back=button(overview,'返回全部题目');ok(back,'family overview has no return path');back.click();await pause();
    eq(activeFilters(view),{kind:'question',query:''},'return-all retained a family or content filter');
    ok(view.filters.subject==='高中数学','return-all left the selected subject');
    ok(questionCards(view).length===4&&!view.results.querySelector('.mwb-assembly-family-overview'),'return-all did not restore the complete question list');
    ok(view.workspaceMode==='library'&&view.activePane==='library'&&view.resultsDisclosure.open,'return-all did not make the destination visible');
    assertNoNavigationWrite(f,before);
  });
  await check('subject navigation scopes family counts and knowledge, retaining shared chapter and label filters',async()=>{
    const f=await fixture({open:false});
    const common={chapter:'共同章节',section:'相同小节',family:'同族甲'};
    f.file('题库/初.md',question('初',{...common,subject:'初中数学',knowledge_nodes:['共用标签','初中标签','[[知识/初级/同名页]]']}));
    f.file('题库/高.md',question('高',{...common,subject:'高中数学',knowledge_nodes:['共用标签','高中标签','[[知识/高级/同名页]]']}));
    for (const [stage,subject,id] of [['初级','初中数学','K-J'],['高级','高中数学','K-H']]) {
      const fields={id,subject,title:'同名页',knowledge_nodes:[stage+'知识']};
      f.file('知识/'+stage+'/同名页.md','---\n'+JSON.stringify(fields)+'\n---\n'+stage);
    }
    await f.service.saveSettings({...await f.service.loadSettings(),knowledgeRoots:['知识']});
    const view=await openNavigationView(f),before=navigationSnapshot(f);
    const switchTo=async subject=>{button(view.subjectButtons,subject).click();await pause();ok(view.filters.subject===subject,'subject switch did not take effect');};
    const hasOption=(select,value)=>[...select.options].some(option=>option.value===value);
    const memberCount=()=>[...view.filterSelects.familyId.options].find(option=>option.value==='id:同族甲')?.textContent;
    const verify=async(stage,other,count)=>{
      ok(view.tree.querySelectorAll('.mwb-assembly-tree-row').length===1&&button(view.tree,'同名页'),'knowledge tree lost the subject’s note');
      button(view.tree,'同名页').click();await pause();
      eq(view.selectedItem?.path,'知识/'+stage+'级/同名页.md','preview opened the other subject’s note');
      button(view.preview,'收起预览').click();await pause();
      ok(memberCount()?.includes(count+' 题'),'stale subject family count');
      ok(hasOption(view.filterSelects.knowledge,stage+'中标签')&&!hasOption(view.filterSelects.knowledge,other+'中标签'),'knowledge options crossed subjects');
    };
    await switchTo('高中数学');await verify('高','初',4);
    change(view.filterSelects.chapter,common.chapter);change(view.filterSelects.section,common.section);change(view.filterSelects.knowledge,'共用标签');
    await switchTo('初中数学');await verify('初','高',1);
    ok(view.filters.chapter===common.chapter&&view.filters.section===common.section&&view.filters.knowledge==='共用标签','switch dropped common scope');
    button(view.tree,'关联题').click();await pause();
    ok(view.filters.subject==='初中数学'&&view.filters.knowledge==='id:K-J','knowledge navigation left subject or selected another identically named note');
    await switchTo('高中数学');await verify('高','初',4);
    ok(!view.filters.knowledge,'previous subject’s concrete note survived');
    familyButton(view,'题库/高.md').click();await pause();
    ok(questionCards(view).length===4&&view.results.querySelector('.mwb-assembly-family-overview').textContent.includes('已收录 4 道题'),'family overview included another subject');
    await switchTo('初中数学');
    ok(view.filters.familyId==='同族甲'&&questionCards(view).length===1,'shared family selector lost its new subject membership');
    assertNoNavigationWrite(f,before);
  });
  await check('knowledge directory follows the selected chapter and section without reopening folders',async()=>{
    const f=await fixture({open:false});
    const writeQuestion=(id,chapter,section,knowledge,extra={})=>f.file('题库/'+id+'.md',
      question(id,{chapter,section,knowledge_nodes:knowledge,...extra}));
    const writeNote=(folder,title,chapter,fields={})=>f.file(folder+'/'+title+'.md',
      '---\n'+JSON.stringify({id:title,title,chapter,...fields})+'\n---\n正文：'+title);
    writeNote('知识/条目','集合表示','集合',{knowledge_nodes:['公共标签']});
    writeNote('知识/条目','并集','集合');
    writeNote('知识/条目','表示补记','集合',{section:'表示'});
    writeNote('知识/条目','函数图象','函数',{knowledge_nodes:['公共标签']});
    writeNote('方法','作图法','函数');
    writeQuestion('集合甲','集合','表示',['公共标签']);
    writeQuestion('集合乙','集合','运算',['[[并集]]'],{related_section_names:['综合']});
    writeQuestion('空小节','集合','自测',[]);
    writeQuestion('函数甲','函数','表示',['[[函数图象]]']);
    await f.service.saveSettings({subjectRoots:{'高中数学':{questionRoots:['题库'],knowledgeRoots:['知识'],methodRoots:['方法']}}});
    const view=await openNavigationView(f);
    const names=()=>[...view.tree.querySelectorAll('.mwb-assembly-tree-item')].map(node=>node.textContent).sort();
    const expectFlat=(expected,context)=>{
      eq(names(),expected.slice().sort(),context);
      ok(!view.tree.querySelector('details .mwb-assembly-tree-item'),context+' still needs another folder selection');
    };
    const expectAll=()=>{
      eq(names(),['集合表示','表示补记','并集','函数图象'].sort(),'unrestricted knowledge directory');
      ok(view.tree.querySelector('details .mwb-assembly-tree-item'),'unrestricted folder navigation was lost');
    };
    const choose=(key,value)=>change(view.filterSelects[key],value);
    const click=async(root,label)=>{const control=button(root,label);ok(control,'missing '+label);control.click();await pause();};

    expectAll();
    const chapterNotes=['集合表示','表示补记','并集'],sectionNotes=['集合表示','表示补记'];
    const noteResults=()=>questionCards(view).map(row=>row.dataset.sourcePath).sort();
    const notePaths=titles=>titles.map(title=>'知识/条目/'+title+'.md').sort();
    choose('chapter','集合');expectFlat(chapterNotes,'chapter includes its unreferenced note and excludes another chapter with a shared tag');
    choose('section','表示');expectFlat(sectionNotes,'section uses its references and explicit note metadata');
    await click(view.tabs,'知识点');
    ok(!view.filterSelects.section.parentElement.hidden&&view.filterSelects.section.value==='表示','knowledge tab lost the selected section');
    expectFlat(sectionNotes,'knowledge category did not apply the section');
    eq(noteResults(),notePaths(sectionNotes),'knowledge list differs from the filtered directory');
    choose('section','自测');expectFlat([],'knowledge category broadened an empty section');
    eq(noteResults(),[],'knowledge results broadened an empty section');
    choose('section','');expectFlat(chapterNotes,'clearing knowledge subsection lost the chapter');
    eq(noteResults(),notePaths(chapterNotes),'chapter results omitted an unreferenced note or included another chapter');
    choose('section','表示');
    await click(view.tree,'集合表示');
    ok(view.preview.textContent.includes('正文：集合表示'),'knowledge title did not preview the note body');
    await click(button(view.tree,'集合表示').closest('.mwb-assembly-tree-row'),'关联题');
    ok(view.contentCategory()==='question','related action on a knowledge note did not open the question category');
    eq(questionCards(view).map(row=>row.dataset.sourcePath),['题库/集合甲.md'],'related questions left the selected section');
    ok(view.filters.chapter==='集合'&&view.filters.section==='表示','related questions cleared their valid scope');
    choose('section','综合');expectFlat(['并集'],'secondary section on a question did not resolve its knowledge note');
    choose('section','自测');expectFlat([],'section without a knowledge note displayed unrelated notes');
    ok(view.tree.querySelector('p')?.textContent.trim(),'empty section needs a visible explanation');
    view.activeFilters.querySelector('[data-filter-key="section"]').click();await pause();
    expectFlat(chapterNotes,'removing the section filter did not restore chapter notes');
    choose('chapter','函数');choose('section','表示');expectFlat(['函数图象'],'switching chapters kept the old section’s notes');
    await click(view.tabs,'方法');
    eq(names(),['作图法'],'switching to methods retained knowledge rows');
    ok(!button(view.tree,'关联题'),'methods inherited a related-question action');
    await click(view.tabs,'题库');expectFlat(['函数图象'],'returning to questions lost the selected scope');
    await click(view.left,'清除筛选');expectAll();
  });
  await check('method notes stay separate from knowledge references, field choices and arrangement labels',async()=>{
    const f=await fixture({open:false}),subject='高中数学';
    const note=metadata=>'---\n'+JSON.stringify(metadata)+'\n---\n笔记正文';
    f.file('概念/同名.md',note({id:'K',title:'同名',source:'知识来源',knowledge_nodes:['知识标签']}));
    f.file('策略/同名.md',note({id:'M',title:'同名',source:'方法来源',knowledge_nodes:['方法标签']}));
    f.file('题库/练习.md',question('Q',{source:'试卷',knowledge_nodes:['[[同名]]']}));
    await f.service.saveSettings({subjectRoots:{[subject]:{questionRoots:['题库'],knowledgeRoots:['概念'],methodRoots:['策略']}}});
    const view=await openNavigationView(f);view.setPlan(core.createPlan());
    const category=async label=>{button(view.tabs,label).click();await pause();};
    const paths=()=>questionCards(view).map(row=>row.dataset.sourcePath);
    const options=key=>[...view.filterSelects[key].options].map(option=>option.value);
    change(view.filterSelects.source,'试卷');
    eq(view.relatedKnowledge(view.index.items.find(item=>item.id==='Q')).map(item=>item.id),['K'],'same-named method note contaminated knowledge reference');
    await category('方法');
    eq(paths(),['策略/同名.md'],'question filter hid method note or another category leaked into the results');
    ok(view.filterSelects.source.value==='' && !view.activeFilters.querySelector('[data-filter-key="source"]'),'question-only source was shown as an active method filter');
    ok(options('source').includes('方法来源') && !options('source').includes('知识来源') &&
      options('knowledge').includes('方法标签') && !options('knowledge').includes('知识标签'),'method field options leaked across categories');
    ok(view.tree.querySelector('h3').textContent==='方法目录' && !button(view.tree,'关联题'),'method note was presented as a knowledge point');
    ok(view.resultsSummary.textContent.includes('1 篇方法'),'method result total has the wrong label');
    button(questionCards(view)[0],'加入').click();await pause();
    ok(view.summaryEl.textContent.includes('1 篇方法') && !view.summaryEl.textContent.includes('篇知识'),'plan summary counted the method as knowledge');
    view.switchWorkspaceMode('arrangement');
    eq(view.arrangementList.querySelector('.mwb-assembly-arrangement-position').textContent,'方法','arrangement row lost method identity');
    view.switchWorkspaceMode('library');await category('知识点');
    eq(paths(),['概念/同名.md'],'method file appeared as knowledge');
    button(view.tree,'关联题').click();await pause();
    ok(view.contentCategory()==='question' && view.categoryRootsInput.value==='题库' && view.filters.knowledge==='id:K',
      'related questions did not update the selected category and mounted directory');
    eq(paths(),['题库/练习.md'],'knowledge navigation returned the wrong questions');
  });
  await check('desktop buttons switch bound folders without rescanning and persist edited folder lists on reopen',async()=>{
    const f=await fixture({open:false});
    const junior='初中数学',senior='高中数学';
    const juniorRoots={questionRoots:['资料/甲卷'],knowledgeRoots:['资料/甲册'],methodRoots:['资料/甲法']};
    const seniorRoots={questionRoots:['备课/乙卷'],knowledgeRoots:['备课/乙册'],methodRoots:['备课/乙法']};
    const extraRoots={questionRoots:['补编/新卷'],knowledgeRoots:['补编/新册'],methodRoots:['补编/新法']};
    for(const [roots,id,wrongSubject] of [[juniorRoots,'J',senior],[seniorRoots,'S',junior],[extraRoots,'J2',senior]]) {
      f.file(roots.questionRoots[0]+'/'+id+'.md',question(id,{subject:wrongSubject}));
      const note={id:'K-'+id,title:id+'知识'};
      f.file(roots.knowledgeRoots[0]+'/'+id+'.md','---\n'+JSON.stringify(note)+'\n---\n知识正文');
      f.file(roots.methodRoots[0]+'/'+id+'.md','---\n'+JSON.stringify({id:'M-'+id,title:id+'方法'})+'\n---\n方法正文');
    }
    await f.service.saveSettings({subjectRoots:{[junior]:juniorRoots,[senior]:seniorRoots},recursive:true});
    const calls={scan:0,browseIndex:0};
    for(const operation of Object.keys(calls)){
      const run=f.service[operation];
      f.service[operation]=(...args)=>{calls[operation]++;return run(...args);};
    }
    let view=await openNavigationView(f);
    view.setPlan(core.createPlan());
    const firstClose=f.close;
    f.close=async()=>{if(!view.closed)await view.onClose();await firstClose();};
    const click=async(root,label)=>{const control=button(root,label);ok(control,'missing '+label);control.click();await pause();};
    const switchTo=async subject=>{
      const before={...calls};await click(view.subjectButtons,subject);
      eq(calls,before,'switch triggered a source scan');
      ok(button(view.subjectButtons,subject).getAttribute('aria-pressed')==='true','new subject was not selected');
    };
    const directory=()=>view.categoryRootsInput.value;
    const questionPath=(roots,id)=>roots.questionRoots[0]+'/'+id+'.md';
    const paths=()=>questionCards(view).map(card=>card.dataset.sourcePath).sort();
    eq([...view.subjectButtons.children].map(el=>el.textContent),[junior,senior],'standard school switch had an extra scope');
    eq([...view.left.querySelectorAll('button,textarea,input,select,summary')].slice(0,5).map(el=>el.textContent),[junior,senior,'知识点','方法','题库'],'school, then category controls must precede the directory mount');
    eq(view.configDetails.querySelectorAll('textarea').length,1,'exactly one category mount is editable');
    ok(!view.configDetails.open&&view.filters.subject===senior,'initial high school context or collapsed settings lost');
    eq(directory(),seniorRoots.questionRoots[0],'senior question folder');
    eq(paths(),[questionPath(seniorRoots,'S')],'mislabelled question was not owned by its configured directory');
    questionCards(view)[0].querySelector('.mwb-assembly-add').click();await pause();
    const selected=clone(view.plan);
    ok(selected.entries.length===1&&selected.entries[0].sourceId==='S','senior question was not added before switching');
    await click(view.tabs,'方法');eq(paths(),[seniorRoots.methodRoots[0]+'/S.md'],'senior method folder');
    eq(directory(),seniorRoots.methodRoots[0],'method mount');
    await click(view.tabs,'知识点');eq(paths(),[seniorRoots.knowledgeRoots[0]+'/S.md'],'senior knowledge folder');
    await switchTo(junior);eq(paths(),[juniorRoots.knowledgeRoots[0]+'/J.md'],'junior knowledge folder');
    eq(directory(),juniorRoots.knowledgeRoots[0],'junior knowledge folder');
    eq(view.plan,selected,'switch or knowledge tab changed the selected senior question');
    await click(view.tabs,'题库');eq(paths(),[questionPath(juniorRoots,'J')],'junior question folder');
    change(view.filterSelects.questionType,'choice');await click(view.left,'清除筛选');
    ok(!view.filters.questionType&&view.filters.subject===junior,'clear filters removed school or failed to clear question type');
    view.configDetails.open=true;
    const draft=juniorRoots.questionRoots[0]+'\n'+extraRoots.questionRoots[0];
    view.categoryRootsInput.value=draft;view.categoryRootsInput.dispatchEvent(new Event('input',{bubbles:true}));
    await click(view.tabs,'方法');eq(directory(),juniorRoots.methodRoots[0],'draft leaked into method settings');
    eq(paths(),[juniorRoots.methodRoots[0]+'/J.md'],'junior method folder');
    await click(view.tabs,'题库');eq(directory(),draft,'category switch lost the draft');
    await switchTo(senior);eq(directory(),seniorRoots.questionRoots[0],'junior draft leaked into senior settings');
    await switchTo(junior);eq(directory(),draft,'switch away and back lost the directory draft');
    eq(paths(),[questionPath(juniorRoots,'J')],'unapplied directory draft changed the index');
    const priorScans=calls.browseIndex;
    view.configDetails.open=true;await click(view.configDetails,'应用目录并刷新');
    await until(()=>!view.savingRoots&&!view.scanBusy,'applying the folder edits did not finish');
    ok(calls.browseIndex===priorScans+1,'saved directories did not refresh the browse index exactly once');
    eq(paths(),[questionPath(juniorRoots,'J'),questionPath(extraRoots,'J2')].sort(),'new junior folder did not supply results');
    eq(view.plan,selected,'applying junior directories changed the senior plan entry');
    ok(core.resolvePlan(view.plan,view.index).entries.every(row=>row.status==='ok'),'the senior source stopped resolving from the junior context');
    await view.onClose();
    const freshService=createService(f.plugin,{core,blueprintEngine,familyEngine,parseYaml:JSON.parse});
    const Type=createView({ItemView,Component,Notice:class{},core,service:freshService,renderMarkdown:f.renderMarkdown});
    view=new Type({app:f.app},f.plugin);await view.onOpen();
    ok(view.filters.subject===junior,'fresh view did not remember the last selected school');
    eq(directory(),draft,'fresh service/view did not load the saved directories');
    eq(paths(),[questionPath(juniorRoots,'J'),questionPath(extraRoots,'J2')].sort(),'reopened view lost updated junior questions');
    await click(view.tabs,'知识点');eq(paths(),[juniorRoots.knowledgeRoots[0]+'/J.md'],'saving the question mount changed the knowledge mount');
    await click(view.subjectButtons,senior);
    eq(directory(),seniorRoots.knowledgeRoots[0],'saving junior roots erased the senior binding');
  });
  const output=document.createElement('pre');output.id='mwb-test-results';output.textContent=JSON.stringify(results);document.body.append(output);
}

test('family modal and AssemblyView contracts with the actual service in Chromium',async t=>{
  if(!chrome){if(process.env.CI)throw Error('Chrome is required for family UI tests');t.skip('Set CHROME_PATH');return;}
  const sources=Object.fromEntries([['fragments','assembly-fragments.cjs'],['core','assembly-core.cjs'],['blueprint','assembly-blueprint.cjs'],['family','assembly-family.cjs'],['service','assembly-service.cjs'],['ui','assembly-family-ui.cjs'],['view','assembly-view.cjs']].map(([key,file])=>[key,fs.readFileSync(path.join(root,'src',file),'utf8')]));
  const script='('+browserCases.toString()+')('+JSON.stringify(sources)+').catch(error=>{const out=document.createElement("pre");out.id="mwb-test-results";out.textContent=JSON.stringify([{name:"fixture initialization",ok:false,error:String(error.stack||error)}]);document.body.append(out);});';
  const html='<!doctype html><meta charset="utf-8"><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>';
  const server=http.createServer((request,response)=>{
    if(request.method==='POST'&&request.url==='/sha256'){let body='';request.setEncoding('utf8');request.on('data',chunk=>{body+=chunk;if(body.length>8*1024*1024)request.destroy();});request.on('end',()=>{response.setHeader('Content-Type','text/plain');response.end(crypto.createHash('sha256').update(body).digest('hex'));});}
    else{response.setHeader('Content-Type','text/html; charset=utf-8');response.end(html);}
  });
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-family-ui-'));
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+server.address().port+'/';
    const results=await runChromeDocument(chrome,null,path.join(dir,'profile'),{url});
    for(const result of results)await t.test(result.name,()=>assert.equal(result.ok,true,result.error));
  }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
