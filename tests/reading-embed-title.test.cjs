'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {runChromeDocument}=require('./helpers/run-chromium.cjs');
const markdown=require('../src/assembly-markdown.cjs');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&fs.existsSync(p));

function check(watch, preferences) {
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
  results.push(...checkFilenames(watch,preferences));
  const output=document.createElement('pre');output.id='mwb-test-results';output.textContent=JSON.stringify(results);document.body.append(output);
}

function checkFilenames(watch, preferences) {
  const results=[];
  const viewRoot=document.createElement('div');
  const lessonHeading=document.createElement('h5');
  lessonHeading.textContent='独立题组';
  viewRoot.append(lessonHeading);
  document.body.append(viewRoot);
  const cache=type=>({
    frontmatter:{type,source:'高中同步讲义 M58 思考链 6：从对称性出发推导离散型随机变量的概率分布',difficulty:3},
    headings:[{level:5,heading:'卡内题标',position:{start:{line:1}}}],
    sections:[{type:'paragraph',position:{start:{line:3}}}]
  });
  const card=cache('题卡'),knowledge=cache('知识点'),bare={frontmatter:{type:'题卡'}};
  const files={Q:{path:'题库/Q.md',cache:card},K:{path:'知识/K.md',cache:knowledge},B:{path:'题库/B.md',cache:bare}};
  const metadataCache={getFirstLinkpathDest:target=>files[target],getFileCache:file=>file.cache};
  function embed(parent, src) {
    const node=document.createElement('div');
    node.className='internal-embed markdown-embed';
    node.setAttribute('src',src);
    node.innerHTML='<div class="embed-title markdown-embed-title"></div><div class="markdown-embed-content"><div class="markdown-preview-sizer"><div class="el-h5"><h5 data-heading="卡内题标">卡内题标</h5></div><p>题干</p></div></div><div class="markdown-embed-link" role="button" tabindex="0">打开原文</div>';
    const title=node.querySelector('.markdown-embed-title'),heading=node.querySelector('h5');
    title.textContent=src.split('#')[0];
    if(src==='B') heading.remove();
    parent.append(node);
    return {node,title,heading,content:node.querySelector('.markdown-embed-content'),link:node.querySelector('.markdown-embed-link')};
  }
  const whole=embed(viewRoot,'Q'),nestedKnowledge=embed(whole.content,'K'),nestedCard=embed(nestedKnowledge.content,'Q');
  const repeated=embed(viewRoot,'Q'),noHeading=embed(viewRoot,'B'),course=embed(viewRoot,'Q#课程视图 1');
  const section=embed(viewRoot,'Q#解题方法'),block=embed(viewRoot,'Q#^片段');
  const visible=element=>element.getClientRects().length>0;
  const view={containerEl:viewRoot,file:{path:'讲义.md'}};
  const old={showTitle:false,metaSelections:{reading:['difficulty','source'],student:[],teacher:['difficulty']}};
  const meta=e=>e.content.querySelector(':scope > .markdown-preview-sizer .mwb-embedded-meta');
  const combined='（★★★，同步M58·思考链6）';
  const upgraded=preferences(old);
  results.push({name:'old preferences keep chosen headings and fields, with filenames shown',
    passed:preferences().showFilename===true && upgraded.showFilename===true && upgraded.showTitle===false &&
      JSON.stringify(upgraded.metaSelections)===JSON.stringify(old.metaSelections) && !Object.hasOwn(old,'showFilename')});
  for(const showFilename of [true,false]) for(const showTitle of [true,false]) {
    const prefs=preferences({...old,showFilename,showTitle});
    const controller=watch(view,{metadataCache},prefs);
    const named=[whole,nestedCard,repeated,noHeading,course,section,block];
    const filenameState=named.every(e=>visible(e.title)===showFilename && !!e.title.textContent && visible(e.link));
    const headingState=[whole,nestedCard,repeated].every(e=>visible(e.heading)===showTitle);
    const knowledgeState=visible(nestedKnowledge.title)&&visible(nestedKnowledge.heading)&&visible(lessonHeading);
    const sectionState=[section,block].every(e=>visible(e.heading)&&!meta(e));
    const metadataState=[whole,nestedCard,repeated,course].every(e=>
      meta(e)?.textContent===combined && meta(e).parentElement.matches('p') &&
      meta(e).parentElement.textContent === combined+'题干' && !e.heading.contains(meta(e))) &&
      !meta(noHeading) && !meta(nestedKnowledge);
    controller.dispose();
    results.push({name:`native filename ${showFilename}, card H5 ${showTitle} across whole, nested and excerpt embeds`,
      passed:filenameState && headingState && knowledgeState && sectionState && metadataState &&
        named.every(e=>visible(e.title)) && visible(whole.heading) && !meta(whole)});
  }
  const controller=watch(view,{metadataCache},preferences({showFilename:false}));
  const initiallyHidden=!visible(whole.title);
  whole.node.setAttribute('src','K');
  controller.refreshFile(files.Q);
  const restoredOnReuse=visible(whole.title);
  whole.node.setAttribute('src','Q');
  controller.refreshFile(files.K);
  const hiddenAgain=!visible(whole.title);
  controller.dispose();
  results.push({name:'recycling an embed for a knowledge note and unloading restore its filename',
    passed:initiallyHidden && restoredOnReuse && hiddenAgain && visible(whole.title)});
  const prompt=whole.content.querySelector('p');
  const number=document.createElement('span');number.className='mwb-question-index';number.textContent='2.';prompt.prepend(number);
  const stale=whole.content.cloneNode(false);stale.append(whole.content.firstElementChild.cloneNode(true));
  stale.style.display='none';whole.content.before(stale);
  const live=watch(view,{metadataCache},preferences(old));
  const afterNumber=number.nextSibling===meta(whole) && prompt.textContent==='2.'+combined+'题干' &&
    !stale.querySelector('.mwb-embedded-meta');
  const prior=meta(whole),replacement=document.createElement('p');replacement.textContent='更新后的题干';prompt.replaceWith(replacement);
  live.refreshFile(files.Q);
  const reattached=meta(whole)===prior && replacement.firstChild===prior && !prompt.contains(prior);
  card.headings[0].heading='（1）解答 ?{2}';
  whole.heading.dataset.heading=card.headings[0].heading;
  const formula=document.createElement('span');formula.className='math';formula.textContent='x²';whole.heading.replaceChildren(formula);
  live.refreshFile(files.Q);
  const inlineHeading=whole.heading.contains(prior) && prior.nextSibling===formula && replacement.textContent==='更新后的题干';
  live.dispose();
  results.push({name:'one pair of inline fields follows an existing number and survives DOM replacement without duplicating the prompt',
    passed:afterNumber && reattached && inlineHeading && whole.heading.firstChild===formula && !meta(whole)});
  card.headings[0].heading='卡内题标';whole.heading.dataset.heading='卡内题标';whole.heading.textContent='卡内题标';
  const sizer=whole.content.querySelector('.markdown-preview-sizer');
  const drawing=document.createElement('div');drawing.className='el-div';drawing.innerHTML='<span class="math">图</span>';
  const solution=document.createElement('div');solution.className='el-blockquote';solution.innerHTML='<blockquote><div class="callout" data-callout="solution">解析</div></blockquote>';
  replacement.before(solution,drawing);
  const blocks=watch(view,{metadataCache},preferences(old)),marker=meta(whole);
  for(let i=0;i<3;i++) blocks.refreshFile(files.Q);
  const diagram=marker.parentElement===drawing && marker.nextElementSibling?.matches('.math') && !solution.contains(marker);
  const list=document.createElement('div');list.className='el-ol';list.innerHTML='<ol><li><p>第一问</p></li></ol>';
  drawing.replaceWith(list);blocks.refreshFile(files.Q);
  const inList=marker.parentElement===list.querySelector('li > p') && marker.nextSibling.textContent==='第一问';
  replacement.remove();list.remove();blocks.refreshFile(files.Q);
  const omitted=!sizer.contains(marker);
  blocks.dispose();results.push({name:'block-first prompts and numbered lists get a single prefix outside formulas and never inside solutions',
    passed:diagram && inList && omitted});
  const numbered=document.createElement('p');sizer.append(numbered);
  let restored=true,typed=true;
  for(const [text,prefix] of [['2．求值','2．'],['12. 求证','12.'],['3.14 是近似值',''],['（1）第一问','']]) {
    numbered.textContent=text;
    const sourceNode=numbered.firstChild,controller=watch(view,{metadataCache},preferences(old));
    for(let i=0;i<3;i++) controller.refreshFile(files.Q);
    typed &&= numbered.textContent===prefix+combined+text.slice(prefix.length);
    controller.dispose();
    restored &&= numbered.childNodes.length===1 && numbered.firstChild===sourceNode && sourceNode.data===text;
  }
  const link=document.createElement('a'),equation=document.createElement('span');
  link.href='#原文';link.textContent='3、';equation.className='math';equation.textContent='y²';numbered.replaceChildren(link,equation);
  const linked=watch(view,{metadataCache},preferences(old)),ordered=link.nextSibling===meta(whole) && meta(whole).nextSibling===equation;
  linked.dispose();
  results.push({name:'explicit numbers precede metadata; decimals, subquestions, links and original text nodes survive toggling',
    passed:typed && restored && ordered && numbered.firstChild===link && link.nextSibling===equation});
  viewRoot.remove();
  return results;
}

