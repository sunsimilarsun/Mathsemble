import {
  handoutPlan, mwbAssemblyCore as core, mwbAssemblyMarkdown, typographyCss, paginatePrintDocument,
  mwbPrintScriptDiagnostic,
  mwbBeforeDeadline, mwbCreateRenderOwner, mwbReleaseRenderOwner, mwbRenderMarkdown,
  mwbRenderColumnMath, mwbRenderSignalFor, mwbRenderDeadlineFor, mwbWithAnswerMeasurement,
  mwbTeacherMeasurementPlan, teacherSolutionHeights, DEFAULT_SPACE_SETTINGS, injectSpaceNodes, auditSpaceGeometry,
  waitForStableRender, layoutOptionGrids, mwbHandoutQuestionPlan, mwbApplyHandoutQuestions,
  mwbTrialDetailsFromMetadata, mwbCreateTrialHeader, mwbSourceMetadata, mwbEmbeddedCardPrintDisplay
} from 'mathsemble:shared';
import { freezeOfflineResources, serializeOfflineHtml, serializePaginatedHtml } from './offline-html.mjs';
import { createMobileMediaSnapshot } from './material-archive.mjs';

const bodyWidths = { default: '178mm', 'two-column': '85mm', trial: 'calc(170mm - 2px)' };
const offscreenStyle = 'position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none;';
const measurementTimeout = 30000;
const structureMessages = new Map([
  ['empty-block', '五级块标题后没有正文'],
  ['empty-block-title', '五级块标题为空，请填写块名称'],
  ['heading-space', '五级块标题的 ##### 后缺少空格'],
  ['legacy-label', '疑似独立块未使用五级标题'],
  ['orphan-answer', '答案位于五级块之外，无法按完整内容块分页']
]);

function structureMessage({ line, code }) {
  return `第 ${line} 行：${structureMessages.get(code) || '请核对五级块结构'}`;
}

// Claim alternative-layout math before the host's normal-width math renderer.
export function renderA4Math(element) {
  if (!element.closest('.mwb-mobile-a4-render')) return;
  return mwbRenderColumnMath(element, {
    signal: mwbRenderSignalFor(element), deadline: mwbRenderDeadlineFor(element)
  });
}

function createRenderWorkspace(doc, layout) {
  const workspace = doc.createElement('div');
  workspace.className = 'mwb-page mwb-mobile-a4-render';
  workspace.dataset.mwbLayout = layout;
  workspace.setAttribute('aria-hidden', 'true');
  workspace.inert = true;
  workspace.style.cssText = offscreenStyle + 'box-sizing:border-box;margin:0;padding:0;width:' + bodyWidths[layout] + ';';
  doc.body.append(workspace);
  return workspace;
}

function createPrintableRoot(workspace) {
  const root = workspace.ownerDocument.createElement('main');
  root.className = 'mwb-export-doc mwb-typography mwb-print-document';
  root.dataset.mwbLayout = workspace.dataset.mwbLayout;
  workspace.append(root);
  return root;
}

async function renderForPaper({ app, root, markdown, path, owner, signal, onResources, onAsset }) {
  await mwbRenderMarkdown(app, markdown, root, path, owner, undefined, signal);
  for (const image of root.querySelectorAll('img[loading="lazy"]')) image.loading = 'eager';
  const warnings = await waitForStableRender(root, markdown, undefined, measurementTimeout, signal);
  // A TikZ processor can still be finishing after MarkdownRenderer resolves.
  // Keep the render connected while waiting, with a separate bounded budget.
  if (warnings.some(issue => issue.startsWith('TikZ'))) {
    const deadline = performance.now() + measurementTimeout;
    let pending = warnings;
    while (pending.some(issue => issue.startsWith('TikZ')) && performance.now() < deadline) {
      pending = await waitForStableRender(root, markdown, undefined, deadline - performance.now(), signal);
    }
    if (pending.some(issue => issue.startsWith('TikZ'))) throw new Error('TikZ 矢量图未完成渲染');
  }
  onResources?.();
  await freezeOfflineResources(root, { app, sourcePath: path, signal, onAsset });
  const remaining = await waitForStableRender(root, markdown, undefined, measurementTimeout, signal);
  if (remaining.length) throw new Error('A4 内容未完整渲染：' + remaining.join('；'));
  signal?.throwIfAborted();
}

