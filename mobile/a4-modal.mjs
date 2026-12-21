import { Component, Modal, Notice } from 'obsidian';
import { prepareA4 } from './a4-layout.mjs';
import { renderPdfPageImages } from './pdf-page-images.mjs';
import { writeRasterA4Pdf } from './pdf-writer.mjs';
import { manualPrintInstructions, openSavedPdf } from './print-handoff.mjs';

const paperWidth = Math.ceil(210 * 96 / 25.4);
const paperHeight = Math.ceil(297 * 96 / 25.4);
const pdfDpi = 180;
const outputFolder = 'ExamExports';
const editionNames = { student: '学生版', teacher: '教师版' };

function outputStem(title) {
  const characters = Array.from(title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim());
  return characters.slice(0, 80).join('').replace(/[. ]+$/g, '') || '讲义';
}

async function saveNewOutput(vault, file, edition, format, content, check, onWrite) {
  check();
  if (!vault.getAbstractFileByPath(outputFolder)) {
    try { await vault.createFolder(outputFolder); }
    catch (error) {
      if (!vault.getAbstractFileByPath(outputFolder)) throw error;
    }
  }
  if (!Array.isArray(vault.getAbstractFileByPath(outputFolder)?.children))
    throw new Error(`库内 ${outputFolder} 已被同名文件占用`);
  const stem = `${outputStem(file.basename)}_${editionNames[edition]}`;
  for (let suffix = 1; suffix <= 1000; suffix++) {
    check();
    const path = `${outputFolder}/${stem}${suffix === 1 ? '' : `_${suffix}`}.${format}`;
    if (vault.getAbstractFileByPath(path)) continue;
    // Vault.create refuses an existing path. Keep any file that a concurrent
    // sync or another export created while this operation was running.
    try {
      onWrite();
      const saved = typeof content === 'string' ? await vault.create(path, content)
        : await vault.createBinary(path, content.byteOffset === 0 && content.byteLength === content.buffer.byteLength
          ? content.buffer : content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength));
      return saved.path;
    } catch (error) {
      // A failure after a write is possible. Confirm what reached the vault.
      const existing = vault.getAbstractFileByPath(path);
      if (!existing) throw error;
      if (existing.extension === format) {
        if (typeof content === 'string' && await vault.read(existing) === content) return path;
        if (typeof content !== 'string' && existing.stat?.size === content.byteLength) {
          const saved = new Uint8Array(await vault.readBinary(existing));
          if (saved.length === content.length && saved.every((value, index) => value === content[index])) return path;
        }
      }
      throw new Error(`写入结果待核对，请在库内查看 ${path}`);
    }
  }
  throw new Error('同名文件过多，请修改方案标题后再保存');
}

export class MobileA4Modal extends Modal {
  constructor(app, file, { assemblyPreview, planSettings, onReturnToAssembly, archiveOutput,
    embeddedCardDisplay, showQuestionNumbers = true }) {
    super(app);
    this.file = file;
    this.preview = assemblyPreview;
    this.settings = planSettings;
    this.embeddedCardDisplay = embeddedCardDisplay;
    this.showQuestionNumbers = showQuestionNumbers;
    this.onReturnToAssembly = onReturnToAssembly;
    this.archiveOutput = archiveOutput;
    this.edition = 'student';
    this.layout = planSettings.output.layout;
    this.zoom = null;
    this.closed = false;
  }

