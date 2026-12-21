'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createMathJaxFixture,assertLocalMathJaxResources}=require('./helpers/mathjax-fixture.cjs');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const source=fs.readFileSync(path.resolve(__dirname,'../src/plugin.js'),'utf8');
const css=fs.readFileSync(path.resolve(__dirname,'../styles.css'),'utf8');
const obsidian={Plugin:class {},ItemView:class {},Modal:class {},Notice:class {},MarkdownRenderer:{}};
const api=vm.runInNewContext(source+'\nmwbReadingRuntime().source',
  {module:{exports:{}},require:n=>n==='obsidian'?obsidian:require(n),Buffer,performance,console,URL,AbortController,setTimeout,clearTimeout});
const project=expandedMarkdown=>api.project({expandedMarkdown},null);
const content=[
  '普通括号（保留）(B) 与 ==普通高亮==。','',
  '选择（!{C}）填空 ?{蓝色} 公式 $x+?{5}=!{9}$。','',
  '> [!definition] 普通框','> 共享内容','',
  '> [!tip]+ 主动展开','> 正文照旧','',
  '> [!answer]- 可见答案','> 保留答案','',
  '> [!solution]- 隐藏解析标题','> 隐藏解析正文','',
  '> [!custom-note]- 隐藏父框','> 父内容','> > [!answer]- 隐藏内层标题','> > 隐藏内层答案','',
  '> [!note] 公开外层','> 之前','> > [!solution]- 不可见子项','> > 子内容','>','> 之后','',
  '> [!answer]- 外层答案','> 首段','> > [!solution]- 内层解析','> > 内部推理','>','> 末段','',
  '> [!solution] 无减号解析','> 仍然是普通正文','',
  '> [!answer]+ 原本就展开','> 仍然可见','',
  '`?{literal}` 、\\!{演示} 与一般标点（ ）。','',
  '```text','> [!solution]- 代码里的示例','?{code}','```','',
  '尾段'
].join('\n');

