'use strict';

const {Platform, Plugin, Notice} = require('obsidian');

function desktopPlugin() {
  const bundle = {exports:{}};
  (function(module, exports) {
    /* UNIFIED_DESKTOP_BUNDLE */
  })(bundle, bundle.exports);
  return bundle.exports;
}

function androidPlugin() {
  const bundle = {exports:{}};
  (function(module, exports) {
    /* UNIFIED_ANDROID_BUNDLE */
  })(bundle, bundle.exports);
  return bundle.exports;
}

async function previousAndroidDirectorySettings(vault) {
  if (!vault.configDir || !vault.adapter?.read) return null;
  const path = vault.configDir + '/plugins/mathsemble-mobile/data.json';
  try {
    const data = JSON.parse(await vault.adapter.read(path)), previous = data?.assemblySettings;
    const subjects = ['初中数学','高中数学'];
    const hasRoots = group => ['questionRoots','knowledgeRoots','methodRoots'].some(key=>Array.isArray(group?.[key]));
    const boundSubjects = subjects.filter(subject => hasRoots(previous?.subjectRoots?.[subject]));
    if (!hasRoots(previous) && !boundSubjects.length) return null;
    const roots = value => {
      const list = value ?? [];
      if (!Array.isArray(list)) throw new Error('目录列表格式无效');
      return list.map(value => {
        if (typeof value !== 'string') throw new Error('目录路径格式无效');
        const path = value.trim().replace(/\\/g,'/').replace(/\/$/,'');
        if (/[\x00-\x1f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..'))
          throw new Error('目录必须使用库内相对路径');
        return path;
      });
    };
    const directories = group => ({questionRoots:roots(group.questionRoots),knowledgeRoots:roots(group.knowledgeRoots),
      ...(Object.hasOwn(group,'methodRoots') ? {methodRoots:roots(group.methodRoots)} : {})});
    const assemblySettings = {...directories(previous),recursive:previous.recursive !== false};
    if (boundSubjects.length) assemblySettings.subjectRoots = Object.fromEntries(boundSubjects.map(subject =>
      [subject,directories(previous.subjectRoots[subject])]));
    const imported = {assemblySettings};
    if (data.assemblyLastSubject === '' || subjects.includes(data.assemblyLastSubject))
      imported.assemblyLastSubject = data.assemblyLastSubject;
    return imported;
  } catch {
    return null;
  }
}

if (Platform.isAndroidApp) {
  const MobilePlugin = androidPlugin();
  module.exports = class MathsembleAndroid extends MobilePlugin {
    onload() {
      const manager = this.app.plugins;
      if (manager?.enabledPlugins?.has('mathsemble-mobile') || manager?.getPlugin?.('mathsemble-mobile') ||
          manager?.plugins?.['mathsemble-mobile']) {
        new Notice('请先停用旧版 Mathsemble Mobile，再重新启用 Mathsemble。两个插件都保留原有设置。', 10000);
        return;
      }
      return super.onload();
    }
    async loadData() {
      const current = await super.loadData();
      if (current?.assemblySettings != null) return current;
      const previous = await previousAndroidDirectorySettings(this.app.vault);
      return previous ? {...previous,...current,assemblySettings:previous.assemblySettings} : current;
    }
  };
} else if (Platform.isDesktopApp) {
  module.exports = desktopPlugin();
} else {
  module.exports = class UnsupportedMathsemble extends Plugin {
    onload() {
      new Notice('Mathsemble 目前支持桌面版和 Android 版 Obsidian，iOS 尚未开放。');
    }
  };
}
