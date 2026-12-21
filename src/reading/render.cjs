'use strict';

function inspect(root, expected) {
  const formulas=Array.from(root.querySelectorAll('mjx-container,.MathJax,.katex,math')).filter(
    n=>!n.parentElement?.closest('mjx-container,.MathJax,.katex,math,svg'));
  const diagrams=Array.from(root.querySelectorAll('.block-language-tikz,.block-language-tikzjax'));
  const images=Array.from(root.querySelectorAll('img'));
  const unloaded=images.filter(img=>!img.complete || !img.naturalWidth);
  if (unloaded.some(img=>img.complete && (img.currentSrc || img.getAttribute('src'))))
    throw new Error('图片加载失败，请检查原文中的图片链接。');
  const waitingEmbed=Array.from(root.querySelectorAll('.internal-embed,.markdown-embed')).some(el=>
    !el.matches('.is-loaded,img,svg') && !el.querySelector('img,svg,.markdown-embed-content:not(:empty)'));
  const raw=Array.from(root.querySelectorAll('.math-inline,.math-block')).some(node=>
    !node.matches('mjx-container,.MathJax,.katex,math') && !node.querySelector('mjx-container,.MathJax,.katex,math'));
  if (root.querySelector('.mjx-merror,mjx-merror,[data-mjx-error],[data-mml-node="merror"],.MathJax_Error,.katex-error'))
    throw new Error('公式渲染出错，请检查原文中的数学公式。');
  if (root.querySelector('.tikzjax-error,.tikzjax-warning-chip[title^="TeX reported: "]'))
    throw new Error('TikZ 编译出错，请检查原图。');
  if (root.querySelector('.is-error.internal-embed,.internal-embed .embed-error,.markdown-embed-error'))
    throw new Error('嵌入内容加载失败，请检查原文链接。');
  let pending='';
  if (root.ownerDocument.fonts?.status==='loading') pending='字体';
  else if (unloaded.length || images.length<expected.images)
    pending='图片（'+(unloaded.length+Math.max(0,expected.images-images.length))+' 张）';
  else if (raw || expected.math>formulas.length) pending='数学公式';
  else if (diagrams.length<expected.diagrams || diagrams.some(el=>!el.querySelector('svg')) ||
    root.querySelector('.tikzjax-placeholder,pre code.language-tikz,pre code.language-tikzjax')) pending='TikZ 图形';
  else if (waitingEmbed || root.querySelector('[aria-busy="true"],.markdown-embed .markdown-embed-content:empty'))
    pending='嵌入内容';
  return {pending,images,formulas,diagrams};
}

// One host render keeps link definitions, footnotes, TeX and plugin extensions
// in the same Markdown context. The connected node belongs to this job alone.
module.exports = function createReadingRenderer({
  native, beforeDeadline, signals, deadlines, bindCallouts, finishMath, budgetFor,
  source, layoutOptions
}) {
  async function populate(job,plan) {
    const {app,path,owner,signal,check,root,pause}=job;
    const budget=budgetFor(plan.markdown);
    job.expected=source.requirements(plan.markdown);
    job.budget=budget;
    const deadline=performance.now()+budget;
    if (job.expected.diagrams) root.classList.add('tikzjax-offscreen');
    signals.set(root,signal);
    deadlines.set(root,deadline);
    try {
      await beforeDeadline(()=>native(app,plan.markdown,root,path,owner),deadline,'全文 Markdown 渲染',signal);
      check();
      source.finishEmbeds(root,plan.showNumbers);
      // The '-' in source, not a recycled host fold state, selects answers.
      // Only these verified blocks are opened. Leave ordinary notes alone.
      let answers;
      try { answers=bindCallouts(root,{blocks:plan.blocks,targets:plan.answers}); }
      catch { throw new Error('引用框的类型、数量或嵌套层级与原文不符，请检查引用边界。'); }
      for (const answer of answers) {
        answer.classList.remove('is-collapsed');
        if (answer.getAttribute('aria-expanded')==='false') answer.setAttribute('aria-expanded','true');
        const content=answer.querySelector(':scope > .callout-content');
        if (!content) throw new Error('答案框没有正文容器，请检查原文。');
        if (content.style.display==='none') content.style.removeProperty('display');
        if (content.getAttribute('aria-hidden')==='true') content.removeAttribute('aria-hidden');
      }
      await pause();
      for (const el of root.querySelectorAll('img')) if(el.loading==='lazy') el.loading='eager';
    } finally {
      signals.delete(root);
      deadlines.delete(root);
    }
  }

  async function prepare(job,deadline) {
    const {root,expected,signal,check}=job;
    if ((expected.math || root.querySelector('.math,mjx-container')) && typeof finishMath==='function') {
      await beforeDeadline(()=>finishMath(),deadline,'公式排版',signal);
      check();
    }
  }
  async function resources(job,deadline) {
    const {root,expected,signal,check,pause,decoded}=job;
    const fonts=root.ownerDocument.fonts;
    // Discover font requests before awaiting FontFaceSet.ready. Read no
    // block heights until the load, decode and quiet-state checks complete.
    void root.offsetWidth;
    if (fonts?.ready) await beforeDeadline(()=>fonts.ready,deadline,'字体加载',signal);
    check();
    const current=inspect(root,expected);
    for (const img of current.images) if (img.loading==='lazy') img.loading='eager';
    if (current.pending) return current;
    // Release the transient off-screen hint before checking final geometry.
    if (root.classList.contains('tikzjax-offscreen')) root.classList.remove('tikzjax-offscreen');
    for (let i=0;i<current.images.length;i+=16) {
      const slice=current.images.slice(i,i+16);
      await beforeDeadline(()=>Promise.all(slice.map(async img=>{
        const key=img.currentSrc||img.src;
        if (typeof img.decode!=='function' || decoded.get(img)===key) return;
        try {await img.decode();decoded.set(img,key);}
        catch {if(key===(img.currentSrc||img.src)) throw new Error('图片无法解码，请检查原图。');}
      })),deadline,'图片解码',signal);
      check();
      if (i+16<current.images.length) await pause();
    }
    if (!job.optionsReady) {
      job.optionsReady=true;
      layoutOptions(root);
    }
    return current;
  }
  return {populate,prepare,resources};
};
