'use strict';

// One read pass only touches layout, never writes a per-block style. Coordinates
// are expressed in unscaled CSS pixels, relative to the same paper column on
// both platforms. Keep nested rectangles separate from top-level flow metrics.
async function measure(root, sheet, resources, check, pause) {
  const page=sheet.getBoundingClientRect(), frame=root.getBoundingClientRect();
  const css=sheet.ownerDocument.defaultView.getComputedStyle(sheet);
  const left=parseFloat(css.paddingLeft)+parseFloat(css.borderLeftWidth);
  const right=parseFloat(css.paddingRight)+parseFloat(css.borderRightWidth);
  const expected=page.width-left-right;
  if (!(expected>0) || Math.abs(page.width-210*96/25.4)>0.5 || Math.abs(frame.width-expected)>0.5 ||
      Math.abs(frame.left-page.left-left)>0.5 || Math.abs(page.right-frame.right-right)>0.5)
    throw new Error('当前视图没有得到固定的 A4 版心宽度，已停止测高。');
  const figures=resources.diagrams.map(d=>d.querySelector('svg'));
  const media=[...resources.images,...resources.formulas,...figures];
  const children=root.querySelectorAll(':scope > *,h1,h2,h3,h4,h5,h6,p,li,ol,ul,blockquote,pre,table,tr,hr,figure,'+
    '.callout,.callout-title,.callout-content,.mwb-handout-question,.mwb-exam-question-content,.math-block,'+
    '.internal-embed,.block-language-tikz,.block-language-tikzjax,img');
  const records=[], indexes=new WeakMap();
  const blocks=[];
  let previous=0;
  for (let i=0;i<media.length+children.length;i++) {
    if (i && i%96===0) { await pause(); check(); }
    if (i<media.length) {
      // A user can collapse an ordinary '+' note after reading it. The
      // native fold is a genuine layout change, not a failed asset.
      if (media[i]?.closest('.callout.is-collapsed > .callout-content')) continue;
      const box=media[i]?.getBoundingClientRect();
      if (!(box?.width>0 && box.height>0)) return null;
      continue;
    }
    const el=children[i-media.length];
    if (el.matches('script,style,template,link,meta,.mwb-page-break,[data-mwb-embed-end]') ||
        el.closest('svg,mjx-container,.katex,math')) continue;
    const r=el.getBoundingClientRect();
    if (!r.height && !el.matches('hr')) continue;
    const top=r.top-frame.top, bottom=r.bottom-frame.top;
    if (![top,bottom,r.width,r.height].every(Number.isFinite) || r.height<0)
      throw new Error('正文中出现无法测量的布局块。');
    let parent=el.parentElement;
    while (parent && parent!==root && !indexes.has(parent)) parent=parent.parentElement;
    const parentIndex=indexes.get(parent) ?? null;
    const item={index:records.length,parent:parentIndex,kind:el.matches('.callout')?'callout':el.localName,
      top,bottom,height:r.height,width:r.width,left:r.left-frame.left};
    if (parentIndex===null) {
      item.gapBefore=top-previous;
      previous=bottom;
      blocks.push(item.index);
    }
    indexes.set(el,item.index);
    records.push(Object.freeze(item));
  }
  check();
  // Some host extensions emit a single text node instead of a paragraph.
  // Keep this as one real layout block without wrapping or editing the text.
  if (!records.length && frame.height>0 && root.textContent.trim()) {
    records.push(Object.freeze({index:0,parent:null,kind:'text',top:0,bottom:frame.height,
      height:frame.height,width:frame.width,left:0,gapBefore:0}));
    blocks.push(0);
  }
  if (frame.height===0 && root.textContent.trim() && !root.querySelector('style,script'))
    throw new Error('正文尚无可测高度。');
  const extra=Math.max(0,root.scrollWidth-frame.width-0.5);
  return Object.freeze({paperWidth:page.width,paperHeight:page.height,width:frame.width,height:frame.height,
    marginLeft:left,marginRight:right,
    scrollWidth:Math.max(page.width,frame.left-page.left+frame.width+extra),
    contentWidth:root.scrollWidth,records:Object.freeze(records),blocks:Object.freeze(blocks),
    images:resources.images.length,formulas:resources.formulas.length,diagrams:figures.length});
}

function same(a,b) {
  if (!a || a.records.length!==b.records.length ||
      ['paperWidth','paperHeight','marginLeft','marginRight','width','height','contentWidth','images','formulas','diagrams'].some(key=>a[key]!==b[key])) return false;
  return a.records.every((before,i)=>{
    const after=b.records[i];
    return before.kind===after.kind && before.parent===after.parent &&
      ['left','top','height','width'].every(key=>Math.abs(before[key]-after[key])<0.1);
  });
}

module.exports = {measure,same};
