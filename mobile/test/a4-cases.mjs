// The host renders the subset used by the fixture. Mathsemble still compiles,
// projects, paginates, serializes and writes through its installed entry point.
export async function runA4Cases({run,ok,equal,until,button}) {
  async function renderMarkdown(_app, markdown, target) {
    const body=String(markdown).replace(/^---\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/,'');
    for (const raw of body.split(/\r?\n/)) {
      const line=raw.trim();
      if (!line || line.startsWith('<!--')) continue;
      const heading=/^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) target.createEl('h'+heading[1].length).innerHTML=heading[2];
      else if (/^<(?:div class="mwb-page-break"|span data-mwb-heading-token)/.test(line))
        target.insertAdjacentHTML('beforeend',line);
      else target.createEl('p').innerHTML=line;
    }
  }
  const modal=()=>document.querySelector('.mwb-mobile-a4');
  const status=()=>modal()?.querySelector('.mwb-mobile-a4-status')?.textContent || '';
  const control=name=>button(modal(),name);
  const ready=async label=>{
    await until(()=>modal()&&(!control('保存独立 HTML').disabled||status().startsWith('排版未完成')),label);
    ok(!control('保存独立 HTML').disabled,status());
    await until(()=>modal().querySelector('iframe')?.contentDocument?.querySelector('.mwb-paper'),label+' iframe');
  };
  const files=(host,extension)=>[...host.nodes.values()].filter(node=>node.extension===extension&&node.path.startsWith('ExamExports/'));
  async function openPreview(host) {
    const view=await host.open();
    view.add(view.index.items[0]);
    button(view.contentEl,'预览 A4').click();
    await ready('student A4');
  }

  await run('installed Android A4 writes separate student and teacher HTML and image PDF outputs',{renderMarkdown},async h=>{
    h.addCard('A',{},'第一问题干 ?{TEACHER_PRIVATE_M5}。\n\n------\n\n第二问依旧保留。');
    await openPreview(h);
    for (const [index,edition] of ['student','teacher'].entries()) {
      if (index) {
        const select=modal().querySelector('select');
        select.value=edition;
        select.dispatchEvent(new Event('change'));
        await ready('teacher A4');
      }
      const paper=modal().querySelector('iframe').contentDocument;
      equal(paper.querySelectorAll('.mwb-paper').length,2,'forced A4 page break');
      equal(paper.querySelector('.mwb-question-index')?.textContent,'1.','global numbers on by default');
      equal(paper.body.textContent.includes('TEACHER_PRIVATE_M5'),edition==='teacher','preview answer isolation');
      control('保存独立 HTML').click();
      await until(()=>files(h,'html').length===index+1&&!control('保存独立 HTML').disabled,'HTML saved '+status());
      const savedHtml=files(h,'html').at(-1).content;
      equal(savedHtml.includes('TEACHER_PRIVATE_M5'),edition==='teacher','offline HTML answer isolation');
      ok(savedHtml.includes('第二问依旧保留'),'second page content retained');
      control('保存 PDF（试验）').click();
      await until(()=>files(h,'pdf').length===index+1&&!control('保存 PDF（试验）').disabled,'PDF saved');
      const pdf=files(h,'pdf').at(-1).content;
      const pdfSource=new TextDecoder().decode(pdf);
      ok(pdfSource.startsWith('%PDF-1.4\n')&&pdfSource.endsWith('%%EOF\n'),'binary PDF framing');
      ok(pdfSource.includes('/Count 2')&&pdfSource.includes('/MediaBox [0 0 595.275591 841.889764]'),'PDF physical page count and size');
      ok(!control('打开已保存的 PDF').hidden,'saved PDF handoff');
      const records=[...h.nodes.values()].filter(node=>node.path.startsWith('Mathsemble/导出记录/')&&node.extension==='json');
      ok(records.some(node=>JSON.parse(node.content).artifacts.some(artifact=>
        artifact.kind==='pdf'&&artifact.edition===edition&&artifact.state==='saved'&&artifact.pages===2)),'saved PDF audit record');
    }
    document.dispatchEvent(new Event('pause'));
    ok(!modal(),'Android pause removed the teacher preview');
  });

  await run('Android switches question numbers in the open A4 preview and saved HTML',
    {renderMarkdown,showQuestionNumbers:false,embeddedCardDisplay:{showTitle:false}},async h=>{
    h.addCard('A',{},'# 不显示的卡内标题\n\n题干 ?{PRIVATE_ANSWER}。');
    await openPreview(h);
    const paper=()=>modal()?.querySelector('iframe')?.contentDocument;
    const tab=h.instance.settingTab;
    tab.display();
    const box=tab.containerEl.querySelector('input[aria-label="显示自动题号"]');
    ok(!box.checked&&!paper().querySelector('.mwb-question-index,.mwb-auto-question-number'),'disabled preference not respected');
    control('保存独立 HTML').click();
    await until(()=>files(h,'html').length===1&&!control('保存独立 HTML').disabled,'HTML saved');
    const saved=new DOMParser().parseFromString(files(h,'html')[0].content,'text/html');
    ok(saved.body.textContent.includes('题干')&&!saved.querySelector('.mwb-question-index,.mwb-auto-question-number'),'hidden number in saved HTML');
    box.click();
    await until(()=>!box.disabled&&paper()?.querySelector('.mwb-question-index')?.textContent==='1.','reenable numbers');
    const stored=await h.instance.loadData();
    equal(stored.showQuestionNumbers,true,'global numbers setting saved');
    equal(stored.assemblySettings.questionRoots,['题库'],'preserve source roots');
    equal(stored.embeddedCardDisplay,{showTitle:false},'preserve embedded title preference');
    ok(!paper().body.textContent.includes('不显示的卡内标题'),'number toggle should not reveal the card title');
    document.dispatchEvent(new Event('pause'));
  });

  await run('Android A4 title and contents are independent for the current preview and its PDF',{renderMarkdown},async h=>{
    h.addCard('A',{},'求集合的交集 ?{PRIVATE_ANSWER}。');
    const view=await h.open();
    view.arrangementSectionInput.value='集合运算';
    button(view.contentEl,'加入分区').click();
    await until(()=>view.plan.entries[0]?.kind==='section','section added before the question');
    view.add(view.index.items[0]);
    const plan=JSON.stringify(view.plan);
    const preview=()=>button(view.contentEl,'预览 A4').click();
    const page=()=>modal().querySelector('iframe').contentDocument;
    const option=name=>modal().querySelector('input[aria-label="'+name+'"]');
    preview();
    await ready('initial options');
    const title=option('显示文档标题'),toc=option('生成目录');
    ok(title.checked&&!toc.checked,'title only by default');
    const check=(hasTitle,hasToc)=>{
      const doc=page(),papers=doc.querySelectorAll('.mwb-paper');
      equal(papers.length,hasToc?2:1,'one content page and optional contents page');
      const titles=[...doc.querySelectorAll('.mwb-paper h1')].filter(node=>node.textContent.trim()===view.plan.title);
      equal(titles.length,hasTitle?1:0,'no duplicate or hidden document title');
      if (hasTitle) ok(papers[0].contains(titles[0]),'title on first page');
      equal(doc.querySelectorAll('.mwb-toc-page').length,hasToc?1:0,'contents pages');
      if (hasToc) {
        equal(papers[0].querySelector('.mwb-toc-label').textContent.trim(),'集合运算','section listed once');
        equal(papers[0].querySelector('.mwb-toc-number').textContent.trim(),'2','contents count toward page numbers');
      }
      ok(papers[papers.length-1].textContent.includes('集合运算'),'section remains in the handout');
    };
    check(true,false);
    title.click();
    ok(control('保存 PDF（试验）').disabled&&!modal().querySelector('iframe'),'changing title drops prior preview immediately');
    await ready('neither title nor contents');
    check(false,false);
    toc.click();
    await ready('contents only');
    check(false,true);
    ok(!page().body.textContent.includes('PRIVATE_ANSWER'),'no teacher answer in student contents or body');
    control('保存 PDF（试验）').click();
    ok(title.disabled&&toc.disabled,'page options locked while saving');
    await until(()=>files(h,'pdf').length&&!control('保存 PDF（试验）').disabled,'PDF with contents saved',7000);
    ok(new TextDecoder().decode(files(h,'pdf')[0].content).includes('/Count 2'),'PDF includes contents page');
    const record=[...h.nodes.values()].find(node=>node.path.startsWith('Mathsemble/导出记录/')&&node.extension==='json');
    const settings=JSON.parse(record.content).settings;
    equal([settings.includeTitle,settings.includeToc],[false,true],'record matches rendered options');
    title.click();
    ok(control('打开已保存的 PDF').hidden,'old PDF link cleared when options change');
    await ready('title and contents');
    check(true,true);
    const edition=modal().querySelector('select');
    edition.value='teacher';
    edition.dispatchEvent(new Event('change'));
    await ready('teacher title and contents');
    check(true,true);
    ok(page().body.textContent.includes('PRIVATE_ANSWER'),'teacher body restored after switching edition');
    equal(JSON.stringify(view.plan),plan,'page options leave the assembly untouched');
    control('返回编排').click();
    preview();
    await ready('reopened preview');
    check(true,false);
  });

  await run('installed Android A4 cancels before writing and rejects a stale preview',{renderMarkdown},async h=>{
    const source=h.addCard('A',{},'保留题目 ?{教师答案}。');
    await openPreview(h);
    const read=h.app.vault.read;
    h.app.vault.read=node=>node===source?new Promise(()=>{}):read(node);
    control('保存 PDF（试验）').click();
    control('取消导出').click();
    await until(()=>status().includes('已取消 PDF 导出'),'export cancellation');
    equal(files(h,'pdf').length,0,'cancelled export creates no file');
    h.app.vault.read=read;
    await h.app.vault.modify(source,source.content+'\n已同步的新内容。');
    ok(control('保存 PDF（试验）').disabled&&status().includes('素材已变化'),'stale source blocks export');
    ok(!modal().querySelector('iframe'),'stale snapshot removed');
  });

  await run('installed Android A4 preserves double-column and trial layout through HTML save',{renderMarkdown},async h=>{
    h.addCard('A',{},'保留第一个版芯的内容。\n\n------\n\n保留第二个版芯的内容。');
    await openPreview(h);
    for (const [index,layout] of ['two-column','trial'].entries()) {
      const select=modal().querySelectorAll('select')[1];
      select.value=layout;
      select.dispatchEvent(new Event('change'));
      await ready(layout+' A4');
      const page=modal().querySelector('iframe').contentDocument;
      const sections=[...page.querySelectorAll('.mwb-paper')];
      equal(sections.length,2,'fixed page count '+layout);
      equal(sections.map(section=>section.querySelectorAll('.mwb-paper-body').length),
        layout==='two-column'?[2,2]:[1,1],'paper bodies '+layout);
      equal(sections.map(section=>!!section.querySelector('.mwb-trial-header')),
        layout==='trial'?[true,false]:[false,false],'trial header on first paper only');
      control('保存独立 HTML').click();
      await until(()=>files(h,'html').length===index+1&&!control('保存独立 HTML').disabled,'layout HTML saved');
      const saved=files(h,'html').at(-1).content;
      const snapshot=new DOMParser().parseFromString(saved,'text/html');
      equal(snapshot.querySelector('.mwb-export-doc').dataset.mwbLayout,layout,'saved layout');
      equal(snapshot.querySelectorAll('.mwb-paper').length,2,'saved paper count');
    }
  });
}
