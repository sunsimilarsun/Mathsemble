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