test('full reading uses the existing answer projection, without changing shared callout syntax or native highlights',()=>{
  const {markdown,blocks}=project(content);
  for (const token of ['普通括号（保留）(B) 与 ==普通高亮==','> [!definition] 普通框','> [!tip]+ 主动展开','> [!answer]+ 可见答案',
    '> [!note] 公开外层','之前','之后','> [!solution] 无减号解析','> [!answer]+ 原本就展开',
    '仍然可见','首段','末段','尾段','`?{literal}`','\\!{演示}','> [!solution]- 代码里的示例','?{code}',
    'mwb-answer-revealed">C','mwb-teacher-fill-slot','蓝色','\\underline{\\color{red}{5}}','\\color{red}{9}'])
    assert.ok(markdown.includes(token),'missing '+token);
  assert.doesNotMatch(markdown,/隐藏|父内容|子内容|内部推理|内层解析|不可见子项|MWB_SOLUTION_SPACE|mwb-answer-space|教师版/);
  assert.deepEqual(Array.from(blocks,b=>b.type),['definition','tip','answer','note','answer','solution','answer']);
  assert.equal(content.includes('> [!answer]- 可见答案'),true);
  assert.equal(project('开头\n\n> [!solution]- 不出现\n> 不出现\n\n收尾').markdown,'开头\n\n\n收尾');
  assert.equal(project('> [!solution]- x\n> > [!answer]- y\n> > z').markdown,'');
});
test('adjacent, nested, renamed and mixed-case callouts remain tied to parsed source boundaries',()=>{
  const {markdown}=project('> [!ANSWER]- 显示\n> 正文\n> [!solution]- 去掉\n> 内容\n> [!abstract]+ 保留\n> 共享\n\n> [!answer-note]- 去掉');
  assert.match(markdown,/\[!ANSWER\]\+ 显示/);assert.match(markdown,/正文\n\n> \[!abstract\]\+ 保留/);
  assert.doesNotMatch(markdown,/去掉|内容/);
  assert.throws(()=>project('损坏的 ?{槽'),/未闭合/);
  const requirements=api.requirements('```text\n```tikz\n```\n\n> ```tikz\n> abc\n> ```\n\n$x$');
  assert.equal(requirements.diagrams,1); assert.equal(requirements.math,1);
  assert.equal(api.requirements('`![[literal.png]]`\n\n![公开](a.png)\n\n![[a.png]]').images,2);
});
test('localized type names, compact titles and metadata retain native header boundaries only in full reading',()=>{
  for(const header of ['[!教学]- 标题','[!solution]-解析','[!teacher|background]-私有']) {
    const sourceText='题干\n\n> '+header+'\n> 隐藏\n> > [!answer]- 内层\n> > 不能穿透\n\n尾题';
    const result=project(sourceText);
    assert.equal(result.markdown,'题干\n\n\n尾题');
    assert.equal(result.blocks.length,0);
  }
  const text='> [!教学] 普通说明\n> 正常正文\n\n> [!answer]-答案\n> 对\n\n> [!tip|detail]+ 公开';
  assert.equal(project(text).markdown,text.replace('[!answer]-','[!answer]+'));
  assert.equal(project('```text\n> [!教学]- 字面\n```').markdown,'```text\n> [!教学]- 字面\n```');
  const legacy=vm.runInNewContext(source+'\nmwbCalloutDocument',
    {module:{exports:{}},require:n=>n==='obsidian'?obsidian:require(n),Buffer,performance,console,URL,AbortController,setTimeout,clearTimeout});
  assert.equal(legacy(text).blocks.length,0);
});
test('existing handout expansion and readback preserve repeated occurrences and filter inherited answer scope',async()=>{
  const create=(name,markdown)=>({path:name+'.md',extension:'md',basename:name,markdown});
  const root=create('root','根文\n\n![[A]]\n\n![[A]]\n\n结尾');
  const a=create('A','中间\n\n![[B]]'),b=create('B','末层。\n\n> [!answer]- 正解\n> 保留此项\n\n> [!solution]- 禁见\n> > [!answer]- 不穿透\n> > 错误泄露');
  const files=new Map([root,a,b].map(f=>[f.path,f]));
  const reads=[];
  const app={vault:{getAbstractFileByPath:path=>files.get(path),read:async file=>{reads.push(file.path);return file.markdown;}},
    metadataCache:{getFirstLinkpathDest:path=>files.get(path+'.md')||files.get(path)}};
  const snapshot=await api.read({app,file:root,path:root.path,signal:new AbortController().signal,
    check:()=>{},pause:async()=>{},observe:()=>{},onChange:()=>{},dependencies:new Set()});
  const {markdown}=api.project(snapshot,null);
  assert.equal((markdown.match(/末层/g)||[]).length,2);
  assert.equal((markdown.match(/保留此项/g)||[]).length,2);
  assert.doesNotMatch(markdown,/禁见|不穿透|错误泄露/);
  for (const name of files.keys())assert.equal(reads.filter(x=>x===name).length,2);
});

