import { Plugin, Platform, Modal, Notice, ItemView, Component, MarkdownRenderer, parseYaml } from 'obsidian';
import {
  mwbAssemblyCore as core, mwbAssemblyMarkdown, mwbAssemblyService, mwbAssemblyView,
  mwbAssemblyPresentation, mwbAssemblyBrowseStore, handoutPlan, mwbInlineQuestionNumber,
  mwbDecorateReadingTypedSlots, MwbReadingAnswerController, isQuestion
} from 'mathsemble:shared';

const viewType = 'mathsemble-assembly';

function vaultCacheKey(adapter) {
  // A name alone aliases same-named vaults. Scope the cache to an absolute
  // location when the adapter supplies one; otherwise use session caching.
  try {
    const path = adapter.getBasePath?.() || adapter.basePath;
    if (typeof path === 'string' && (/^\//.test(path) || /^content:\/\//.test(path))) return 'android:' + path;
  } catch { /* This adapter supplies no filesystem identity. */ }
  return null;
}

function registerReading(plugin) {
  const controllers = new Map();
  const sync = () => {
    const views = new Set(plugin.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view)
      .filter(view => view.file && view.addAction));
    for (const [view, controller] of controllers) {
      if (!views.has(view)) { controller.dispose(); controllers.delete(view); }
    }
    for (const view of views) {
      if (!controllers.has(view)) controllers.set(view, new MwbReadingAnswerController(view));
      else controllers.get(view).sync();
    }
  };
  let active = true;
  plugin.register(() => { active = false; for (const controller of controllers.values()) controller.dispose(); controllers.clear(); });
  plugin.app.workspace.onLayoutReady(() => { if (active) sync(); });
  for (const event of ['layout-change','active-leaf-change','file-open'])
    plugin.registerEvent(plugin.app.workspace.on(event, sync));
  plugin.registerMarkdownPostProcessor((element, context) => {
    const fm = plugin.app.metadataCache.getCache(context.sourcePath)?.frontmatter;
    const reading = element.closest('.markdown-preview-view');
    if (reading) {
      reading.classList.toggle('mwb-reading-view',isQuestion(fm));
      reading.querySelector('.markdown-preview-sizer')?.classList.toggle('mwb-typography',isQuestion(fm));
    }
    if (!/[?!]\{/.test(element.textContent || '')) return;
    const source = context.getSectionInfo(element)?.text;
    if (source) mwbDecorateReadingTypedSlots(element, source);
  });
}

export default class MathsembleMobile extends Plugin {
  onload() {
    if (!Platform.isAndroidApp) return;
    document.body.classList.add('mathsemble-mobile-active');
    this.register(() => document.body.classList.remove('mathsemble-mobile-active'));
    const browseStore = mwbAssemblyBrowseStore(vaultCacheKey(this.app.vault.adapter));
    const service = mwbAssemblyService(this,{core,parseYaml,browseStore,scanTimeoutMs:300000,compileMarkdown:mwbAssemblyMarkdown.compileMarkdown});
    this.assemblyService = service;
    this.register(() => service.disposeBrowseIndex());
    const renderMarkdown = async (source, element, path, owner, signal) => {
      signal?.throwIfAborted();
      await MarkdownRenderer.render(this.app,source,element,path,owner);
      signal?.throwIfAborted();
    };
    const Presentation = mwbAssemblyPresentation.createPresentationModal({Modal,Component,core,service,renderMarkdown,
      navigationHint:'每次切题会隐藏答案。揭示内容取自方案的教师版设置。',
      inlineQuestionNumber:mwbInlineQuestionNumber,
      projectMarkdown:(source,mode,options)=>handoutPlan(source,mode,options).markdown.replace(/MWB_SOLUTION_SPACE_ANCHOR_\d+_END/g,'')});
    let presentation;
    const openPresentation = view => {
      if (view.closed || view.scanBusy || view.actionBusy || (presentation && !presentation.closed)) return;
      presentation = new Presentation(this.app,this,view);
      view.presentationModal = presentation;
      presentation.open();
    };
    const closePresentation = () => { if (presentation && !presentation.closed) presentation.close(); };
    // Android can pause the Activity while its WebView still reports visible.
    this.registerDomEvent(document,'pause',closePresentation);
    this.registerDomEvent(document,'visibilitychange',() => { if (document.hidden) closePresentation(); });
    this.register(closePresentation);
    const Assembly = mwbAssemblyView({ItemView,Component,Notice,core,service,renderMarkdown,openPresentation});
    this.registerView(viewType,leaf => new Assembly(leaf,this));
    const openAssembly = async () => {
      const workspace = this.app.workspace;
      let leaf = workspace.getLeavesOfType(viewType)[0];
      if (!leaf) {
        leaf = workspace.getLeaf('tab');
        await leaf.setViewState({type:viewType,active:true});
      }
      await workspace.revealLeaf(leaf);
    };
    this.addCommand({id:'open-knowledge-assembly',name:'打开选材与编排',callback:openAssembly});
    this.addRibbonIcon('library','选材与编排',openAssembly);
    if (browseStore) this.addCommand({id:'clear-local-browse-index',name:'清除本机选材索引',callback:async () => {
      service.disposeBrowseIndex();
      await service.flushBrowseStore();
      await browseStore.clear();
      new Notice('已清除本机选材索引，下次打开会重新扫描。');
    }});
    registerReading(this);
  }
}
