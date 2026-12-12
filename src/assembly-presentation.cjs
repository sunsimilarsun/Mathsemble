'use strict';

// The compiled document and its source map are one snapshot. Never split a
// question at a heading guessed from its text, or put a hidden teacher DOM
// behind the student view.
function slidesFromCompilation(plan, prepared, outputPath = 'Mathsemble/讲义/__presentation__.md') {
  if (!plan || !Array.isArray(plan.entries) || typeof prepared?.markdown !== 'string' || !Array.isArray(prepared.sourceMap))
    throw new Error('缺少逐题展示的完整来源快照');
  const entries = plan.entries.filter(entry => entry.kind !== 'section');
  if (!entries.length || prepared.sourceMap.length !== entries.length) throw new Error('逐题展示的来源数量不一致');
  const lines = prepared.markdown.split('\n'), slides = [];
  let previousEnd = 0, section = '', cursor = 0;
  for (const entry of plan.entries) {
    if (entry.kind === 'section') { section = entry.title; continue; }
    const range = prepared.sourceMap[cursor++];
    if (!range || range.entryId !== entry.entryId || range.kind !== entry.kind || typeof range.path !== 'string' || !range.path ||
        !Number.isInteger(range.startLine) || !Number.isInteger(range.endLine) || range.startLine <= previousEnd ||
        range.startLine < 1 || range.endLine < range.startLine || range.endLine > lines.length)
      throw new Error('逐题展示的来源映射失效，请重新生成');
    const markdown = lines.slice(range.startLine - 1, range.endLine).join('\n');
    if (!markdown.trim()) throw new Error('展示内容为空');
    slides.push(Object.freeze({entryId:entry.entryId,kind:entry.kind,title:entry.kind==='knowledge' ? entry.title : '',
      section,sourcePath:range.path,renderPath:outputPath,markdown}));
    previousEnd = range.endLine;
  }
  return Object.freeze(slides);
}

