'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const markdown=require('../src/assembly-markdown.cjs');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&fs.existsSync(p));

function check(watch) {
  const results=[];
  for(const [name,title,sections,callouts,expectedStem] of [
    ['sole prose H5 plus answer','描述图中的变化',['callout'],['answer'],true],
    ['two hidden solutions','描述图中的变化',['callout','callout'],['solution','answer'],true],
    ['sole H5 with no later section','描述图中的变化',[],[],true],
    ['unmounted later paragraph','单元复习',['paragraph'],[],false],
    ['deferred callout mount','单元复习',['callout'],[],true],
    ['other callout with independent text','单元复习',['callout'],['note'],false],
    ['known heading prompt with visible text','（1）填入 ?{4}',['paragraph'],[],true],
    ['note inside answer remains private','描述图中的变化',['callout'],['answer/note'],true],
  ]) {
    const root=document.createElement('div');document.body.append(root);
    // The entire embed can itself sit in a handout callout. Only descendants
    // of this card should count when checking for a separately readable body.
    root.className='callout';
    root.innerHTML='<div class="internal-embed markdown-embed" src="Q"><div class="markdown-embed-content"><div class="markdown-preview-sizer"><div class="el-h5"><h5></h5></div></div></div></div>';
    const sizer=root.querySelector('.markdown-preview-sizer'),heading=sizer.querySelector('h5');heading.dataset.heading=title;heading.textContent=title;
    const addCallout=type=>{let parent=sizer;for(const part of type.split('/')){const node=document.createElement('div');node.className='callout';node.dataset.callout=part;parent.append(node);parent=node;}};
    for(const type of callouts)addCallout(type);
    const position=line=>({start:{line},end:{line}}),card={path:'题库/Q.md'};
    const cache={frontmatter:{type:'题卡'},headings:[{level:5,heading:title,position:position(4)}],
      sections:['yaml','heading',...sections].map((type,i)=>({type,position:position(i<2?i*4:i+4)}))};
    const controller=watch({containerEl:root,file:{path:'讲义.md'}},{metadataCache:{getFirstLinkpathDest:()=>card,getFileCache:()=>cache}},
      {showTitle:false,metaSelections:{reading:[]}});
    const correct=()=>heading.classList.contains('mwb-embed-stem')===expectedStem&&heading.classList.contains('mwb-embed-hide-heading')!==expectedStem;
    let passed=correct();
    if(name==='deferred callout mount'){
      addCallout('note');controller.refreshFile(card);
      passed=passed&&heading.classList.contains('mwb-embed-hide-heading')&&!heading.classList.contains('mwb-embed-stem');
    }
    controller.dispose();results.push({name,passed});root.remove();
  }
  const root=document.createElement('div');document.body.append(root);
  root.innerHTML='<div class="internal-embed markdown-embed" src="Q"><div class="markdown-embed-content"><div class="markdown-preview-sizer"><div class="el-h5"><h5 data-heading="题名">题名</h5></div></div></div></div>';
  const file={path:'题库/Q.md'},heading=root.querySelector('h5');
  let resolved=null,cache=null;
  const controller=watch({containerEl:root,file:{path:'讲义.md'}},{metadataCache:{getFirstLinkpathDest:()=>resolved,getFileCache:()=>cache}},
    {showTitle:false,metaSelections:{reading:[]}});
  resolved=file;
  controller.refreshFile(file);
  cache={frontmatter:{type:'题卡'},headings:[{level:5,heading:'题名',position:{start:{line:1}}}],
    sections:[{type:'paragraph',position:{start:{line:3}}}]};
  controller.refreshFile(file);
  const decorated=heading.classList.contains('mwb-embed-hide-heading');
  cache.frontmatter={type:'知识点'};
  controller.refreshFile(file);
  results.push({name:'late link resolution, metadata indexing and change of note type',passed:decorated&&!heading.classList.contains('mwb-embed-hide-heading')});
  controller.dispose();root.remove();
  const output=document.createElement('pre');output.id='mwb-test-results';output.textContent=JSON.stringify(results);document.body.append(output);
}

test('native embed title visibility keeps sole prompts through asynchronous host rendering',async t=>{
  if(!chrome){if(process.env.CI)throw Error('Chrome required');t.skip('Set CHROME_PATH');return;}
  const source=fs.readFileSync(path.join(__dirname,'../src/plugin.js'),'utf8');
  const watcher=source.slice(source.indexOf('function mwbWatchEmbeddedCards('),source.indexOf('function mwbEmbeddedSettingsTab('));
  const script='const questionPrefix='+markdown.questionPrefix+';const mwbAssemblyMarkdown={stemInHeading:'+markdown.stemInHeading+'};const isQuestion=meta=>meta?.type==="题卡",formatMeta=()=>[];'+watcher+';('+check+')(mwbWatchEmbeddedCards);';
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-embed-reading-'));
  try{
    const file=path.join(dir,'index.html');fs.writeFileSync(file,'<meta charset="utf-8"><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>');
    const results=await runChromeDocument(chrome,file,path.join(dir,'profile'));
    for(const row of results)await t.test(row.name,()=>assert.equal(row.passed,true));
    assert.equal(results.length,9);
  }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
