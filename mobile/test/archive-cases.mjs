/** Runs against the install bundle in the shared Chromium Obsidian adapter. */
export async function runArchiveCases({run,ok,equal,until,button}) {
  const encode = new TextEncoder(), decode = new TextDecoder('utf-8',{ignoreBOM:true});
  const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    byte => byte.toString(16).padStart(2,'0')).join('');
  await run('mobile usage ledger writes historical bytes and refreshes scoped eligibility',{},async h=>{
    const file=h.addCard('A',{},'给甲班讲授的原题。😀');
    h.addCard('B',{},'同一题库的另一题。');
    const view=await h.open();
    view.add(view.index.items.find(item=>item.id==='A'));
    Object.assign(view.usageFilter,{classId:'甲班',courseId:'方程',mode:'unused',days:30});
    await view.refreshUsage();
    equal(view.usageIndex().items.map(i=>i.id),['A','B'],'initial eligible cards');
    button(view.contentEl,'实际使用账本').click();
    await until(()=>view.usageModal && !view.usageModal.busy,'opened usage ledger');
    const modal=view.usageModal;
    const register=button(modal.contentEl,'确认登记本次使用');
    ok(register.disabled,'register without confirmation preparation');
    button(modal.contentEl,'核对本次登记').click();
    await until(()=>!register.disabled,'ready to record actual usage');
    register.click();
    await until(()=>view.usageState==='ready' && view.usageLedger?.activeEvents.length===1,'usage refreshed after record');
    equal(view.usageIndex().items.map(i=>i.id),['B'],'taught card removed by scoped filter');
    const [event]=view.usageLedger.activeEvents;
    equal(event.items[0].markdown,file.content,'historical bytes');
    equal(event.items[0].revisionSha256,await sha(encode.encode(file.content)),'Web Crypto comparison');
    await until(()=>button(modal.contentEl,'撤销这次登记')&&!modal.busy,'history available');
    button(modal.contentEl,'撤销这次登记').click();
    await until(()=>view.usageState==='ready' && view.usageLedger?.revokedEventIds.includes(event.eventId),'usage refreshed after revoke');
    equal(view.usageIndex().items.map(i=>i.id),['A','B'],'revoked card eligible again');
    equal(view.usageLedger.events.length,2,'append-only ledger');
  });

  await run('mobile material package saves, stages after a file picker pause and imports mapped bytes',{},async h=>{
    const assetPath='题库/题图.png', bytes=Uint8Array.of(0,1,63,128,222,255);
    h.file(assetPath,bytes);
    const source=h.addCard('A',{},'原题 😀 ![[题库/题图.png]]');
    const view=await h.open();
    view.add(view.index.items[0]);
    button(view.contentEl,'题库诊断与入库').click();
    await until(()=>view.libraryModal && !view.libraryModal.busy,'library modal');
    const modal=view.libraryModal;
    button(modal.contentEl,'材料包').click();
    button(modal.contentEl,'封装当前编排').click();
    await until(()=>modal.transfer?.files.length===3&&!modal.busy,'source, image, and plan packed');
    button(modal.contentEl,'保存材料包 JSON 到库内').click();
    await until(()=>!modal.busy&&[...h.nodes.keys()].some(path=>path.startsWith('Mathsemble/材料包/')&&path.endsWith('.json')),
      'vault package saved');
    const output=[...h.nodes.values()].find(file=>file.path.startsWith('Mathsemble/材料包/')&&file.extension==='json');
    const stored=await h.app.vault.readBinary(output);
    const saved=JSON.parse(decode.decode(stored));
    const image=saved.files.find(row=>row.path===assetPath);
    equal(image.sha256,await sha(bytes),'attachment checksum');
    const picker=modal.packageFile;
    document.dispatchEvent(new Event('pause'));
    ok(!modal.closed,'system picker backgrounding must not close material dialog');
    const files=new DataTransfer();
    files.items.add(new File([stored],'saved.json',{type:'application/json'}));
    picker.files=files.files;
    modal.idMap.value=JSON.stringify({A:'A-imported'});
    button(modal.contentEl,'将此材料包暂存待入库').click();
    await until(()=>!modal.busy&&modal.batch?.status==='staged','picker file read and staged');
    const target=modal.batch.files.find(row=>row.kind==='asset').targetPath;
    ok(!h.nodes.has(target),'staging cannot create final attachment');
    modal.confirm.checked=true;
    modal.confirm.dispatchEvent(new Event('change'));
    button(modal.contentEl,'确认入库').click();
    await until(()=>!modal.busy&&h.nodes.has(target),'create-only material import');
    equal([...new Uint8Array(await h.app.vault.readBinary(h.nodes.get(target)))],[...bytes],'restored attachment');
    ok(source.content.includes('[[题库/题图.png]]'),'original material kept');
  });

  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=2;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#b21c38';ctx.fillRect(0,0,2,2);
  const png=canvas.toDataURL();
  await run('mobile A4 HTML archive carries the exact frozen image once', {
    renderMarkdown: async (_app,markdown,root)=>{
      const lines=markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').split('\n');
      for(const line of lines){
        if(!line.trim())continue;
        const heading=/^(#{1,5})\s+(.+)$/.exec(line);
        if(heading){
          const el=root.ownerDocument.createElement('h'+heading[1].length);
          el.innerHTML=heading[2];root.append(el);
        }else if(/^<span data-mwb-heading-token=/.test(line)){
          const token=root.ownerDocument.createElement('template');
          token.innerHTML=line;root.append(token.content);
        }else{
          const el=root.ownerDocument.createElement('p');root.append(el);
          if(line.includes('ARCHIVE_IMAGE')){
            el.textContent='归档题图';
            const img=root.ownerDocument.createElement('img');
            img.src=png;img.width=12;img.height=12;el.append(img);
          }else el.textContent=line;
        }
      }
    }
  },async h=>{
    h.addCard('A',{},'ARCHIVE_IMAGE');
    const view=await h.open();
    view.add(view.index.items[0]);
    button(view.contentEl,'预览 A4').click();
    await until(()=>{
      const modal=document.querySelector('.mwb-mobile-a4');
      const save=modal&&button(modal,'保存独立 HTML');
      if(modal?.querySelector('[role="status"]')?.textContent.startsWith('排版未完成'))
        throw Error(modal.querySelector('[role="status"]').textContent);
      return save&&!save.disabled;
    },'A4 preview ready',7000);
    const modal=document.querySelector('.mwb-mobile-a4');
    modal.querySelector('input[aria-label="同时归档媒体与原文"]').checked=true;
    button(modal,'保存独立 HTML').click();
    await until(()=>[...h.nodes.keys()].some(path=>path.startsWith('Mathsemble/材料归档/')&&path.endsWith('/manifest.json')),
      'A4 archive written',7000);
    const file=[...h.nodes.values()].find(node=>node.path.startsWith('Mathsemble/材料归档/')&&node.path.endsWith('/manifest.json'));
    const manifest=JSON.parse(await h.app.vault.read(file));
    equal(manifest.state,'complete','archive state');
    const media=manifest.resources.resources;
    equal(media.length,1,'one captured image');
    const original=Uint8Array.from(atob(png.split(',')[1]),byte=>byte.charCodeAt(0));
    equal(media[0].sha256,await sha(original),'frozen source digest');
    const stored=await h.app.vault.readBinary(h.nodes.get(file.path.replace('manifest.json',media[0].archivePath)));
    equal([...new Uint8Array(stored)],[...original],'persisted frozen source bytes');
  });
}