test('reading action in a simulated host uses fixed unscaled A4 geometry and rejects stale completions',async t=>{
  const chrome=[process.env.CHROME_PATH,'/usr/bin/chromium','/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p&&fs.existsSync(p));
  if(!chrome){if(process.env.CI)throw Error('Chrome required in CI');t.skip('Set CHROME_PATH');return;}
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-full-reading-'));
  const stub=`const module={exports:{}};const notices=[];
  const obsidian={Plugin:class{},ItemView:class{},Component:class{},Modal:class{},Notice:class{constructor(x){notices.push(x);}},
    MarkdownView:class{},MarkdownRenderer:{},parseYaml:JSON.parse,finishRenderMath:async()=>{}};
  function require(name){return name==='obsidian'?obsidian:{WidgetType:class{},ViewPlugin:{fromClass(){return {}}},Decoration:{}};}`;
  const fixture=await createMathJaxFixture();
  const run=stub+'\n'+assertLocalMathJaxResources.toString()+'\n'+source+'\nconst Controller=MwbReadingAnswerController;('+browserCases.toString()+')().then(done,e=>done([{name:"harness",error:e.stack}]));'+
    'function done(values){const n=document.createElement("pre");n.id="mwb-test-results";n.textContent=JSON.stringify(values);document.body.append(n);}';
  const input=path.join(dir,'reading.html');
  fixture.setHtml('<!doctype html><meta charset="utf-8"><style>'+css+'</style>'+fixture.bootstrap+'<main id="host"></main><script>'+run.replace(/<\/script/gi,'<\\/script')+'</script>');
  try {for(const result of await runChromeDocument(chrome,input,path.join(dir,'profile'),{suiteTimeoutMs:40000,url:fixture.url}))
    await t.test(result.name,()=>assert.ok(!result.error,result.error));
    fixture.assertAssets();
  }
  finally{await fixture.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
async function browserCases(){
  const results=[],mount=document.querySelector('#host');
  const ok=(value,label)=>{if(!value)throw Error(label);};
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async(id,fn)=>{for(let n=0;n<350;n++){if(fn())return;await sleep(10);}throw Error(id+' timed out · '+mount.querySelector('.mwb-reading-full-status')?.textContent);};
  const file={path:'one.md',extension:'md'};
  function fixture(md,render,width=930){
    const containerEl=document.createElement('div');
    containerEl.dataset.mode='preview';
    containerEl.style.cssText='position:relative;width:'+width+'px;height:560px';
    const reading=document.createElement('div');
    reading.className='markdown-preview-view';
    reading.textContent='NATIVE_VIRTUAL_FRAGMENT';
    containerEl.appendChild(reading);mount.appendChild(containerEl);
    const events=new Set(),calls=[],owners=new Set();
    let reads=0;
    const vault={read:async f=>{ok(f===file,'unexpected read');reads++;return md;},getAbstractFileByPath:p=>p===file.path?file:null,
      on:(key,handler)=>{const ref={key,handler};events.add(ref);return ref;},offref:ref=>events.delete(ref)};
    const plugin={app:{vault,metadataCache:{getFirstLinkpathDest:()=>null}},
      addChild:child=>owners.add(child),removeChild:child=>owners.delete(child)};
    const view={file,containerEl,getMode:()=>containerEl.dataset.mode,addAction(icon,label,fn){
      const b=document.createElement('button');b.title=label;b.addEventListener('click',fn);containerEl.appendChild(b);return b;
    }};
    obsidian.MarkdownRenderer.render=async(app,text,node,path,owner)=>{
      calls.push(text);
      ok(path===file.path && node.isConnected && owner,'disconnected renderer');
      ok(Math.abs(node.getBoundingClientRect().width-178*96/25.4)<0.5,'host did not get 178 mm');
      return render(node,text);
    };
    const control=new Controller(view,plugin);
    return {control,controller:control.full,view,reading,calls,events,owners,reads:()=>reads,button:control.full.button,
      fire:key=>{for(const ref of [...events])if(ref.key===key)ref.handler(file);}};
  }
  let h;
  const check=async(name,run)=>{
    mount.replaceChildren();
    try {await run();results.push({name});}
    catch(e){results.push({name,error:String(e.stack||e).slice(0,600)});}
    finally{h?.control.dispose();h=null;}
  };
  const ready=()=>h.controller.current?.measurement;
  const block=(type,title,body)=>'<div class="callout" data-callout="'+type+'"><div class="callout-title">'+title+
    '</div><div class="callout-content"><p>'+body+'</p></div></div>';
  const source='普通正文\n\n> [!note] 一般教学\n> 一般文本\n\n> [!answer]- 正解\n> 唯一可见\n\n'+
    '> [!solution]- PRIVATE_TITLE\n> PRIVATE_VALUE\n> > [!answer]- PRIVATE_NEST\n> > PRIVATE_TAIL\n\n结尾';
  await check('click only, no private title, body, child or placeholder and no pagination',async()=>{
    h=fixture(source,(el,md)=>{
      ok(!md.includes('PRIVATE')&&md.includes('[!note] 一般教学')&&md.includes('[!answer]+ 正解'),'visibility projection');
      el.innerHTML='<p>普通正文</p>'+block('note','一般教学','一般文本')+block('answer','正解','唯一可见')+'<p>结尾</p>';
    });
    await sleep(15);
    ok(h.reads()===0 && h.calls.length===0 && !h.controller.current,'eager work');
    ok(h.button.textContent==='全文渲染' && h.control.button.textContent==='显示答案','native actions');
    h.button.click();await until('full',ready);
    const job=h.controller.current;
    ok(h.calls.length===1 && h.reads()===2 && job.measurement.blocks.length===4,'real root count');
    ok(!job.root.querySelector('.mwb-paper,.mwb-paper-footer,.mwb-answer-space,[data-mwb-slot]'),'created a page or blank');
    ok(!/PRIVATE|NATIVE/.test(job.root.outerHTML) && job.root.textContent.includes('唯一可见'),'hidden text');
    ok(job.measurement.records.every(r=>Number.isFinite(r.height)&&r.height>0),'missing height');
    const baseline=job.root.cloneNode(true);
    baseline.style.position='absolute';baseline.style.top='0';job.sheet.appendChild(baseline);
    ok(Math.abs(baseline.getBoundingClientRect().height-job.measurement.height)<0.1,'unexpected placeholder');
    baseline.remove();
    ok(h.reading.inert && h.reading.textContent==='NATIVE_VIRTUAL_FRAGMENT','native content replaced');
    h.button.click();
    ok(!h.controller.current && !h.reading.inert && !h.events.size && !h.owners.size,'reader cleanup');
  });
  await check('Escape works immediately and returns focus to the reading action without a stale task',async()=>{
    h=fixture('可取消',el=>{el.innerHTML='<p>可取消</p>';});
    const escape=()=>{
      ok(document.activeElement===h.controller.current.viewport,'reader did not take focus');
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      ok(!h.controller.current && document.activeElement===h.button && !h.owners.size && !h.events.size,
        'Escape did not clean up and return focus');
    };
    h.button.focus();h.button.click();escape();
    await sleep(25);
    ok(!h.calls.length && !h.reads(),'cancelled session started reading');
    h.button.click();await until('keyboard exit',ready);escape();
    ok(!h.reading.inert && h.calls.length===1,'reading surface not restored');
  });
  await check('small screen resizing scales the outside only, without re-rendering or changing heights',async()=>{
    h=fixture('长文',el=>{el.innerHTML='<p>共享正文</p>'.repeat(320);});
    h.button.click();await until('desktop',ready);
    const job=h.controller.current, before=job.measurement;
    ok(before.blocks.length===320 && before.height>8000 && job.scale===1,'not complete');
    h.view.containerEl.style.width='350px';
    await until('small screen',()=>job.scale<0.5);
    ok(job.measurement===before && h.calls.length===1,'resize remeasured layout');
    ok(Math.abs(job.root.getBoundingClientRect().width/job.scale-before.width)<0.1,'physical width differs');
    ok(Math.abs(job.viewport.scrollHeight-before.paperHeight*job.scale)<2,'incorrect scaled scroll area');
    ok(job.measurement.records.at(-1).bottom>8000 && job.root.querySelectorAll('p').length===320,'lost last block');
  });
  await check('delayed formula, image and diagram resolve before the first stable read; late changes invalidate it',async()=>{
    let resolveAssets;
    h=fixture('正文 $x$\n\n```tikz\nabc\n```',el=>{
      el.innerHTML='<p>正文 <span class="math math-inline">x</span></p><div class="block-language-tikz"></div><img>';
      const [formula,diagram,img]=[el.querySelector('.math'),el.querySelector('.block-language-tikz'),el.querySelector('img')];
      resolveAssets=()=>{
        formula.innerHTML='<mjx-container style="display:inline-block">x</mjx-container>';
        diagram.innerHTML='<svg width="100" height="50"><circle cx="20" cy="20" r="10"/></svg>';
        img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="35"></svg>');
      };
    },360);
    h.button.click();await until('render',()=>resolveAssets);await sleep(250);
    ok(!ready()&&h.controller.current.sheet.inert,'premature status');
    resolveAssets();await until('assets',ready);
    const job=h.controller.current,before=job.measurement;
    ok(before.images===1 && before.diagrams===1 && before.formulas===1,'media missing');
    job.root.querySelector('img').style.height='105px';
    await until('invalidate',()=>!ready());
    await until('new heights',()=>ready()?.height>before.height+60);
    ok(h.calls.length===1 && before!==job.measurement,'late resource replayed render');
  });
  await check('cancelling a pending renderer cannot publish into a new document',async()=>{
    let release;
    h=fixture('初稿',el=>new Promise(resolve=>{release=()=>{el.textContent='STALE';resolve();};}));
    h.button.click(); await until('pending',()=>release);h.button.click();
    ok(!h.controller.current && !h.events.size,'cancel did not close');
    release();await sleep(40);
    ok(!mount.textContent.includes('STALE')&&!h.owners.size,'late render visible');
    h.button.click();await until('pending change',()=>h.calls.length===2);
    h.view.file={path:'two.md'};h.control.sync();release();await sleep(30);
    ok(!h.controller.current && !mount.textContent.includes('STALE') && !h.reading.inert,'file change left stale view');
  });
  await check('a changed source, failed render and mode switch all clear stale measurements',async()=>{
    h=fixture('正文',el=>{el.innerHTML='<p>正文</p>';});
    h.button.click();await until('loaded',ready);h.fire('modify');
    ok(!h.controller.current && !h.events.size,'source modification left a stale view');
    h.button.click();await until('reopened',ready);h.view.containerEl.dataset.mode='source';
    await until('mode',()=>!h.controller.current && h.button.hidden);
    h.view.containerEl.dataset.mode='preview';await until('back',()=>!h.button.hidden);
    obsidian.MarkdownRenderer.render=async()=>{throw Error('SYNTHETIC_FAILURE');};
    h.button.click();await until('failure',()=>h.controller.current?.session.signal.aborted);
    ok(!ready() && !h.events.size && h.controller.current.status.textContent.includes('SYNTHETIC_FAILURE'),'failure disguised as ready');
  });
  await check('hidden teacher subtree skips even broken links; visible missing links fail before rendering',async()=>{
    const sample=ref=>[
      '共同题干','',
      '> [!teacher]- HIDDEN_OUTER','> ![['+ref+']]','> > [!answer]- HIDDEN_INSIDE','> > HIDDEN_ANSWER','',
      '> [!answer]- 保留答案','> 正文可见','',
      '> [!tip]+ 提示','> 可见提示','',
      '> [!note] 普通','> 可见普通框','',
      '```text','> [!solution]- 代码示例','```','',
      '结束',
    ].join('\n');
    const projections=[];
    for (const link of ['valid','missing']) {
      let resolved=0;
      h=fixture(sample(link),(el,md)=>{
        ok(!/HIDDEN|valid|missing/.test(md) && md.includes('> [!answer]+ 保留答案') &&
          md.includes('> [!tip]+ 提示') && md.includes('> [!note] 普通') &&
          md.includes('> [!solution]- 代码示例'),'unexpected visibility');
        el.innerHTML='<p>共同题干</p>'+block('answer','保留答案','正文可见')+
          block('tip','提示','可见提示')+block('note','普通','可见普通框')+
          '<pre><code>&gt; [!solution]- 代码示例</code></pre><p>结束</p>';
      });
      h.controller.plugin.app.metadataCache.getFirstLinkpathDest=name=>{
        resolved++;
        return name==='valid'?{path:'valid.md',extension:'md'}:null;
      };
      h.button.click();await until('hidden subtree',ready);
      ok(!resolved && h.reads()===2 && h.calls.length===1,'hidden reference fetched or resolved');
      const job=h.controller.current;
      projections.push(JSON.stringify([h.calls,job.root.textContent,job.measurement]));
      ok(job.measurement.blocks.length===6 && !job.root.textContent.includes('HIDDEN'),'reservation for hidden parent');
      h.control.dispose();mount.replaceChildren();
    }
    ok(projections[0]===projections[1],'hidden branch changed sequence or geometry');
    h=fixture('正文\n\n![[missing]]',()=>{throw Error('rendered a broken source');});
    h.button.click();await until('visible missing link',()=>h.controller.current?.session.signal.aborted);
    ok(!h.calls.length && !ready() && h.controller.current.status.textContent.includes('找不到嵌入的 Markdown 笔记'),
       'visible missing link not diagnosed');
  });
  await check('both native widths keep the same intrinsic geometry and respect asymmetric margins',async()=>{
    const measurements=[];
    for (const width of [930,336]) {
      h=fixture('普通正文',el=>{el.innerHTML='<h2>题面</h2><p>'+'长段'.repeat(200)+'</p><p>尾题</p>';},width);
      h.button.click();await until('intrinsic width',ready);
      const v=ready();
      ok(Math.abs(v.width-178*96/25.4)<0.25 && Math.abs(v.marginLeft-16*96/25.4)<0.25 &&
         Math.abs(v.marginRight-16*96/25.4)<0.25,'standard physical margins changed');
      measurements.push(JSON.stringify(v));
      h.control.dispose();mount.replaceChildren();
    }
    ok(measurements[0]===measurements[1],'viewport affected layout');
    h=fixture('不同页边距',el=>{el.innerHTML='<p>不同页边距</p>';},340);
    h.button.click();
    const job=h.controller.current;
    job.sheet.style.paddingLeft='20mm';job.sheet.style.paddingRight='12mm';
    await until('custom margins',ready);
    ok(Math.abs(ready().marginLeft-20*96/25.4)<0.25 && Math.abs(ready().marginRight-12*96/25.4)<0.25,'margins overwritten');
    job.sheet.style.paddingRight='18mm';
    await until('column resized',()=>Math.abs(ready()?.width-172*96/25.4)<0.25);
    ok(h.calls.length===1,'margin update rerendered Markdown');
  });
  await check('the projected typed formula waits for real MathJax 4 CHTML and local fonts',async()=>{
    await MathJax.startup.promise;
    ok(Number.parseInt(MathJax.version,10)>=4,'MathJax version');
    h=fixture('正文 $x+?{\\frac{1}{3}}=!{2}$',async(el,md)=>{
      const tex=md.match(/\$([^$]+)\$/)[1];
      ok(!/[?!]\{/.test(tex) && tex.includes('\\underline{\\color{red}{\\frac{1}{3}}}'),'typed math not projected');
      const line=document.createElement('p');line.textContent='正文 ';
      const formula=document.createElement('span');formula.className='math math-inline';line.appendChild(formula);el.appendChild(line);
      const container=await MathJax.tex2chtmlPromise(tex,{...MathJax.getMetricsFor(line,false),display:false});
      formula.append(container);
      document.head.appendChild(MathJax.chtmlStylesheet());
    });
    h.button.click();await until('real formula',ready);
    const job=h.controller.current;
    ok(ready().formulas===1 && document.fonts.status==='loaded' && job.root.querySelector('mjx-mfrac'),'MathJax output or font lost');
    const formula=job.root.querySelector('mjx-container').getBoundingClientRect();
    ok(formula.height>0 && formula.width>0 && ready().records[0].height>=formula.height-1,'formula geometry not settled');
    assertLocalMathJaxResources();
  });
  await check('native fold state never selects minus blocks, ordinary shared notes are not forcibly expanded',async()=>{
    h=fixture('> [!tip]+ 共享\n> 内容\n\n> [!answer]- 正解\n> 可见\n\n> [!solution]- 已隐藏\n> 不出现',(el,md)=>{
      ok(!md.includes('已隐藏'),'solution passed to host');
      el.innerHTML=block('tip','共享','内容')+block('answer','正解','可见');
      for(const node of el.querySelectorAll('.callout')) {
        node.classList.add('is-collapsed');
        node.setAttribute('aria-expanded','false');
        node.querySelector('.callout-content').style.display='none';
      }
    });
    h.button.click();await until('fold scope',ready);
    const root=h.controller.current.root;
    ok(root.querySelector('[data-callout="tip"].is-collapsed') && root.querySelector('[data-callout="answer"]:not(.is-collapsed)'),'native states changed');
    ok(root.querySelector('[data-callout="answer"] .callout-content').getBoundingClientRect().height>0,'answer stayed hidden');
  });
  await check('two expected formulas and an async embed never publish a partial measurement',async()=>{
    let complete;
    h=fixture('两个 $a$ 和 $b$',el=>{
      el.innerHTML='<p><mjx-container style="display:inline-block">a</mjx-container></p><div class="internal-embed">Waiting</div>';
      complete=()=>{
        el.querySelector('p').insertAdjacentHTML('beforeend','<mjx-container style="display:inline-block">b</mjx-container>');
        return el.querySelector('.internal-embed');
      };
    });
    h.button.click();await until('partial',()=>complete);await sleep(280);
    ok(!ready(),'partial formula count committed');
    const embed=complete();await sleep(220);
    ok(!ready(),'placeholder embed committed');
    embed.textContent='准备完毕';embed.classList.add('is-loaded');
    await until('complete embed',ready);
    ok(ready().formulas===2 && ready().blocks.length===2,'missing final asset');
  });
  await check('late native mount and a replacement view cannot reuse the old surface',async()=>{
    let release;
    h=fixture('原文',el=>new Promise(resolve=>{release=()=>{el.innerHTML='<p>OLD_RENDER</p>';resolve();};}));
    h.reading.remove();
    await until('button hidden until native mount',()=>h.button.hidden);
    h.view.containerEl.prepend(h.reading);
    await until('button visible after mount',()=>!h.button.hidden);
    ok(!h.reads()&&!h.calls.length,'mount began prefetch');
    h.button.click();await until('first renderer pending',()=>release);
    const old=h.controller.current, other=document.createElement('div');
    other.className='markdown-preview-view';other.textContent='NEXT_NATIVE';
    h.reading.replaceWith(other);
    await until('old surface removed',()=>!h.controller.current && !old.shell.isConnected);
    obsidian.MarkdownRenderer.render=async(_app,md,el)=>{el.innerHTML='<p>NEW_RENDER</p>';};
    h.button.click();
    await until('second renderer',ready);
    release();await sleep(40);
    ok(!mount.textContent.includes('OLD_RENDER') && h.controller.current.root.textContent==='NEW_RENDER','old task leaked');
    ok(old.session.signal.aborted && !old.measurement,'obsolete layout retained');
    h.control.dispose();
    ok(!other.inert && !h.events.size && !h.owners.size && !mount.querySelector('.mwb-reading-full-toggle'),'owner leaked');
  });
  await check('geometry waits through zero-sized formula and hidden-only input reserves no block',async()=>{
    let formula;
    h=fixture('正文 $x$',el=>{
      el.innerHTML='<p>正文 <mjx-container style="display:none">x</mjx-container></p>';
      formula=el.querySelector('mjx-container');
    });
    h.button.click();await until('pending formula',()=>formula);await sleep(250);
    ok(!ready() && !h.controller.current.session.signal.aborted,'zero-size formula was accepted or failed too early');
    formula.style.display='inline-block';
    await until('formula receives dimensions',ready);
    h.control.dispose();mount.replaceChildren();
    h=fixture('> [!teacher]- 标题\n> > [!answer]- 内层\n> > 私有正文',(_el,text)=>ok(!text.trim(),'hidden content entered native renderer'));
    h.button.click();await until('empty reading result',ready);
    ok(ready().height===0 && !ready().blocks.length && !h.controller.current.root.childNodes.length,'hidden-only placeholder');
  });
  await check('a missing projected bitmap and a broken image cannot be counted as ready',async()=>{
    let add;
    h=fixture('正文\n\n![[figure.png]]',el=>{
      el.innerHTML='<p>正文</p>';
      add=()=>{
        const img=document.createElement('img');
        img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"></svg>');
        el.appendChild(img);
      };
    });
    h.button.click();await until('pending bitmap',()=>add);await sleep(260);
    ok(!ready(),'declared bitmap disappeared');
    add();await until('bitmap appears',ready);
    const {root,sheet}=h.controller.current;
    ok(ready().images===1 && getComputedStyle(sheet).opacity==='1' && getComputedStyle(root).visibility==='visible',
       'final reading tree is not visible');
    root.querySelector('img').src='data:image/png;base64,AA==';
    await until('image error',()=>h.controller.current?.session.signal.aborted);
    ok(!ready() && /图片/.test(h.controller.current.status.textContent),'image error retained a green measurement');
  });
  return results;
}