  onOpen() {
    this.modalEl.classList.add('mwb-mobile-a4-modal');
    this.contentEl.classList.add('mwb-mobile-a4');
    this.setTitle(this.file.basename);
    const controls = this.contentEl.createDiv({ cls: 'mwb-mobile-a4-controls' });
    const editionLabel = controls.createEl('label', { text: '版本' });
    this.editionSelect = editionLabel.createEl('select');
    for (const [value, label] of Object.entries(editionNames))
      this.editionSelect.add(new Option(label, value));
    this.editionSelect.value = this.edition;
    this.editionSelect.addEventListener('change', () => {
      this.edition = this.editionSelect.value;
      void this.renderEdition();
    });
    const layoutLabel = controls.createEl('label', { text: '版式' });
    this.layoutSelect = layoutLabel.createEl('select');
    for (const [value, label] of [['default', '单栏'], ['two-column', '双栏'], ['trial', '试听']])
      this.layoutSelect.add(new Option(label, value));
    this.layoutSelect.value = this.layout;
    this.layoutSelect.addEventListener('change', () => {
      this.layout = this.layoutSelect.value;
      void this.renderEdition();
    });
    const pageOption = (text, checked) => {
      const label = controls.createEl('label');
      const input = label.createEl('input', { type: 'checkbox', attr: { 'aria-label': text } });
      input.checked = checked;
      label.createSpan({ text });
      input.addEventListener('change', () => void this.renderEdition());
      return input;
    };
    this.titleInput = pageOption('显示文档标题', true);
    this.tocInput = pageOption('生成目录', false);
    this.saveButton = controls.createEl('button', { text: '保存独立 HTML', cls: 'mod-cta' });
    this.saveButton.addEventListener('click', () => void this.save('html'));
    this.pdfButton = controls.createEl('button', {
      text: '保存 PDF（试验）', attr: { title: '生成 180 DPI A4 图像 PDF，可离线打开。' }
    });
    this.pdfButton.addEventListener('click', () => void this.save('pdf'));
    this.openPdfButton = controls.createEl('button', { text: '打开已保存的 PDF' });
    this.openPdfButton.addEventListener('click', () => void this.openPdf());
    this.cancelSaveButton = controls.createEl('button', { text: '取消导出' });
    this.cancelSaveButton.addEventListener('click', () => { if (!this.writing) this.saveJob?.abort(); });
    if (this.archiveOutput) {
      const archiveLabel = controls.createEl('label', {
        attr: { title: '归档保留已捕获的媒体与原文，请按教师资料管理。' }
      });
      this.archiveInput = archiveLabel.createEl('input', {type:'checkbox',attr:{'aria-label':'同时归档媒体与原文'}});
      archiveLabel.createSpan({text:'同时归档媒体与原文'});
    }
    const zoom = this.contentEl.createDiv({ cls: 'mwb-mobile-a4-controls' });
    for (const [text, title, action] of [
      ['−', '缩小', () => this.changeScale(-0.25)],
      ['+', '放大', () => this.changeScale(0.25)],
      ['适应宽度', '适应页面宽度', () => { this.zoom = null; this.resize(); }]
    ]) {
      const button = zoom.createEl('button', { text, attr: { 'aria-label': title } });
      button.addEventListener('click', action);
    }
    this.zoomLabel = zoom.createEl('span', { cls: 'mwb-mobile-a4-zoom' });
    this.retryButton = zoom.createEl('button', { text: '重新排版' });
    this.retryButton.addEventListener('click', () => void this.renderEdition());
    if (this.onReturnToAssembly) {
      const back = zoom.createEl('button', { text: '返回编排' });
      back.addEventListener('click', () => {
        const stale = this.stale;
        this.close();
        if (stale) void this.onReturnToAssembly().catch(error => new Notice(error.message));
      });
    }
    this.status = this.contentEl.createDiv({ cls: 'mwb-mobile-a4-status', attr: { role: 'status' } });
    this.printHint = this.contentEl.createDiv({ cls: 'mwb-mobile-a4-print-hint', text: manualPrintInstructions });
    this.viewport = this.contentEl.createDiv({
      cls: 'mwb-mobile-a4-viewport', attr: { tabindex: '0', 'aria-label': 'A4 页面' }
    });
    this.canvas = this.viewport.createDiv({ cls: 'mwb-mobile-a4-canvas' });
    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.viewport);
    }
    this.stopWatch = this.preview.watch((_kind, file, oldPath) => {
      const path = oldPath || file?.path;
      this.invalidate(`素材已变化${path ? '（' + path + '）' : ''}，请返回编排重新打开预览。`);
    });
    void this.renderEdition();
  }

  onClose() {
    this.closed = true;
    this.stopWatch?.();
    this.resizeObserver?.disconnect();
    this.renderJob?.abort();
    this.saveJob?.abort();
    this.clearPage();
    this.contentEl.replaceChildren();
  }

  invalidate(message) {
    if (this.closed || this.stale) return;
    this.stale = true;
    this.renderJob?.abort();
    this.saveJob?.abort();
    this.clearPage();
    this.status.textContent = message;
    this.updateControls();
  }

  clearPage() {
    this.result = null;
    this.savedPdfPath = null;
    this.frame = null;
    this.canvas?.replaceChildren();
    this.canvas?.removeAttribute('style');
  }

  updateControls() {
    const disabled = this.closed || this.stale || !!this.saveJob || !!this.openingPdf;
    this.editionSelect.disabled = disabled;
    this.layoutSelect.disabled = disabled;
    this.titleInput.disabled = this.tocInput.disabled = disabled;
    this.retryButton.disabled = disabled || !!this.renderJob;
    this.saveButton.disabled = disabled || !this.result?.html || this.result.canSave === false;
    this.pdfButton.disabled = this.saveButton.disabled;
    this.openPdfButton.hidden = !this.savedPdfPath;
    this.openPdfButton.disabled = disabled;
    this.printHint.hidden = !this.savedPdfPath;
    this.cancelSaveButton.hidden = !this.saveJob || !!this.writing;
    if (this.archiveInput) this.archiveInput.disabled = disabled;
  }

  async renderEdition() {
    if (this.closed || this.stale || this.saveJob || this.openingPdf) return;
    this.renderJob?.abort();
    const job = new AbortController();
    this.renderJob = job;
    const { signal } = job;
    const owner = new Component();
    owner.load();
    this.clearPage();
    this.viewport.scrollTo(0, 0);
    this.updateControls();
    this.status.textContent = `正在排版${editionNames[this.edition]}…`;
    try {
      this.preview.assertOrigin();
      const result = await prepareA4({
        app: this.app, file: this.file, assemblyPreview: this.preview, planSettings: this.settings,
        embeddedCardDisplay:this.embeddedCardDisplay,
        pageOptions: { includeTitle: this.titleInput.checked, includeToc: this.tocInput.checked,
          showQuestionNumbers:this.showQuestionNumbers },
        edition: this.edition, layout: this.layout, owner, document: this.contentEl.ownerDocument, signal,
        onProgress: message => { if (!signal.aborted && !this.closed) this.status.textContent = message; }
      });
      signal.throwIfAborted();
      this.preview.assertOrigin();
      this.result = result;
      if (result.html) this.mountPage(result);
      const warnings = (result.warnings || []).map(warning => warning.message || String(warning));
      const pages = result.report?.pages;
      const summary = [editionNames[this.edition], pages ? `${pages} 页` : '分页未完成'];
      if (result.canSave === false) summary.push('请处理下列问题后重新排版');
      this.status.textContent = [summary.join(' · '), ...warnings].join('\n');
    } catch (error) {
      if (!signal.aborted && !this.closed) {
        this.clearPage();
        this.status.textContent = `排版未完成：${error.message || error}`;
      }
    } finally {
      owner.unload();
      if (this.renderJob === job) {
        this.renderJob = null;
        if (!this.closed) this.updateControls();
      }
    }
  }

  mountPage(result) {
    const frame = this.contentEl.ownerDocument.createElement('iframe');
    frame.className = 'mwb-mobile-a4-page';
    frame.title = `${editionNames[this.edition]} A4 预览`;
    frame.setAttribute('sandbox', 'allow-same-origin');
    this.frame = frame;
    this.height = paperHeight * Math.max(1, result.report?.pages || 1);
    const showPages = () => {
      if (this.frame !== frame) return;
      const doc = frame.contentDocument;
      const root = doc?.querySelector('.mwb-export-doc');
      if (!root) return;
      frame.removeEventListener('load', showPages);
      const style = doc.createElement('style');
      style.textContent = '@media screen {.mwb-paper+.mwb-paper{margin-top:12px}}';
      doc.head.append(style);
      this.height = Math.max(paperHeight, Math.ceil(root.getBoundingClientRect().height));
      this.resize();
    };
    frame.addEventListener('load', showPages);
    frame.srcdoc = result.html;
    this.canvas.append(frame);
    this.resize();
  }

  changeScale(delta) {
    const step = (this.zoom ?? this.fitScale()) + delta;
    this.zoom = Math.max(0.25, Math.min(2, step));
    this.resize();
  }

  fitScale() {
    return Math.min(1, Math.max(0.1, this.viewport.clientWidth / paperWidth));
  }

  resize() {
    if (this.closed) return;
    const scale = this.zoom ?? this.fitScale();
    this.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    if (!this.frame) return;
    this.canvas.style.width = `${Math.ceil(paperWidth * scale)}px`;
    this.canvas.style.height = `${Math.ceil(this.height * scale)}px`;
    this.frame.style.width = `${paperWidth}px`;
    this.frame.style.height = `${this.height}px`;
    this.frame.style.transform = `scale(${scale})`;
  }

  resumePreview() {
    if (this.closed) return;
    // A settings change during a save must not replace the page being written.
    if (this.result?.pageOptions && this.result.pageOptions.showQuestionNumbers !== this.showQuestionNumbers)
      void this.renderEdition();
    else this.updateControls();
  }

  async openPdf() {
    if (this.closed || this.stale || this.saveJob || this.openingPdf || !this.savedPdfPath) return;
    this.openingPdf = true;
    this.updateControls();
    try {
      await openSavedPdf(this.app, this.savedPdfPath);
      if (!this.closed) this.close();
    } catch (error) {
      if (!this.closed) this.status.textContent = `打开 PDF 未完成：${error.message || error}`;
    } finally {
      this.openingPdf = false;
      this.resumePreview();
    }
  }

  async save(format) {
    if (this.closed || this.stale || this.saveJob || this.openingPdf || !this.result?.html || this.result.canSave === false) return;
    const job = new AbortController();
    const { signal } = job;
    const { result, edition, file, layout } = this;
    const archive = this.archiveInput?.checked === true;
    const label = format === 'pdf' ? 'PDF' : 'HTML';
    this.saveJob = job;
    this.updateControls();
    this.status.textContent = `正在核对来源并准备 ${label}…`;
    const check = () => {
      signal.throwIfAborted();
      this.preview.assertOrigin();
      if (this.result !== result) throw new Error('预览已变化，请重新保存当前版本');
    };
    let path;
    try {
      check();
      await this.preview.assertCurrent(signal);
      check();
      let content = result.html;
      if (format === 'pdf') {
        const images = renderPdfPageImages(result.html, {
          document: this.contentEl.ownerDocument, signal, dpi: pdfDpi, expectedPages: result.report.pages
        });
        const status = this.status;
        async function* withProgress() {
          for await (const page of images) {
            check();
            status.textContent = `正在生成 PDF ${page.pageNumber} / ${page.pages} 页…`;
            yield page;
          }
        }
        content = await writeRasterA4Pdf(withProgress(), {
          signal, title: `${file.basename} · ${editionNames[edition]}`, expectedPages: result.report.pages
        });
      }
      if (result.media) await result.media.assertCurrent(signal);
      path = await saveNewOutput(this.app.vault, file, edition, format, content, check, () => {
        this.writing = true;
        this.updateControls();
      });
      new Notice(`已保存${editionNames[edition]} ${label}：${path}`);
      check();
      if (format === 'pdf') this.savedPdfPath = path;
      if (this.archiveOutput) {
        this.status.textContent = archive ? `已保存到 ${path}，正在归档媒体…` : `已保存到 ${path}，正在登记导出记录…`;
        const saved = await this.archiveOutput({preview:this.preview,result,edition,layout,
          settings:{...this.settings,...result.pageOptions},path,archive,signal,
          format,content,...(format === 'pdf' ? {rasterDpi:pdfDpi} : {})});
        check();
        const lines = [`已保存到 ${path}`];
        const material = saved.archive;
        if (material.state === 'complete') lines.push(`媒体归档 ${material.path}`);
        if (material.state === 'partial') lines.push(`媒体归档存在缺项，详见 ${material.manifestPath}`);
        if (['failed','unverified'].includes(material.state)) {
          const reason = material.error?.message || '请核对归档目录与导出记录';
          lines.push(`媒体归档未确认完成：${reason}`);
        }
        if (saved.record.state !== 'saved') {
          const reason = saved.record.error?.message || '请核对导出记录目录';
          lines.push(`导出记录未确认保存：${reason}`);
        }
        this.status.textContent = lines.join('\n');
      } else this.status.textContent = `已保存到 ${path}`;
    } catch (error) {
      if (signal.aborted && !this.closed && !this.stale && !path) this.status.textContent = `已取消 ${label} 导出。`;
      else if (!signal.aborted && !this.closed) this.status.textContent = path
        ? `${label} 已保存到 ${path}\n${archive ? '归档' : '导出记录'}未完成：${error.message || error}`
        : `保存未完成：${error.message || error}`;
    } finally {
      this.writing = false;
      this.saveJob = null;
      this.resumePreview();
    }
  }
}
