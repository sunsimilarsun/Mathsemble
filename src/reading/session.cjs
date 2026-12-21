'use strict';

// A session owns exactly one source, render tree and cancellation signal.
// It exposes no committed geometry until two complete samples agree.
module.exports = function createReadingSession({
  source, renderer, geometry, createOwner, releaseOwner, aborted, abortError, wait
}) {
  return class ReadingSession {
    constructor({plugin,view,root,sheet,live,progress,ready,failed,onChange}) {
      this.plugin=plugin;
      this.app=plugin.app;
      this.file=view.file;
      this.path=this.file.path;
      this.root=root;
      this.sheet=sheet;
      this.live=live;
      this.progress=progress;
      this.ready=ready;
      this.failed=failed;
      this.onChange=onChange;
      this.abort=new AbortController();
      this.signal=this.abort.signal;
      this.owner=createOwner(plugin);
      this.version=0;
      this.updating=true;
      this.measurement=null;
      this.decoded=new WeakMap();
      this.dependencies=new Set();
      this.observe=unwatch=>{this.unwatch=unwatch;};
      this.check=()=>{
        aborted(this.signal);
        if (!this.live()) throw abortError();
      };
      this.pause=async()=>{await wait(0,this.signal);this.check();};
      this.invalidate=()=>{
        if (!this.live() || this.signal.aborted) return;
        this.version++;
        if (this.updating) return;
        this.updating=true;
        this.measurement=null;
        this.progress('正文布局已变化，正在重新测高…');
        this.settle().catch(this.failed);
      };
    }
    async start() {
      await this.pause();
      const snapshot=await source.read(this);
      this.check();
      this.progress('正在整理正文和答案…');
      await this.pause();
      const plan=source.project(snapshot,this.root,this.plugin);
      this.progress('正在渲染全文…');
      await this.pause();
      await renderer.populate(this,plan);
      this.check();
      this.progress('等待字体、公式和图形…');
      const {root,invalidate}=this, doc=root.ownerDocument;
      this.mutations=new doc.defaultView.MutationObserver(invalidate);
      this.mutations.observe(root,{childList:true,subtree:true,attributes:true,characterData:true,
        attributeFilter:['class','style','src','srcset','width','height','aria-busy','hidden','open','viewBox']});
      if (doc.defaultView.ResizeObserver) {
        this.resize=new doc.defaultView.ResizeObserver(invalidate);
        this.resize.observe(root);
        this.resize.observe(this.sheet);
      }
      for (const name of ['load','error']) root.addEventListener(name,invalidate,true);
      for (const name of ['loading','loadingdone','loadingerror']) doc.fonts?.addEventListener?.(name,invalidate);
      await this.settle();
    }
    async settle() {
      const {root,sheet,signal,check,pause}=this;
      const deadline=performance.now()+this.budget;
      let reason='布局尚未稳定', previous=null, previousVersion=-1;
      await renderer.prepare(this,deadline);
      check();
      sheet.style.transform='none';
      while (performance.now()<deadline) {
        check();
        const revision=this.version;
        await wait(80,signal);
        check();
        if (revision!==this.version) continue;
        const resources=await renderer.resources(this,deadline);
        check();
        if (resources.pending) {
          reason=resources.pending+'尚未就绪';
          this.progress('正在等待'+resources.pending+'…');
          previous=null;
          continue;
        }
        if (this.mutations.takeRecords().length) this.version++;
        if (revision!==this.version || root.ownerDocument.fonts?.status==='loading') continue;
        this.progress('正在核对正文块高度…');
        const current=await geometry.measure(root,sheet,resources,check,pause);
        check();
        if (this.mutations.takeRecords().length) this.version++;
        if (revision!==this.version || root.ownerDocument.fonts?.status==='loading') continue;
        if (performance.now()>=deadline) break;
        if (!current) {
          previous=null;
          reason='图片、公式或 TikZ 尚无有效尺寸';
          this.progress(reason+'…');
          continue;
        }
        if (previousVersion===revision && geometry.same(previous,current)) {
          this.measurement=current;
          this.updating=false;
          this.ready(current);
          return;
        }
        previous=current;previousVersion=revision;reason='布局尚未稳定';
      }
      throw new Error('全文渲染超时，'+reason+'。');
    }
    stop() {
      if (this.signal.aborted) return;
      this.abort.abort(abortError());
      this.unwatch?.();
      this.mutations?.disconnect();
      this.resize?.disconnect();
      for (const name of ['load','error']) this.root.removeEventListener(name,this.invalidate,true);
      for (const name of ['loading','loadingdone','loadingerror'])
        this.root.ownerDocument.fonts?.removeEventListener?.(name,this.invalidate);
      this.measurement=null;
      this.dependencies.clear();
      releaseOwner(this.plugin,this.owner);
    }
  };
};
