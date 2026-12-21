'use strict';

// This adapter owns the small in-pane UI only. A viewport resize applies one
// transform outside the fixed-width flow, without touching the committed sizes.
module.exports = function createReadingView({Session,notice}) {
  return class FullReadingView {
    constructor(view,plugin,changed) {
      this.view=view;
      this.plugin=plugin;
      this.changed=changed;
      this.current=null;
      this.button=view.addAction('book-open-text','全文渲染',()=>this.toggle());
      this.button.classList.add('mwb-reading-full-toggle');
      this.label('全文渲染');
    }
    label(text) {
      this.button.textContent=text;
      this.button.setAttribute('title',text);
      this.button.setAttribute('aria-label',text);
      this.button.setAttribute('aria-pressed',String(!!this.current));
    }
    sync(reading,hidden) {
      if (this.current && (hidden || reading!==this.current.reading || !this.valid(this.current))) this.close(false);
      this.button.hidden=hidden || !reading;
    }
    valid(ui) {
      return this.current===ui && this.view.getMode?.()==='preview' &&
        this.view.file===ui.file && this.view.file?.path===ui.path && ui.reading.isConnected &&
        ui.shell.isConnected && this.view.containerEl.contains(ui.reading);
    }
    toggle() {
      if (this.current) { this.close(); return; }
      const {file,containerEl}=this.view;
      const reading=containerEl.querySelector('.markdown-preview-view');
      if (!reading?.isConnected || !file || this.view.getMode?.()!=='preview') return;
      const doc=reading.ownerDocument, host=reading.parentElement;
      const make=(parent,tag,cls,text='')=>{
        const el=doc.createElement(tag);
        el.className=cls;
        if(text) el.textContent=text;
        parent.appendChild(el);
        return el;
      };
      const shell=make(host,'section','mwb-reading-full');
      shell.setAttribute('aria-label','A4 连续全文');
      const bar=make(shell,'div','mwb-reading-full-bar');
      const status=make(bar,'span','mwb-reading-full-status','正在读取全文…');
      status.setAttribute('role','status');
      const back=make(bar,'button','mwb-reading-full-back','取消');
      back.type='button';
      back.onclick=()=>this.close();
      const viewport=make(shell,'div','mwb-reading-full-scroll');
      viewport.tabIndex=0;
      viewport.setAttribute('aria-label','连续正文');
      const frame=make(viewport,'div','mwb-reading-full-frame');
      const sheet=make(frame,'div','mwb-reading-full-paper');
      const root=make(sheet,'article','mwb-reading-full-flow mwb-typography markdown-rendered');
      const ui=this.current={file,path:file.path,reading,doc,host,shell,back,status,viewport,frame,sheet,root,
        nativeInert:reading.inert,relative:doc.defaultView.getComputedStyle(host).position==='static',
        get measurement(){return this.session?.measurement;}};
      if(ui.relative) host.classList.add('mwb-reading-full-host');
      reading.classList.add('mwb-reading-full-native');
      reading.inert=true;
      shell.setAttribute('aria-busy','true');
      sheet.inert=true;
      this.label('取消渲染');
      shell.onkeydown=e=>{
        if(e.key==='Escape' && this.current===ui){e.stopPropagation();e.preventDefault();this.close();}
      };
      ui.resize=()=>this.fit(ui);
      if (doc.defaultView.ResizeObserver) {
        ui.windowSize=new doc.defaultView.ResizeObserver(ui.resize);
        ui.windowSize.observe(viewport);
      } else doc.defaultView.addEventListener('resize',ui.resize);
      this.changed();
      const failed=error=>{
        if(this.current!==ui) return;
        if(!this.valid(ui) || error?.name==='AbortError') {this.close();return;}
        ui.session?.stop();
        status.textContent='全文渲染未完成。'+(error?.message || '请检查正文和资源后重试。');
        shell.setAttribute('aria-busy','false');
        frame.remove();
        back.textContent='返回阅读';
        this.label('返回阅读');
      };
      try {
        ui.session=new Session({plugin:this.plugin,view:this.view,root,sheet,live:()=>this.valid(ui),failed,
          onChange:()=>{
            if(this.current!==ui) return;
            this.close();
            notice('正文或嵌入文件已变化，请重新点击「全文渲染」。');
          },
          progress:text=>{
            if(!this.valid(ui)) return;
            sheet.inert=true;
            shell.setAttribute('aria-busy','true');
            if(status.textContent!==text) status.textContent=text;
          },
          ready:value=>{
            if (!this.valid(ui)) return;
            this.fit(ui);
            status.textContent='全文已就绪 · '+value.blocks.length+' 块 · A4 连续阅读';
            back.textContent='返回阅读';
            this.label('返回阅读');
            shell.setAttribute('aria-busy','false');
            sheet.inert=false;
          }});
        ui.session.start().catch(failed);
        // Escape and scrolling work immediately, without another pointer click.
        if (this.valid(ui)) viewport.focus({preventScroll:true});
      } catch (error) {failed(error);}
    }
    fit(ui) {
      if(!this.valid(ui) || !ui.measurement) return;
      const {paperWidth,paperHeight,scrollWidth}=ui.measurement;
      const width=ui.viewport.clientWidth;
      if (!(width>0 && paperWidth>0)) return;
      const scale=Math.min(1,width/paperWidth);
      const top=ui.viewport.scrollTop/(ui.scale||1);
      ui.sheet.style.transform='scale('+scale+')';
      ui.frame.style.width=(scrollWidth*scale)+'px';
      ui.frame.style.height=Math.ceil(paperHeight*scale)+'px';
      ui.viewport.scrollTop=top*scale;
      ui.scale=scale;
    }
    close(refresh=true) {
      const ui=this.current;
      if(!ui) return;
      const restoreFocus=refresh && this.valid(ui) && ui.shell.contains(ui.doc.activeElement);
      this.current=null;
      ui.windowSize?.disconnect();
      ui.doc.defaultView.removeEventListener('resize',ui.resize);
      ui.shell.remove();
      ui.reading.classList.remove('mwb-reading-full-native');
      ui.reading.inert=ui.nativeInert;
      if (ui.relative) ui.host.classList.remove('mwb-reading-full-host');
      this.label('全文渲染');
      ui.session?.stop();
      if (refresh) this.changed();
      if (restoreFocus && !this.button.hidden) this.button.focus({preventScroll:true});
    }
    dispose() {this.close(false);this.button.remove();}
  };
};