async function measureStudentSpaces({ app, workspace, markdown, path, options, count, owner, signal, onAsset }) {
  const measurement = mwbWithAnswerMeasurement(workspace, () => mwbTeacherMeasurementPlan(markdown, options));
  // Use the same column width and desktop measurement logic as the final edition.
  // The inert workspace is detached before even creating a student snapshot.
  const root = createPrintableRoot(workspace);
  const measureOwner = mwbCreateRenderOwner(owner);
  try {
    await renderForPaper({ app, root, markdown: measurement.markdown, path, signal, owner: measureOwner, onAsset });
    layoutOptionGrids(root);
    return teacherSolutionHeights(root, count, measurement);
  } catch {
    signal?.throwIfAborted();
    throw new Error('学生版的答题留白无法测量。请在教师版核对对应公式和附件。');
  } finally {
    root.remove();
    mwbReleaseRenderOwner(owner, measureOwner);
  }
}

function assignQuestionSources(root, rows = []) {
  const byId = new Map();
  for (const question of root.querySelectorAll('.mwb-handout-question')) {
    const start = Number(question.dataset.mwbSourceStart);
    const row = rows.find(candidate => candidate.startLine <= start && start <= candidate.endLine);
    if (!row?.path) continue;
    const id = question.dataset.mwbQuestionId;
    question.dataset.mwbSourcePath = row.path;
    question.dataset.mwbDiagnosticId = id;
    byId.set(id, row.path);
  }
  return byId;
}

async function paginateOfflineHtml(markup, doc, sources, signal, title, { includeTitle, includeToc, showQuestionNumbers }) {
  const frame = doc.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = offscreenStyle + 'width:210mm;height:297mm;border:0;';
  const deadline = performance.now() + measurementTimeout;
  try {
    await mwbBeforeDeadline(() => new Promise((resolve, reject) => {
      frame.onload = resolve;
      frame.onerror = () => reject(new Error('A4 文档载入失败'));
      frame.srcdoc = markup;
      doc.body.append(frame);
    }), deadline, 'A4 文档载入', signal);
    const isolated = frame.contentDocument;
    const paper = isolated?.querySelector('.mwb-export-doc');
    if (!paper || !isolated.defaultView) throw new Error('A4 排版正文载入失败');
    await mwbBeforeDeadline(async () => {
      await isolated.fonts?.ready;
      await Promise.all([...isolated.images].map(async image => {
        try { await image.decode?.(); } catch { /* Give failed media a useful diagnostic below. */ }
        if (!image.complete || !image.naturalWidth) throw new Error('内联图片无法显示：' + (image.alt || '无图片说明'));
      }));
    }, deadline, 'A4 图片与字体载入', signal);
    signal?.throwIfAborted();
    let report;
    try {
      paper.dataset.mwbIncludeTitle = String(includeTitle !== false);
      paper.dataset.mwbIncludeToc = String(!!includeToc);
      paper.dataset.mwbShowQuestionNumbers = String(showQuestionNumbers !== false);
      if (includeTitle !== false) paper.dataset.mwbDocumentTitle = title;
      report = paginatePrintDocument(paper);
    } catch (error) {
      const path = sources.get(error?.mwbDiagnosticTarget);
      const { message: printableMessage } = mwbPrintScriptDiagnostic(error);
      const message = printableMessage.replaceAll('PDF', 'A4');
      throw new Error(path ? `${message}（来源：${path}）` : message);
    }
    signal?.throwIfAborted();
    return { report, html: serializePaginatedHtml(isolated) };
  } finally {
    frame.onload = frame.onerror = null;
    frame.remove();
  }
}

