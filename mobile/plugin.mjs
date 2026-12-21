import { Plugin, PluginSettingTab, Platform, Modal, Notice, ItemView, Component, MarkdownRenderer, parseYaml } from 'obsidian';
import { MobileA4Modal } from './a4-modal.mjs';
import { renderA4Math } from './a4-layout.mjs';
import { attachMobileUsage } from './usage.mjs';
import { createMobileMaterialArchive } from './material-archive.mjs';
import { mwbPortableRandomUuid } from './portable-crypto.mjs';
import {
  mwbAssemblyCore as core, mwbAssemblyMarkdown, mwbAssemblyService, mwbAssemblyView,
  mwbAssemblyPresentation, mwbAssemblyBrowseStore, handoutPlan, mwbInlineQuestionNumber,
  mwbAssemblyBlueprint, mwbAssemblyBlueprintUi, mwbAssemblyFamily, mwbAssemblyFamilyUi,
  mwbAssemblySimilarity, mwbAssemblySimilarityUi, mwbAssemblyLibrary, mwbAssemblyLibraryUi,
  mwbDecorateReadingTypedSlots, MwbReadingAnswerController, isQuestion, mwbRegisterHandoutEditorCommand,
  mwbRegisterQuestionNumberViews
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
      if (!controllers.has(view)) controllers.set(view, new MwbReadingAnswerController(view,plugin));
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

function registerNumberSettings(plugin, service, refresh) {
  if (!plugin.addSettingTab || !PluginSettingTab) return;
  plugin.addSettingTab(new class extends PluginSettingTab {
    display() {
      this.containerEl.replaceChildren();
      this.containerEl.createEl('h2',{text:'讲义与试卷'});
      const label = this.containerEl.createEl('label');
      const box = label.createEl('input',{type:'checkbox',attr:{'aria-label':'显示自动题号'}});
      label.createSpan({text:'显示自动题号'});
      box.checked = plugin.showQuestionNumbers;
      box.onchange = async () => {
        const next = box.checked;
        box.disabled = true;
        try {
          await service.saveShowQuestionNumbers(next);
          plugin.showQuestionNumbers = next;
        } catch (error) {
          box.checked = plugin.showQuestionNumbers;
          new Notice('自动题号设置保存失败：' + error.message);
          return;
        } finally { box.disabled = false; }
        plugin.refreshQuestionNumbers?.();
        refresh(next);
      };
    }
  }(plugin.app,plugin));
}

export default class MathsembleMobile extends Plugin {
  async onload() {
    if (!Platform.isAndroidApp) return;
    const {showQuestionNumbers, embeddedCardDisplay, numberedQuestionDisplay} = (await this.loadData()) || {};
    this.embeddedCardDisplay=embeddedCardDisplay;
    this.numberedQuestionDisplay=numberedQuestionDisplay;
    this.showQuestionNumbers = showQuestionNumbers !== false;
    document.body.classList.add('mathsemble-mobile-active');
    this.register(() => document.body.classList.remove('mathsemble-mobile-active'));
    const { vault } = this.app;
    const browseStore = mwbAssemblyBrowseStore(vaultCacheKey(vault.adapter));
    const archiveOutput = createMobileMaterialArchive({app:this.app,pluginVersion:this.manifest.version});
    let a4;
    const closeA4 = () => { if (a4 && !a4.closed) a4.close(); };
    const previewFile = (file, options) => {
      closeA4();
      a4 = new MobileA4Modal(this.app, file, {...options,archiveOutput,embeddedCardDisplay,
        showQuestionNumbers:this.showQuestionNumbers});
      a4.open();
    };
    this.registerMarkdownPostProcessor(renderA4Math, -100);
    const blueprintEngine = mwbAssemblyBlueprint.createBlueprintEngine({core});
    const familyEngine = mwbAssemblyFamily.createFamilyEngine({core});
    const similarityEngine = mwbAssemblySimilarity.createSimilarityEngine({core});
    const { compileMarkdown, collectMediaDependencies } = mwbAssemblyMarkdown;
    const service = mwbAssemblyService(this,{core,parseYaml,browseStore,previewFile,scanTimeoutMs:300000,
      compileMarkdown,collectMediaDependencies,blueprintEngine,familyEngine,similarityEngine});
    const { usageService, openUsage, closeUsage } = attachMobileUsage(this, {core,assemblyService:service,viewType});
    const libraryService = mwbAssemblyLibrary.createLibraryService({vault,core,assemblyService:service,parseYaml,
      collectMediaDependencies,resolveDependency:(target,path)=>this.app.metadataCache.getFirstLinkpathDest(target,path)});
    this.assemblyService = service;
    this.register(() => service.disposeBrowseIndex());
    const renderMarkdown = async (source, element, path, owner, signal) => {
      signal?.throwIfAborted();
      await MarkdownRenderer.render(this.app,source,element,path,owner);
      signal?.throwIfAborted();
    };
    const Blueprint = mwbAssemblyBlueprintUi({Modal,Component,Notice,core,engine:blueprintEngine,service,renderMarkdown,
      mobile:true,newId:mwbPortableRandomUuid});
    const Family = mwbAssemblyFamilyUi({Modal,Component,core,service,renderMarkdown,mobile:true});
    const Similarity = mwbAssemblySimilarityUi({Modal,Component,core,service,renderMarkdown,mobile:true});
    const openModal = (view,key,create,replace=false) => {
      if (view.closed || view.actionBusy || view.scanBusy) return;
      if (view[key] && !view[key].closed) {
        if (!replace) return;
        view[key].close();
      }
      const modal = create();
      view[key] = modal;
      modal.open();
    };
    const openBlueprint = view => openModal(view,'blueprintModal',()=>new Blueprint(this.app,this,view));
    const openFamily = (view,entryId) => openModal(view,'familyModal',()=>new Family(this.app,this,view,entryId));
    const openSimilarity = (view,target) => openModal(view,'similarityModal',()=>new Similarity(this.app,this,view,target),true);
    const openLibrary = view => openModal(view,'libraryModal',()=>{
      const Library = mwbAssemblyLibraryUi({Modal,Notice,service:libraryService,getPlan:()=>core.validatePlan(view.plan),
        saveTransfer:(json,options)=>libraryService.saveTransfer(json,options)});
      return new Library(this.app);
    });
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
    const closeTeachingModals = () => {
      closePresentation();
      closeA4();
      closeUsage();
      for (const {view} of this.app.workspace.getLeavesOfType(viewType)) {
        view?.a4PreviewController?.abort();
        view?.entryContentController?.abort();
        // The system document picker also pauses the Activity. The library
        // dialog remains open so its file inputs can receive the selection.
        for (const key of ['blueprintModal','familyModal','similarityModal'])
          if (view?.[key] && !view[key].closed) view[key].close();
      }
    };
    // Android can pause the Activity while its WebView still reports visible.
    this.registerDomEvent(document,'pause',closeTeachingModals);
    this.registerDomEvent(document,'visibilitychange',() => { if (document.hidden) closeTeachingModals(); });
    this.register(() => {
      closeTeachingModals();
      for (const {view} of this.app.workspace.getLeavesOfType(viewType))
        if (view?.libraryModal && !view.libraryModal.closed) view.libraryModal.close();
    });
    const Assembly = mwbAssemblyView({ItemView,Component,Notice,core,service,renderMarkdown,openPresentation,previewHtmlOnly:true,
      usageService,openUsage,openLibrary,openBlueprint,openFamily,openSimilarity,mobile:true});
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
    mwbRegisterHandoutEditorCommand(this,service);
    this.addRibbonIcon('library','选材与编排',openAssembly);
    if (browseStore) this.addCommand({id:'clear-local-browse-index',name:'清除本机选材索引',callback:async () => {
      service.disposeBrowseIndex();
      await service.flushBrowseStore();
      await browseStore.clear();
      new Notice('已清除本机选材索引，下次打开会重新扫描。');
    }});
    mwbRegisterQuestionNumberViews(this);
    registerNumberSettings(this, service, visible => {
      if (a4 && !a4.closed) {
        a4.showQuestionNumbers = visible;
        void a4.renderEdition();
      }
      if (presentation && !presentation.closed) void presentation.show(presentation.position, presentation.revealed);
    });
    registerReading(this);
  }
}
