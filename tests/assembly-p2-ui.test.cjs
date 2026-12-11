'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const root=path.resolve(__dirname,'..');
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p&&fs.existsSync(p));

async function browserCases(sources,css) {
  const results=[],ok=(value,message)=>{if(!value)throw Error(message);},tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const until=async(fn,label)=>{const end=Date.now()+7000;while(!fn()&&Date.now()<end)await tick();ok(fn(),label);};
  const nodeCrypto={randomUUID:()=>crypto.randomUUID(),createHash(){let text='';return {update(value){text+=value;return this;},digest(){const xhr=new XMLHttpRequest();xhr.open('POST','/sha256',false);xhr.send(text);ok(xhr.status===200,'sha failed');return xhr.responseText;}};}};
  let fragments;
  const load=source=>{const module={exports:{}};new Function('module','require','MWB_ASSEMBLY_FRAGMENTS',source)(module,name=>{if(name==='node:crypto')return nodeCrypto;throw Error(name);},fragments);return module.exports;};
  fragments=load(sources.fragments);const core=load(sources.core),createService=load(sources.service),usageApi=load(sources.usage),createView=load(sources.view);
  const style=document.createElement('style');style.textContent=css;document.head.append(style);
  class Component {constructor(){this.children=[];}load(){}unload(){for(const c of this.children)c.unload();}addChild(c){this.children.push(c);c.load();}removeChild(c){this.children=this.children.filter(x=>x!==c);c.unload();}}
  class ItemView extends Component {constructor(leaf){super();this.app=leaf.app;this.contentEl=document.createElement('div');this.contentEl.style.cssText='height:820px;width:1200px;';document.body.append(this.contentEl);}}
  const button=(node,label)=>[...node.querySelectorAll('button')].find(b=>b.textContent===label);
  const change=(node,value)=>{node.value=String(value);node.dispatchEvent(new Event('change',{bubbles:true}));};
  async function fixture(){
    const nodes=new Map(),listeners=new Set(),writes=[];
    const emit=(event,...args)=>{for(const row of [...listeners])if(row.event===event)row.fn(...args);};
    const folder=path=>{if(nodes.has(path))return nodes.get(path);const parent=path.includes('/')?folder(path.slice(0,path.lastIndexOf('/'))):null,node={path,children:[],name:path.split('/').pop()};nodes.set(path,node);parent?.children.push(node);return node;};
    const file=(path,content)=>{const parent=folder(path.slice(0,path.lastIndexOf('/'))),name=path.split('/').pop(),node={path,name,basename:name.replace(/\.[^.]+$/,''),extension:name.split('.').pop(),content,parent};nodes.set(path,node);parent.children.push(node);emit('create',node);return node;};
    const body='<!-- mathsemble:stem -->\nSHARED\n<!-- mathsemble:end -->\n\n<!-- mathsemble:part a -->\n## 小问甲\nPROMPT_A ?{PRIVATE_A}\n<!-- mathsemble:end -->\n\n<!-- mathsemble:part b -->\n## 小问乙\nPROMPT_B\n<!-- mathsemble:end -->';
    for(const id of ['Q1','Q2','Q3'])file('题库/'+id+'.md','---\n'+JSON.stringify({id,question_type:'fill_blank',family_id:'F',subject:'初中数学'})+'\n---\n'+body);
    const app={workspace:{requestSaveLayout(){}}};app.vault={getAbstractFileByPath:path=>nodes.get(path)||null,getMarkdownFiles:()=>[...nodes.values()].filter(n=>n.extension==='md'),getFiles:()=>[...nodes.values()].filter(n=>n.extension),
      on:(event,fn)=>{const row={event,fn};listeners.add(row);return row;},offref:row=>listeners.delete(row),read:async node=>node.content,
      createFolder:async path=>folder(path),create:async(path,text)=>{if(nodes.has(path))throw Error('exists');writes.push(path);return file(path,text);},modify:async(node,text)=>{writes.push(node.path);node.content=text;emit('modify',node);}};
    let data={assemblySettings:{questionRoots:['题库'],knowledgeRoots:[],recursive:true}};
    const plugin={app,loadData:async()=>data,saveData:async value=>{data=value;}};
    const service=createService(plugin,{core,parseYaml:JSON.parse}),usage=usageApi.createUsageService({vault:app.vault,core,scanIndex:options=>service.scan(options.config,options)});
    const View=createView({ItemView,Component,Notice:class{},core,service,usageService:usage,renderMarkdown:async(md,node)=>{node.textContent=md;}}),view=new View({app},plugin);
    await view.onOpen();return {view,service,usage,nodes,writes,listeners,async close(){await view.onClose();view.contentEl.remove();}};
  }
  const check=async(name,fn)=>{let f;try{f=await fixture();await fn(f);results.push({name,ok:true});}catch(error){results.push({name,ok:false,error:String(error.stack||error)});}finally{await f?.close();}};
  await check('real entry editor selects stable part and score without rewriting sources; old plan requires Save As',async f=>{
    const before=f.nodes.get('题库/Q1.md').content;f.view.add(f.view.index.items[0]);
    await f.view.saveCurrentPlan();const oldPath=f.view.planPath,oldText=f.nodes.get(oldPath).content;
    f.view.switchWorkspaceMode('arrangement');let row=f.view.arrangementList.querySelector('[data-entry-id]');row.querySelector('.mwb-assembly-arrangement-more').open=true;
    const panel=row.querySelector('.mwb-assembly-part-settings');panel.open=true;const check=panel.querySelector('[data-part-id="b"]');ok(check,'stable part not listed');check.click();
    panel.querySelector('[data-part-score="b"]').value='4.5';button(panel,'应用内容与分值').click();
    await until(()=>!f.view.actionBusy&&f.view.plan.schemaVersion===4,'v4 entry editor did not apply');
    ok(f.view.plan.entries[0].fragmentRef.ids.join(',')==='b'&&f.view.plan.entries[0].score===4.5,'part identity or score lost');
    await until(()=>f.view.arrangementList.textContent.includes('PROMPT_B'),'selected snippet missing');
    ok(!f.view.arrangementList.textContent.includes('PROMPT_A'),'unselected part still shown in arrangement snippet');
    await f.view.saveCurrentPlan();ok(f.nodes.get(oldPath).content===oldText&&f.view.dirty,'old plan overwritten');ok(f.view.statusEl.textContent.includes('另存'),'missing migration instruction');
    await f.view.saveCurrentPlan(true);ok(f.view.planPath!==oldPath&&!f.view.dirty,'Save As failed');
    ok(JSON.parse(f.nodes.get(f.view.planPath).content).schemaVersion===4&&f.nodes.get('题库/Q1.md').content===before,'new plan or read-only source contract failed');
  });
  await check('partial per-part score input is rejected before plan modification',async f=>{
    f.view.add(f.view.index.items[0]);f.view.switchWorkspaceMode('arrangement');const before=JSON.stringify(f.view.plan),row=f.view.arrangementList.querySelector('[data-entry-id]'),panel=row.querySelector('.mwb-assembly-part-settings');
    for(const input of panel.querySelectorAll('[data-part-id]'))input.checked=true;panel.querySelector('[data-part-score="a"]').value='2';
    button(panel,'应用内容与分值').click();await tick();await tick();ok(JSON.stringify(f.view.plan)===before,'partial scores were persisted');ok(f.view.statusEl.textContent.includes('所有'),'missing partial-score explanation');
  });
  await check('undo restores a deleted scored fragment and its position without losing the earlier unsaved addition',async f=>{
    const {view}=f;view.add(view.index.items[0]);view.switchWorkspaceMode('arrangement');
    const panel=view.arrangementList.querySelector('.mwb-assembly-part-settings');
    panel.querySelector('[data-part-id="b"]').click();panel.querySelector('[data-part-score="b"]').value='4.5';
    button(panel,'应用内容与分值').click();
    await until(()=>!view.actionBusy&&view.plan.entries[0].score===4.5,'stable part was not committed');
    view.add(view.index.items[1]);
    const before=JSON.stringify(view.plan),writes=f.writes.length;
    const undo=view.root.querySelector('[data-action="undo-arrangement"]');
    view.arrangementList.querySelector('[data-arrangement-action="remove"]').click();await tick();
    ok(view.plan.entries.length===1&&!undo.disabled,'removal did not offer undo');
    undo.click();await tick();
    ok(JSON.stringify(view.plan)===before&&view.dirty,'undo lost earlier edits, position, fragment or score');
    ok(undo.disabled&&f.writes.length===writes,'undo offered redo or wrote to disk');
    const restored=view.arrangementList.querySelector('.mwb-assembly-part-settings');
    restored.querySelector('[data-part-score="b"]').value='7';button(restored,'应用内容与分值').click();
    await until(()=>!view.actionBusy&&view.plan.entries[0].score===7,'score edit missing');
    undo.click();await tick();ok(JSON.stringify(view.plan)===before,'undoing score edit lost fragment metadata');
    await view.saveCurrentPlan(true);
    view.arrangementList.querySelector('[data-arrangement-action="remove"]').click();await tick();await view.saveCurrentPlan();
    const persisted=f.nodes.get(view.planPath).content;
    ok(!view.dirty&&JSON.parse(persisted).schemaVersion===3,'saving after removing the last scored entry left a phantom edit');
    undo.click();await tick();
    ok(JSON.stringify(view.plan)===before&&view.dirty&&f.nodes.get(view.planPath).content===persisted,'undo after saving did not restore the scored entry in memory');
  });
  await check('save keeps undo in the draft, external changes survive and open/save-as/new clear history',async f=>{
    const {view}=f;view.add(view.index.items[0]);await view.saveCurrentPlan();
    const file=f.nodes.get(view.planPath),saved=file.content;
    ok(!view.undoButton.disabled&&!view.dirty,'saving discarded undo or left the saved draft dirty');
    view.undoButton.click();await tick();
    ok(view.plan.entries.length===0&&view.dirty&&file.content===saved,'undo after saving wrote or failed to mark differences');
    view.add(view.index.items[1]);const external=JSON.stringify({...JSON.parse(saved),title:'另一个窗口'});
    await view.app.vault.modify(file,external);const writes=f.writes.length;
    await view.saveCurrentPlan();ok(view.statusEl.textContent.includes('外部修改'),'external write was not detected');
    view.undoButton.click();await tick();
    ok(view.plan.entries.length===0&&view.dirty&&file.content===external&&f.writes.length===writes,'undo reverted an external edit');
    view.add(view.index.items[2]);view.savedSelect.value=file.path;await view.loadSelectedPlan();
    ok(!view.undoButton.disabled,'discard confirmation destroyed undo before opening');await view.loadSelectedPlan();
    ok(view.undoButton.disabled&&!view.dirty&&view.plan.title==='另一个窗口','open inherited previous undo');
    view.add(view.index.items[1]);await view.saveCurrentPlan(true);
    ok(view.planPath!==file.path&&view.undoButton.disabled&&file.content===external,'Save As changed the original or inherited history');
    view.add(view.index.items[2]);const create=button(view.root,'新建');create.click();await tick();create.click();await tick();
    ok(!view.planPath&&view.undoButton.disabled&&!view.dirty,'new draft inherited undo');
  });
  await check('typing coalesces during one focus, keeps native undo and skips no-op edits',async f=>{
    const {view}=f;view.add(view.index.items[0]);await view.saveCurrentPlan();
    const input=view.titleInput;
    const type=value=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));};
    input.focus();type('课');type('课后');input.blur();
    input.focus();type('课后练习');
    const native=new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true});input.dispatchEvent(native);
    ok(!native.defaultPrevented&&view.plan.title==='课后练习','typing shortcut intercepted');input.blur();
    view.setPlan(core.validatePlan(view.plan));view.undoButton.click();await tick();
    ok(view.plan.title==='课后'&&view.titleInput.value==='课后'&&view.dirty,'refocusing did not start a new edit');
    const current={...view.getState(),plan:core.createPlan('另一个工作区')};
    view.add(view.index.items[1]);await view.setState(current,{});
    ok(view.undoButton.disabled&&view.titleInput.value==='另一个工作区','restore leaked a different draft history');
  });
  await check('class/course usage filters feed selection; another class and revoke restore eligible questions',async f=>{
    f.view.add(f.view.index.items[0]);const plan=JSON.parse(JSON.stringify(f.view.plan)),context={classId:'甲班',courseId:'数学'};
    const candidate=await f.usage.preparePlanUsage({plan,context,action:'taught'});const recorded=await f.usage.recordPlanUsage(candidate,{actionId:'one-class-use'});
    f.view.plan=core.createPlan();f.view.usageFilter={...context,mode:'unused',days:30};await f.view.refreshUsage();
    const visible=[...f.view.results.querySelectorAll('[data-source-path]')].map(row=>row.dataset.sourcePath).sort();
    ok(visible.join(',')==='题库/Q2.md,题库/Q3.md','recently used question remains');
    f.view.selectionCount='3';f.view.drawSelection();ok(f.view.selection.items.length===2&&!f.view.selection.items.some(x=>x.id==='Q1'),'draw ignored usage filter');
    ok(f.view.selection.items.map(item=>item.path).sort().join(',')===visible.join(','),'draw and browse disagree');
    f.view.usageFilter.classId='乙班';await f.view.refreshUsage();ok(f.view.results.querySelectorAll('[data-source-path]').length===3,'class scope leaked');
    await f.usage.revokeUsage(recorded.event.eventId,{actionId:'undo-use',context});
    f.view.usageFilter.classId='甲班';await f.view.refreshUsage();ok(f.view.results.querySelectorAll('[data-source-path]').length===3,'revoke did not restore question');
  });
  await check('usage controls expose the applicable days, active scope and empty-result recovery',async f=>{
    const {view}=f,field=key=>view.root.querySelector('[data-usage-field="'+key+'"]');
    const mode=field('mode'),days=field('days'),chip=()=>view.activeFilters.querySelector('[data-filter-key="usage"]');
    ok(days.disabled&&days.parentElement.hidden&&!chip(),'unrestricted use shows a day constraint');
    change(field('classId'),'甲班');change(field('courseId'),'数学');change(mode,'unused');
    await until(()=>view.usageState==='ready','ledger did not load');
    ok(!days.disabled&&!days.parentElement.hidden,'unused mode cannot edit the window');
    change(days,7);await until(()=>view.usageState==='ready','updated window did not load');
    ok(chip().textContent.includes('7 天')&&chip().textContent.includes('甲班／数学'),'current usage filter is missing its scope or window');
    view.filters.query='Q1';view.renderResults();chip().click();await tick();
    ok(!chip()&&mode.value==='all'&&days.disabled&&view.filters.query==='Q1'&&view.results.querySelectorAll('[data-source-path]').length===1,'removing usage cleared the query or left the days enabled');
    ok(view.usageFilter.days===7&&view.usageFilter.classId==='甲班'&&view.usageFilter.courseId==='数学','removing usage discarded the saved context');
    delete view.filters.query;change(mode,'taught-not-assigned');await until(()=>view.usageState==='ready','taught ledger did not load');
    ok(days.disabled&&days.parentElement.hidden&&!chip().textContent.includes('7 天'),'taught mode presents an unused date window');
    ok(!view.results.querySelector('[data-source-path]')&&button(view.results,'清除筛选'),'no exit from usage-only empty results');
    button(view.results,'清除筛选').click();await tick();
    ok(!chip()&&view.results.querySelectorAll('[data-source-path]').length===3,'clearing the empty result list did not restore the questions');
  });
  await check('unavailable ledger can be dismissed without losing the content filters',async f=>{
    const {view}=f;
    change(view.root.querySelector('[data-usage-field="classId"]'),'甲班');
    await until(()=>view.usageState==='ready','ledger did not load');
    f.usage.loadUsage=async()=>{throw Error('账本损坏');};
    view.filters.query='Q2';
    change(view.root.querySelector('[data-usage-field="mode"]'),'unused');
    await until(()=>view.usageState==='error','broken ledger did not report error');
    ok(view.results.textContent.includes('账本损坏')&&view.activeFilters.querySelector('[data-filter-key="usage"]'),'active condition is missing from the failed ledger state');
    button(view.results,'清除使用条件').click();await tick();
    ok(view.usageFilter.mode==='all'&&view.filters.query==='Q2'&&view.results.querySelector('[data-source-path]')?.dataset.sourcePath==='题库/Q2.md','clearing the failed ledger lost the content filter');
  });
  await check('a new usage event after drawing is rechecked before adding candidates',async f=>{
    const context={classId:'甲',courseId:''};f.view.usageFilter={...context,mode:'unused',days:30};await f.view.refreshUsage();f.view.selectionCount='3';f.view.drawSelection();
    const plan=core.addItem(core.createPlan(),f.view.index.items[0]);const candidate=await f.usage.preparePlanUsage({plan,context,action:'assigned'});await f.usage.recordPlanUsage(candidate,{actionId:'new-use'});
    await f.view.applySelection();ok(f.view.plan.entries.length===0,'stale usage candidates were applied');ok(f.view.statusEl.classList.contains('is-error'),'stale selection not explained');
  });
  await check('knowledge remains available for tag resolution but its own result list honors usage',async f=>{
    await f.view.app.vault.createFolder('知识');await f.view.app.vault.create('知识/K.md','---\n'+JSON.stringify({id:'K',subject:'初中数学'})+'\n---\n知识正文');
    f.view.settings={...f.view.settings,knowledgeRoots:['知识']};await f.service.saveSettings(f.view.settings);await f.view.scan();
    const item=f.view.index.items.find(x=>x.id==='K'),plan=core.addItem(core.createPlan(),item),context={classId:'知识班',courseId:''};
    const candidate=await f.usage.preparePlanUsage({plan,context,action:'taught'},{config:f.view.settings});await f.usage.recordPlanUsage(candidate,{actionId:'knowledge-use'},{config:f.view.settings});
    f.view.filters.kind='knowledge';f.view.usageFilter={...context,mode:'unused',days:30};await f.view.refreshUsage();
    ok(f.view.usageIndex().items.some(x=>x.id==='K'),'knowledge removed before normal knowledge-ref resolution');
    ok(!f.view.results.querySelector('[data-source-path]'),'used knowledge remained in final displayed results');
  });
  return results;
}
test('P2 real service and view integration in Chromium',{skip:!chrome&&!process.env.CI},async()=>{
  assert(chrome,'CI requires Chrome');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-p2-ui-'));let server;
  try{
    const sources=Object.fromEntries(['fragments','core','service','usage','view'].map(name=>[name,fs.readFileSync(path.join(root,'src/assembly-'+name+'.cjs'),'utf8')]));
    const css=fs.readFileSync(path.join(root,'styles/assembly.css'),'utf8');
    const script=`(${browserCases.toString()})(${JSON.stringify(sources)},${JSON.stringify(css)}).then(value=>{const e=document.createElement('pre');e.id='mwb-test-results';e.textContent=JSON.stringify(value);document.body.append(e);}).catch(error=>{const e=document.createElement('pre');e.id='mwb-test-results';e.textContent=JSON.stringify([{ok:false,error:String(error.stack||error)}]);document.body.append(e);});`;
    const html='<!doctype html><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>';
    server=http.createServer((req,res)=>{if(req.method==='POST'){const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>res.end(crypto.createHash('sha256').update(Buffer.concat(chunks)).digest('hex')));}else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const result=await runChromeDocument(chrome,null,path.join(dir,'profile'),{url:'http://127.0.0.1:'+server.address().port});
    assert.deepEqual(result.filter(row=>!row.ok),[]);assert.equal(result.length,10);
  }finally{await new Promise(resolve=>server?server.close(resolve):resolve());fs.rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100});}
});