export async function prepareA4({ app, file, assemblyPreview, planSettings, edition, layout, embeddedCardDisplay, pageOptions = {},
  owner, document: doc = document, signal, onProgress }) {
  if (edition !== 'student' && edition !== 'teacher') throw new Error('未知的 A4 内容版本');
  const output = core.validateOutputSettings(planSettings.output);
  const appearance = layout ?? output.layout;
  if (!Object.hasOwn(bodyWidths, appearance)) throw new Error('未知的 A4 版式');
  const { markdown, sourceMap, embeddedCards = [] } = assemblyPreview;
  const structure = mwbHandoutQuestionPlan(markdown);
  if (structure.errors.length) throw new Error(structure.errors.map(structureMessage).join('；'));
  const { showTitle, metaSelections } = mwbEmbeddedCardPrintDisplay(embeddedCardDisplay);
  const damagedTitle = showTitle && embeddedCards.find(card => card.titleError);
  if (edition === 'student' && damagedTitle) throw new Error(`题卡题名无法排版（来源：${damagedTitle.path}）`);
  const withTitles = source => mwbAssemblyMarkdown.withEmbeddedCardTitles(source, embeddedCards, showTitle);
  const titled = withTitles(structure.markdown);
  const workspace = createRenderWorkspace(doc, appearance);
  const renderOwner = mwbCreateRenderOwner(owner);
  const media = createMobileMediaSnapshot(app.vault);
  try {
    signal?.throwIfAborted();
    const projected = mwbWithAnswerMeasurement(workspace, () => handoutPlan(titled, edition, output.solutionOptions));
    let heights = [];
    if (projected.solutionCount) {
      onProgress?.(`正在测量 ${projected.solutionCount} 处答题留白`);
      heights = await measureStudentSpaces({ app, workspace,
        markdown: withTitles(markdown),
        path: file.path, options: output.solutionOptions, count: projected.solutionCount, owner: renderOwner, signal, onAsset: media.capture });
    }

    onProgress?.('正在排版公式、图片和题目');
    const root = createPrintableRoot(workspace);
    let sources;
    await renderForPaper({ app, root, markdown: projected.markdown, path: file.path, owner: renderOwner, signal, onAsset: media.capture,
      onResources: () => {
        mwbApplyHandoutQuestions(root, structure, file.path, false, {
          byLine: new Map(embeddedCards.map(card => [card.line, card])), showTitle, fields: metaSelections[edition],
          showQuestionNumbers:pageOptions.showQuestionNumbers !== false
        });
        sources = assignQuestionSources(root, sourceMap);
        onProgress?.('正在内联图片');
      } });
    if (projected.solutionCount) {
      injectSpaceNodes(root, heights, { ...DEFAULT_SPACE_SETTINGS, ...output.spaceSettings },
        doc, projected.skipSpaces, projected.targets);
    }
    layoutOptionGrids(root);
    if (edition === 'student') auditSpaceGeometry(root);
    if (appearance === 'trial') root.prepend(mwbCreateTrialHeader(doc, mwbTrialDetailsFromMetadata(mwbSourceMetadata(markdown))));

    onProgress?.('正在内联公式和 TikZ 字体');
    const isolatedMarkup = await serializeOfflineHtml(root, { app, title: file.basename + ' · ' + (edition === 'student' ? '学生版' : '教师版'),
      css: typographyCss, sourceDocument: doc, signal, includeDiagnostics: true, onAsset: media.capture });
    signal?.throwIfAborted();
    onProgress?.('正在按 A4 纸张分页');
    const result = await paginateOfflineHtml(isolatedMarkup, doc, sources, signal, file.basename, pageOptions);
    const warnings = structure.warnings.map(structureMessage);
    const relaxed = result.report.relaxedGroupBindings?.length;
    if (relaxed) warnings.push(`${relaxed} 处超长内容已按印刷版式续页`);
    return { ...result, pageOptions, warnings, media, canSave: true };
  } finally {
    workspace.remove();
    mwbReleaseRenderOwner(owner, renderOwner);
  }
}