test('native embed filenames, H5 visibility and sole prompts during host rendering',async t=>{
  if(!chrome){if(process.env.CI)throw Error('Chrome required');t.skip('Set CHROME_PATH');return;}
  const source=fs.readFileSync(path.join(__dirname,'../src/plugin.js'),'utf8');
  const watcher=source.slice(source.indexOf('function mwbEmbeddedCardDisplay('),source.indexOf('function mwbEmbeddedSettingsTab('));
  const fields=source.slice(source.indexOf('const { META_FIELDS, MODE_DEFAULTS'),source.indexOf('const { documentChunks,'));
  const css=fs.readFileSync(path.join(__dirname,'../styles.css'),'utf8');
  const script='const questionPrefix='+markdown.questionPrefix+';const mwbAssemblyMarkdown={questionPrefix,stemInHeading:'+markdown.stemInHeading+'};const isQuestion=meta=>meta?.type==="题卡";'+fields+watcher+checkFilenames+';('+check+')(mwbWatchEmbeddedCards,mwbEmbeddedCardDisplay);';
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mathsemble-embed-reading-'));
  try{
    const file=path.join(dir,'index.html');fs.writeFileSync(file,'<meta charset="utf-8"><style>'+css+'</style><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script>');
    const results=await runChromeDocument(chrome,file,path.join(dir,'profile'));
    for(const row of results)await t.test(row.name,()=>assert.equal(row.passed,true));
    assert.equal(results.length,18);
  }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
