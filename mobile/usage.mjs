import { Component, Modal, Notice } from 'obsidian';
import { mwbAssemblyUsage, mwbAssemblyUsageUi } from 'mathsemble:shared';

export function attachMobileUsage(plugin, { core, assemblyService, viewType, scanTimeoutMs = 300000 }) {
  const { vault, workspace } = plugin.app;
  const usageService = mwbAssemblyUsage.createUsageService({
    vault, core, scanTimeoutMs,
    scanIndex: options => assemblyService.scan(options.config, options)
  });
  const UsageModal = mwbAssemblyUsageUi({ Modal, Component, Notice, core, service: usageService });
  const assemblyViews = () => workspace.getLeavesOfType(viewType).map(leaf => leaf.view);
  const pending = new Set();
  let timer, stopped = false;

  function scheduleRefresh(file, oldPath) {
    if (stopped) return;
    const { root } = usageService;
    const paths = [file?.path, oldPath].filter(path => path &&
      (path === root || path.startsWith(root + '/') || root.startsWith(path + '/')));
    if (!paths.length) return;
    for (const view of assemblyViews()) {
      if (!view || view.closed) continue;
      const context = view.usageContext?.();
      if (!context || !context.classId && !context.courseId) continue;
      let folder;
      try {
        folder = root + '/' + usageService.contextKey(context);
      } catch {
        continue;
      }
      if (!paths.some(path => path === folder || path.startsWith(folder + '/') || folder.startsWith(path + '/')))
        continue;
      const visiblyChanged = !pending.has(view) || view.usageState !== 'loading';
      view.usageGeneration++;
      view.usageState = 'loading';
      view.usageLedger = null;
      view.usageStats = new Map();
      view.clearSelection('使用记录已变化，请重新生成候选。');
      if (visiblyChanged) view.renderResults();
      pending.add(view);
    }
    if (!pending.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const views = [...pending];
      pending.clear();
      for (const view of views) if (!view.closed) void view.refreshUsage();
    }, 80);
  }

  for (const event of ['create', 'modify', 'delete', 'rename'])
    plugin.registerEvent(vault.on(event, scheduleRefresh));
  plugin.register(() => {
    stopped = true;
    clearTimeout(timer);
    pending.clear();
  });

  function openUsage(view) {
    if (view.closed || view.actionBusy || view.scanBusy || (view.usageModal && !view.usageModal.closed)) return;
    view.usageModal = new UsageModal(plugin.app, plugin, view, {
      context: view.usageContext(),
      onChanged: ({ result }) => scheduleRefresh({ path: result.path })
    });
    view.usageModal.open();
  }

  function closeUsage() {
    for (const view of assemblyViews()) view?.usageModal?.close();
  }

  return { usageService, openUsage, closeUsage };
}
