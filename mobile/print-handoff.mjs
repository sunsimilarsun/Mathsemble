export const manualPrintInstructions = '可从 Obsidian 的「更多 → 分享」或系统文件管理器打开 PDF，在支持打印的本地阅读器中选择「打印」。';

export async function openSavedPdf(app, path) {
  const file = app.vault.getAbstractFileByPath(path);
  if (file?.extension?.toLowerCase() !== 'pdf')
    throw new Error('库内找不到该 PDF，请确认文件位置。');

  const leaf = app.workspace.getLeaf('tab');
  try {
    await leaf.openFile(file);
    await app.workspace.revealLeaf(leaf);
  } catch (error) {
    leaf.detach();
    throw error;
  }
}
