'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {runChromeDocument} = require('./helpers/run-chromium.cjs');

test('source anchored question numbers in native reading and live editor surfaces', async t => {
  const browser = [process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].find(f=>f && fs.existsSync(f));
  if (!browser) { if (process.env.CI) throw Error('Chrome required'); t.skip('Set CHROME_PATH'); return; }
  const source = fs.readFileSync(path.resolve(__dirname,'../main.js'),'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-note-numbers-'));
  try {
    const file = path.join(dir,'index.html');
    const stub = 'const module={exports:{}};function require(){return {Plugin:class{},Modal:class{},Notice:class{},Component:class{},MarkdownView:class{},editorLivePreviewField:"live",editorInfoField:"file"};}';
    const script = stub + '\n' + source + '\n(' + cases + ')();';
    fs.writeFileSync(file,'<meta charset=utf-8><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>');
    const rows = await runChromeDocument(browser,file,path.join(dir,'profile'));
    for (const row of rows) await t.test(row.name,()=>assert.equal(row.error,'',row.error));
    assert.ok(rows.length >= 10);
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:10}); }
});

async function cases() {
  // Hidden Chrome tabs can throttle RAF to one tick per second. Keep the
  // asynchronous observer cycle without depending on display refresh rates.
  window.requestAnimationFrame = callback => setTimeout(callback,0);
  window.cancelAnimationFrame = clearTimeout;
  const rows = [];
  const check = async (name,run) => {
    try { await run(); rows.push({name,error:''}); }
    catch (error) { rows.push({name,error:error.stack}); }
  };
  const ok = (x,msg) => { if (!x) throw Error(msg); };
  const tick = async () => { for (let i=0;i<3;i++) await new Promise(requestAnimationFrame); };
  const append = (parent,cls,html='') => {
    const el = document.createElement('div'); el.className=cls; el.innerHTML=html; parent.append(el); return el;
  };
  const embed = (parent,path='Q') => {
    const node = append(parent,'internal-embed markdown-embed',
      '<div class="markdown-embed-title">文件</div><div class="markdown-embed-content"><div class="markdown-preview-sizer">'+
      '<div class="el-h5"><h5 data-heading="卡名">卡名</h5></div><div class="el-p"><p>已知<span class="math">a</span></p></div>'+
      '<div class="el-div"><div class="callout is-collapsed" data-callout="answer">答案</div></div></div></div>');
    node.setAttribute('src',path);
    return node;
  };
  const file = {path:'讲义.md'}, card = {path:'题库/Q.md'}, other = {path:'题库/K.md'};
  const paths = {Q:card,K:other}, source = ['##### 【例1】','!![[Q]]','!![[Q]]','','!![]','','计算 ?{7}。','','!![[Q]]'].join('\n');
  const numbers = root => [...root.querySelectorAll('strong.mwb-note-ordinal')].map(n=>n.textContent.trim()).join(' ');
  function host(view,runtime) {
    const events={},cleanups=[];
    const on = (key,cb)=>{events[key]=cb;};
    const cache = {on,getFirstLinkpathDest:key=>paths[key],
      getFileCache:f=>({frontmatter:f===card ? {type:'题卡',difficulty:2} : {type:'其它'}})};
    const app = {metadataCache:cache,vault:{on},workspace:{on,getLeavesOfType:()=>[{view}]}};
    const plugin = {app,register:f=>cleanups.push(f),registerEvent(){},registerMarkdownPostProcessor(f){this.read=f;},
      registerEditorExtension(ext){this.ext=ext;}};
    mwbRegisterQuestionNumberViews(plugin,runtime);
    return {plugin,events,app,unload:()=>cleanups.forEach(f=>f())};
  }
  const containerEl=append(document.body,'view-content'),root=append(containerEl,'markdown-preview-view');
  // Obsidian retains the previous editor and its nested reading roots when
  // switching modes. They precede the actual reading pane in DOM order.
  const oldEditor=append(containerEl,'markdown-source-view mod-cm6 is-live-preview');
  oldEditor.hidden=true;
  containerEl.prepend(oldEditor);
  append(embed(oldEditor),'markdown-preview-view');
  const reading = {containerEl,file,getMode:()=> 'preview',previewMode:{get:()=>source}};
  const h = host(reading);
  const attach = (section,start,last=start,text=source)=>h.plugin.read(section,{
    sourcePath:file.path,getSectionInfo:()=>({text,lineStart:start,lineEnd:last})});
  const later=append(root,'el-p'), q3=embed(later);
  const fields = mwbWatchEmbeddedCards(reading,h.app,{showTitle:true,showFilename:false,metaSelections:{reading:['difficulty']}});
  const math = q3.querySelector('.math');
  await check('lazy mount of last occurrence uses full document order, ordinal precedes metadata', async()=>{
    attach(later,8); await tick();
    const p=q3.querySelector('p');
    ok(numbers(root)==='4.' && p.firstChild.matches('strong.mwb-note-ordinal') &&
      p.firstChild.nextElementSibling.matches('.mwb-embedded-meta'),'wrong last number or metadata order: '+p.outerHTML);
    ok(math===p.querySelector('.math') && q3.querySelector('.callout').classList.contains('is-collapsed'),'native prompt was rebuilt');
    ok(!q3.querySelector('h5 .mwb-note-ordinal') && !numbers(oldEditor),'number moved into card title or hidden editor');
  });
  const pair = append(document.createDocumentFragment(),'el-p');
  const first=embed(pair);
  await check('a deferred duplicate in a detached section must not be mistaken for occurrence one',async()=>{
    attach(pair,1,2); root.prepend(pair); await tick();
    ok(numbers(pair)==='','half-mounted pair was numbered');
    const second=embed(pair); embed(first.querySelector('p'));
    await tick();
    ok(numbers(first)==='1.' && numbers(second)==='2.' && numbers(later)==='4.','same-file repeat or nested card changed the count');
  });
  await check('native reading distinguishes the same reference and formal question and hides the extra punctuation',async()=>{
    const initial=reading.previewMode.get;
    const mixed=['![[Q]]','!![[Q]]'].join('\n');
    reading.previewMode.get=()=>mixed;
    const section=append(root,'el-p');
    const reference=embed(section);
    section.appendChild(document.createTextNode('!'));
    const numbered=embed(section);
    const localFields=mwbWatchEmbeddedCards(reading,h.app,
      {showTitle:true,showFilename:true,metaSelections:{reading:[]}},
      {showTitle:true,showFilename:false,metaSelections:{reading:['difficulty']}});
    attach(section,0,1,mixed);
    try{
      await tick(); await tick();
      ok(!numbers(reference) && numbers(numbered)==='1.','paired source roles were not separated');
      ok(section.querySelector('[hidden].mwb-native-question-prefix')?.textContent==='!','extra native bang was not hidden');
      ok(!reference.classList.contains('mwb-embed-hide-filename')&&numbered.classList.contains('mwb-embed-hide-filename'),
        'reference and numeric presentation preferences leaked into one another');
    } finally {localFields.dispose();section.remove();reading.previewMode.get=initial;}
  });
  await check('native nested section hides only the second bang that belongs to a card occurrence', async()=>{
    const group = embed(root,'Group'), wrapper = group.querySelector('.markdown-preview-sizer');
    const section=append(wrapper,'el-p','<p></p>'), body=section.firstElementChild;
    body.append('!');
    const formal=embed(body);
    body.append('\n!');
    const human=embed(body);
    const ref=embed(body);
    const src=['!![[Q]]','\\!![[Q]]','![[Q]]'].join('\n');
    const ctx={sourcePath:'Group.md',getSectionInfo:()=>({text:src,lineStart:0,lineEnd:2})};
    h.plugin.read(section,ctx);
    await tick();
    ok(formal.previousSibling.matches?.('[hidden].mwb-native-question-prefix'),'nested bang remained in the ordinary Obsidian surface');
    ok(human.previousSibling.nodeType===3 && human.previousSibling.nodeValue.endsWith('!'),'escaped punctuation must stay visible');
    ok(!ref.previousSibling.matches?.('[hidden].mwb-native-question-prefix') && !numbers(group),'the patch altered reference or ordinal behavior');
    group.remove();
  });
  await check('live nested source positions never borrow a marker from a different occurrence',()=>{
    const entries=[
      {link:'Q',original:'![[Q]]',position:{start:{line:0,col:1}}},
      {link:'Q',original:'![[Q]]',position:{start:{line:1,col:2}}},
      {link:'L',original:'![[L]]',position:{start:{line:2,col:3}}},
    ];
    const targets={Q:card,L:{path:'题库/L.md'}};
    const observed=mwbNativeLivePrefixMap(['!![[Q]]','\\!![[Q]]','> !![[L]]'].join('\n'),entries,
      '试卷.md',key=>targets[key],f=>!!f);
    ok(observed.get('题库/Q.md#')===false && observed.get('题库/L.md#')===true,'ambiguous or quoted positions misclassified');
  });
  await check('embedded practice has local ordinals and same-file plain refs do not consume a number',()=>{
    const entries=[
      {link:'Q',original:'![[Q]]',position:{start:{line:0,col:1}}},
      {link:'Q',original:'![[Q]]',position:{start:{line:2,col:0}}},
      {link:'L',original:'![[L]]',position:{start:{line:3,col:1}}},
      {link:'Q',original:'![[Q]]',position:{start:{line:4,col:1}}},
    ];
    const targets={Q:card,L:{path:'题库/L.md'}};
    const source=['!![[Q]]','## 一个新题节','![[Q]]','!![[L]]','!![[Q]]'].join('\n');
    const resolve=key=>targets[key], scope='过关练.md';
    const observed=mwbNativeGroupOccurrences(source,entries,scope,resolve,f=>!!f);
    ok(JSON.stringify(observed.get('题库/Q.md#').map(q=>q?.ordinal||null))==='[1,null,3]' &&
       observed.get('题库/L.md#')[0].ordinal===2,'repeated links have an incorrect local ordinal');
    const section=mwbNativeGroupOccurrences(source,entries,scope,resolve,f=>!!f,{text:source.split('\n').slice(1).join('\n'),offset:1});
    ok(JSON.stringify(section.get('题库/Q.md#').map(q=>q?.ordinal||null))==='[null,2]' &&
       section.get('题库/L.md#')[0].ordinal===1, 'section embed should restart local numbering');
  });
  const manual=append(root,'el-p','<p>计算 <mark>7</mark>。</p>');
  await check('manual marker can be hidden by Markdown rendering and have answer markup',async()=>{
    const mark=manual.querySelector('mark');
    attach(manual,6,6,'计算 ?{7}。'); await tick();
    ok(numbers(manual)==='3.' && mark===manual.querySelector('mark'),'manual marker ignored or answer rewritten');
    h.plugin.read(manual,{sourcePath:file.path,getSectionInfo:()=>null});await tick();
    ok(!numbers(manual),'stale number on section with no coordinates');
    attach(manual,6);
  });
  await check('stale recycled widgets and unrelated render trees lose their old numbers',async()=>{
    const copy=append(document.body,'mwb-print-document');embed(copy);attach(copy,8);
    q3.setAttribute('src','K'); await tick();
    ok(!numbers(later) && !numbers(copy),'incorrect widget reuse or leaked print number');
    q3.setAttribute('src','Q'); await tick();
    ok(numbers(later)==='4.','recovered card did not regain its number');
    const prompt=q3.querySelector('p');const newPrompt=document.createElement('p');newPrompt.textContent='改题';prompt.replaceWith(newPrompt);
    await tick();
    ok(numbers(later)==='4.' && !numbers(prompt),'detached prompt retained an ordinal');
  });
  await check('late metadata, explicit setting and controller removal refresh only presentation',async()=>{
    paths.Q=other;h.events.changed(card);await tick();
    ok(numbers(root)==='1.','manual number did not follow removal of card type');
    paths.Q=card;h.events.changed(other);await tick();
    h.plugin.showQuestionNumbers=false;h.plugin.refreshQuestionNumbers();await tick();
    ok(!numbers(root),'setting left visible numbers');
    h.plugin.showQuestionNumbers=true;h.plugin.refreshQuestionNumbers();await tick();
    ok(numbers(root)==='1. 2. 4. 3.','mounted order replaced the source order');
    fields.dispose();h.unload();await tick();
    ok(!numbers(root),'unload left reading ordinals');
  });

  const runtime={ViewPlugin:{fromClass:cls=>cls},WidgetType:class{},Decoration:{
    none:[],widget:({widget})=>({range:pos=>({pos,widget})}),
    mark:({class:cls})=>({range:(from,to)=>({from,to,cls})}),set:entries=>entries}};
  const makeDoc=text=>{
    const lines=text.split('\n');let offset=0;
    const records=lines.map((row,i)=>{const from=offset;offset+=row.length+1;return {from,number:i+1};});
    return {line:n=>records[n-1],lineAt:pos=>records.find(row=>row.from===pos),toString:()=>text};
  };
  const pane=append(document.body,'markdown-source-view mod-cm6 is-live-preview'),dom=append(pane,'cm-content');
  const state={live:true,doc:makeDoc(source),field(key){return key==='file'?{file:this.file || file}:this.live;}};
  const cm={dom,state,visibleRanges:[{from:0,to:source.length}],posAtDOM:el=>state.doc.line(Number(el.dataset.line)+1).from};
  const editor={file,containerEl:pane,getMode:()=> 'source',editor:{cm}};
  const user=host(editor,runtime);
  const lp=new user.plugin.ext(cm);
  cm.dispatch=()=>lp.update({view:cm});
  const visible=embed(dom);visible.dataset.line=8;
  const widgetText=()=>lp.decorations.filter(d=>d.widget).map(d=>d.widget.toDOM(cm).textContent.trim()).join(',');
  await check('live widgets use exact zero-width manual source offset and preserve the native embed',async()=>{
    await tick();
    ok(widgetText()==='3.' && lp.decorations.find(d=>d.widget).pos===source.indexOf('计算'),'manual anchor');
    ok(numbers(visible)==='4.' && state.doc.toString()===source,'embedded anchor or original text');
    ok(lp.decorations.some(d=>d.cls==='mwb-native-question-prefix' && source.slice(d.from,d.to)==='!'),'live source prefix is not visually covered');
  });
  await check('viewport folds and unsaved edits do not use visible order or disk state',async()=>{
    cm.visibleRanges=[{from:state.doc.line(9).from,to:source.length}];lp.update({view:cm,viewportChanged:true});
    ok(widgetText()==='','widget rendered in folded range');
    const edited=source.replace('!![[Q]]','文字');
    state.doc=makeDoc(edited);cm.visibleRanges=[{from:0,to:edited.length}];lp.update({view:cm,docChanged:true});
    user.events['editor-change']();await tick();
    ok(numbers(visible)==='3.' && widgetText()==='2.','edit did not move both ordinals');
  });
  await check('source mode, off switch and standalone question files suppress live numbering',async()=>{
    state.live=false;cm.dispatch();user.events['layout-change']();await tick();
    ok(!numbers(dom) && !widgetText(),'source mode affected');
    state.live=true;user.plugin.showQuestionNumbers=false;user.plugin.refreshQuestionNumbers();await tick();
    ok(!numbers(dom) && !widgetText(),'off switch affected');
    state.file=editor.file=card; user.plugin.showQuestionNumbers=true;user.plugin.refreshQuestionNumbers();await tick();
    ok(!numbers(dom) && !widgetText(),'standalone card affected');
  });
  await check('legacy generated heading stays literal without a second ordinal',async()=>{
    state.file=editor.file=file;
    state.doc=makeDoc('##### <span class="mwb-auto-question-number">1.</span>\n\n原题');
    lp.update({view:cm,docChanged:true});await tick();
    ok(!widgetText(),'duplicated old heading');user.unload();
  });
  await check('portable editor uses a line attribute and removes it on teardown',async()=>{
    state.doc=makeDoc(source);
    const line=append(dom,'cm-line','计算');line.dataset.line=6;
    const android=host(editor);
    await tick();
    ok(line.dataset.mwbManualNumber==='3.' && numbers(visible)==='4.','portable live mapping');
    android.unload();
    ok(!line.hasAttribute('data-mwb-manual-number') && !numbers(visible),'portable cleanup');
  });
  const out=document.createElement('pre');out.id='mwb-test-results';out.textContent=JSON.stringify(rows);document.body.append(out);
}