function createPresentationModal({Modal,Component,core,service,projectMarkdown,renderMarkdown,inlineQuestionNumber}) {
  return class PresentationModal extends Modal {
    constructor(app,plugin,view,origin) {
      super(app); this.plugin=plugin; this.view=view; this.closed=true; this.position=0;
      this.origin=origin;this.noReveal=new Set();this.setBackgroundOpacity?.(1);
      this.revealed=false; this.generation=0; this.invalid=false; this.slides=[];
    }
    el(tag,parent,className,text) {
      const node=this.contentEl.ownerDocument.createElement(tag);
      if(className)node.className=className;
      if(text!==undefined)node.textContent=String(text);
      parent?.appendChild(node); return node;
    }
    button(parent,label,action) {
      const button=this.el('button',parent,'',label); button.type='button';
      button.addEventListener('click',()=>{if(!button.disabled)void Promise.resolve().then(action).catch(error=>this.fail(error));});
      return button;
    }
    samePlan() { return !this.view.closed && JSON.stringify(this.view.plan)===this.planKey; }
    clearRender() {
      this.generation++; this.controller?.abort(); this.controller=null;
      if(this.owner) {
        if(this.plugin.removeChild)this.plugin.removeChild(this.owner); else this.owner.unload?.();
        this.owner=null;
      }
    }
    fail(error) {
      if(this.closed)return;
      this.invalid=true; this.revealed=false; this.clearRender(); this.body?.replaceChildren();
      this.status.textContent=String(error?.message||error); this.status.classList.add('is-error'); this.controls();
    }
    onClickOutside() { /* The projection covers the workspace until an explicit exit. */ }
    onEscapeKey(event) {
      if(event.defaultPrevented||event.isComposing)return;
      event.preventDefault();
      if(event.repeat)return;
      if(this.isScreen())void this.toggleScreen();
      else if(this.revealed)this.conceal();
      else this.close();
    }
    isScreen() {return this.modalEl.ownerDocument.fullscreenElement===this.modalEl;}
    conceal() {
      if(!this.closed&&this.revealed){
        this.body.replaceChildren();
        void this.show(this.position,false).catch(error=>this.fail(error));
      }
    }
    updateScreen() {
      if(this.closed)return;
      const active=this.isScreen();
      this.screen.textContent=active?'退出全屏':'全屏';
      this.screen.setAttribute('aria-pressed',String(active));
      this.screen.disabled=!!this.screenBusy;
      this.hint.textContent='← → 翻页　A '+(this.revealed?'隐藏答案':'显示答案')+'　F 全屏　Esc '+(active?'退出全屏':this.revealed?'收起答案':'返回编排');
    }
    restoreSlideFocus() {
      const doc=this.modalEl.ownerDocument;
      if(!this.closed&&this.body.isConnected&&(!this.contentEl.contains(doc.activeElement)||doc.activeElement===this.screen))
        this.body.focus({preventScroll:true});
    }
    async toggleScreen() {
      if(this.closed||this.screenBusy)return;
      this.conceal();
      const doc=this.modalEl.ownerDocument;
      this.screenBusy=true;this.updateScreen();
      this.screenMsg.hidden=true;
      try{
        if(this.isScreen())await doc.exitFullscreen();
        else if(!doc.fullscreenElement&&doc.fullscreenEnabled&&this.modalEl.requestFullscreen)await this.modalEl.requestFullscreen();
        else throw Error();
      }catch{
        if(!this.closed){
          this.screenMsg.textContent=this.isScreen()?'请按 Esc 退出全屏。':'当前无法进入全屏，可继续窗口投影。';
          this.screenMsg.hidden=false;
        }
      }finally{
        this.screenBusy=false;this.updateScreen();this.restoreSlideFocus();
      }
    }
    controls() {
      if(!this.previous)return;
      const disabled=this.closed||this.invalid||!this.slides.length;
      this.previous.disabled=disabled||this.position===0;
      this.next.disabled=disabled||this.position===this.slides.length-1;
      const empty=this.noReveal.has(this.position);
      this.reveal.disabled=disabled||empty;
      this.reveal.textContent=this.revealed?'隐藏答案':empty?'无可显示答案':'显示答案';
      this.indicator.textContent=this.revealed?'答案已显示':'学生视图';
      this.indicator.classList.toggle('is-revealed',this.revealed);
      this.updateScreen();
      this.reveal.setAttribute('aria-pressed',String(this.revealed));
      this.counter.textContent=this.slides.length?`${this.position+1} / ${this.slides.length}`:'准备中';
    }
    async onOpen() {
      this.closed=false; this.contentEl.replaceChildren(); this.modalEl.classList.add('mwb-presentation-modal');
      this.containerEl?.classList.add('mwb-presentation-shield');
      const header=this.el('header',this.contentEl,'mwb-presentation-header');
      const identity=this.el('div',header,'mwb-presentation-identity');
      this.el('h2',identity,'','逐题投影');
      this.counter=this.el('span',identity,'mwb-presentation-counter');
      this.indicator=this.el('strong',identity,'mwb-presentation-state','学生视图');
      const tools=this.el('div',header,'mwb-presentation-tools');
      this.screen=this.button(tools,'全屏',()=>this.toggleScreen());
      this.screen.setAttribute('aria-keyshortcuts','F');
      this.button(tools,'返回编排',()=>this.close());
      const nav=this.el('nav',this.contentEl,'mwb-presentation-nav');nav.setAttribute('aria-label','投影控制');
      this.previous=this.button(nav,'上一项',()=>this.move(-1));
      this.reveal=this.button(nav,'显示答案',()=>this.toggle());
      this.next=this.button(nav,'下一项',()=>this.move(1));
      this.previous.setAttribute('aria-keyshortcuts','ArrowLeft PageUp');
      this.reveal.setAttribute('aria-keyshortcuts','A');
      this.next.setAttribute('aria-keyshortcuts','ArrowRight PageDown');
      this.hint=this.el('span',nav,'mwb-presentation-hint');
      this.screenMsg=this.el('div',this.contentEl,'mwb-presentation-advice');
      this.screenMsg.hidden=true;this.screenMsg.setAttribute('role','status');
      this.status=this.el('p',this.contentEl,'mwb-presentation-status','正在核对来源…');this.status.setAttribute('role','status');
      this.body=this.el('section',this.contentEl,'mwb-typography mwb-presentation-body');this.body.tabIndex=0;
      this.body.setAttribute('aria-label','当前展示内容');
      this.onKey=event=>{
        if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.isComposing||
            event.target.closest?.('input,textarea,select,a,[contenteditable="true"]'))return;
        const key=event.key;
        if(event.repeat&&(['a','A','f','F'].includes(key)||(['Enter',' '].includes(key)&&event.target.closest?.('button')))){
          event.preventDefault();return;
        }
        const action={ArrowLeft:()=>this.move(-1),PageUp:()=>this.move(-1),ArrowRight:()=>this.move(1),PageDown:()=>this.move(1),
          Home:()=>this.show(0),End:()=>this.show(this.slides.length-1),a:()=>this.toggle(),A:()=>this.toggle(),
          f:()=>this.toggleScreen(),F:()=>this.toggleScreen()}[key];
        if(action){event.preventDefault();void Promise.resolve().then(action).catch(error=>this.fail(error));}
      };
      const doc=this.modalEl.ownerDocument;
      this.onScreen=()=>{this.conceal();this.updateScreen();this.restoreSlideFocus();};
      this.onVisibility=()=>{if(doc.hidden)this.conceal();};
      this.onBlur=()=>this.conceal();
      doc.addEventListener('fullscreenchange',this.onScreen);
      doc.addEventListener('visibilitychange',this.onVisibility);
      doc.defaultView.addEventListener('blur',this.onBlur);
      this.contentEl.addEventListener('keydown',this.onKey);this.controls();
      try {
        this.plan=core.validatePlan(this.view.plan); this.planKey=JSON.stringify(this.view.plan);
        this.guard=service.beginSourceCheck(this.view.settings,()=>this.fail(new Error('素材已变化，请返回编排刷新后重新投影。')));
        const outputPath='Mathsemble/讲义/__presentation__.md';
        this.prepareController=new AbortController();
        const prepared=await service.compile(this.plan,this.view.index,{config:this.view.settings,outputPath,signal:this.prepareController.signal});
        if(this.closed)return;
        this.guard.assertCurrent();
        if(!this.samePlan())throw new Error('编排已变化，请重新打开逐题投影');
        this.slides=slidesFromCompilation(this.plan,prepared,outputPath);
        const start=this.origin?.entryId?this.slides.findIndex(s=>s.entryId===this.origin.entryId):0;
        if(start<0)throw new Error('原条目已变化，请返回编排重新投影。');
        await this.show(start);
      } catch(error){this.fail(error);}
    }
    async move(delta) { return this.show(this.position+delta); }
    async toggle() { if(!this.invalid&&!this.noReveal.has(this.position)&&!this.screenBusy&&this.slides.length)return this.show(this.position,!this.revealed); }
    async show(position,revealed=false) {
      if(this.closed||this.invalid||position<0||position>=this.slides.length)return;
      if(!this.samePlan()){this.fail(new Error('编排已变化，请重新打开逐题投影'));return;}
      this.guard.assertCurrent(); this.clearRender();
      const generation=this.generation,slide=this.slides[position];
      this.position=position;this.revealed=!!revealed;this.controls();
      // Remove the old answer immediately, including during a slow render.
      this.body.replaceChildren(); this.status.classList.remove('is-error'); this.status.textContent='正在显示…';
      this.body.dataset.entryId=slide.entryId; this.body.dataset.mode=revealed?'teacher':'student';
      const Controller=this.contentEl.ownerDocument.defaultView?.AbortController||globalThis.AbortController;
      this.controller=Controller?new Controller():null; const signal=this.controller?.signal;
      const owner=Component?new Component():null; this.owner=owner;
      if(owner){if(this.plugin.addChild)this.plugin.addChild(owner);else owner.load?.();}
      const staging=this.el('div',this.body,'mwb-presentation-slide');
      staging.style.visibility='hidden';
      try {
        if(typeof projectMarkdown!=='function'||typeof renderMarkdown!=='function')throw new Error('课堂内容投影器未配置');
        const markdown=await projectMarkdown(slide.markdown,revealed?'teacher':'student',this.plan.output?.solutionOptions||{});
        if(typeof markdown!=='string')throw new Error('课堂内容投影结果无效');
        if(revealed){
          const student=await projectMarkdown(slide.markdown,'student',this.plan.output?.solutionOptions||{});
          if(this.closed||this.invalid||signal?.aborted||generation!==this.generation)return;
          if(markdown.trim()===student.trim()){
            this.noReveal.add(position);this.revealed=revealed=false;
            this.body.dataset.mode='student';this.controls();
          }
        }
        if(this.closed||this.invalid||signal?.aborted||generation!==this.generation)return;
        await renderMarkdown(markdown,staging,slide.renderPath,owner,signal);
        if(this.closed||this.invalid||signal?.aborted||generation!==this.generation)return;
        this.guard.assertCurrent();
        if(!this.samePlan())throw new Error('编排已变化，请重新打开逐题投影');
        if(slide.kind==='question'){
          const first=staging.firstElementChild;
          const heading=first?.matches('h5')?first:first?.querySelector('h5');
          const number=heading?.querySelector('span.mwb-auto-question-number')?.textContent;
          if(number && /^\d+\.$/.test(number)){
            const parent=heading.parentElement;
            const headingRoot=parent!==staging && parent.childElementCount===1 ? parent : heading;
            inlineQuestionNumber(headingRoot,number);
          }
        }
        staging.style.removeProperty('visibility'); this.body.scrollTop=0;
        const item=slide.kind==='question'?'第 '+this.slides.slice(0,position+1).filter(s=>s.kind==='question').length+' 题':slide.title;
        this.status.textContent=[slide.section,item,this.noReveal.has(position)?'当前设置下没有可揭示的内容':revealed?'答案已显示':'答案已隐藏'].filter(Boolean).join(' · ');
        this.body.focus({preventScroll:true});
      }catch(error){if(!this.closed&&generation===this.generation&&!signal?.aborted)this.fail(error);}
    }
    onClose() {
      const doc=this.modalEl.ownerDocument;
      doc.removeEventListener('fullscreenchange',this.onScreen);
      doc.removeEventListener('visibilitychange',this.onVisibility);
      doc.defaultView?.removeEventListener('blur',this.onBlur);
      this.revealed=false;this.body?.replaceChildren();
      if(this.isScreen())void doc.exitFullscreen().catch(()=>{});
      this.closed=true; this.prepareController?.abort();this.clearRender();this.guard?.dispose();this.guard=null;
      this.contentEl.removeEventListener('keydown',this.onKey);this.contentEl.replaceChildren();
      this.slides=[];this.plan=null;
      const origin=this.origin;this.origin=null;
      if(this.view.closed||!origin)return;
      queueMicrotask(()=>{
        if(this.view.closed||this.view.presentationModal!==this||!this.closed||doc.querySelector('.modal-container .modal'))return;
        const button=origin.button?.isConnected?origin.button:this.view.planMenu?.querySelector('summary');
        if(!button?.isConnected)return;
        button.focus({preventScroll:true});button.scrollIntoView({block:'nearest'});
      });
    }
  };
}

module.exports={slidesFromCompilation,createPresentationModal};
