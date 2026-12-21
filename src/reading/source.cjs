'use strict';

// The existing Markdown engine owns all marker parsing. In continuous reading
// an answer- is the only visible minus block, and a hidden ancestor owns its
// entire subtree. Keep ordinary Callouts native, including their +/- spelling.
module.exports = function createReadingSource({
  parseCallouts, projectCallouts, describe, stripFrontmatter, rewriteAnswers, normalizeBlanks,
  withMeasurement, withCardTitles, cardDisplay, expandEmbeds, isQuestionNote, scopeFor, watch,
  beforeDeadline, metadata, inlineNumber, scanLines, mediaIn
}) {
  function visibleSource(source) {
    const projected=projectCallouts(source,'teacher',{teacherVisibleCallouts:[]});
    const original=source.split('\n');
    const lines=projected.markdown.split('\n');
    const headers=parseCallouts(projected.markdown).blocks;
    if (headers.length!==projected.blocks.length) throw new Error('全文渲染的引用框数量与原文不一致');
    for (let i=0;i<headers.length;i++) {
      const block=projected.blocks[i], header=headers[i];
      if (header.type!==block.type || header.depth!==block.depth)
        throw new Error('全文渲染的引用框层级与原文不一致');
      if (!block.teacherOnly) lines[header.start]=original[block.start];
    }
    return {markdown:lines.join('\n'),blocks:projected.blocks.map(describe),
      answers:projected.blocks.filter(b=>b.teacherOnly).map(describe)};
  }

  // A hidden reference must not fetch an unrelated file or make a broken
  // hidden link block reading. Retain quote depth and offsets for the host's
  // cached heading/block positions. No original text is written back.
  function forExpansion(text) {
    if (!text.includes('![')) return text;
    const {lines,blocks}=parseCallouts(text);
    let end=0;
    for (const block of blocks) {
      if (block.start<end || !block.teacherOnly || block.type==='answer') continue;
      end=block.end;
      for (let i=block.start;i<end;i++) {
        const row=lines[i];
        const keep=i===block.start ? row.prefix+'[!'+block.type+']-' : row.prefix;
        row.line=keep.padEnd(row.line.length,' ');
      }
    }
    return end ? lines.map(r=>r.line).join('\n') : text;
  }

  // Only the active note and the Markdown files actually reached by its
  // references are read. Watch from before the first read until the view
  // closes. A reference used many times still has one immutable input.
  async function read({app,file,path,signal,check,pause,observe,onChange,dependencies}) {
    const vault=app.vault, scope=scopeFor(app,file);
    const files=new Map(), deadline=performance.now()+60000;
    observe(watch(vault,scope,onChange,()=>Array.from(dependencies)));
    const load=async note=>{
      check();
      if (files.has(note.path)) return files.get(note.path).prepared;
      const key=note.path;
      dependencies.add(key);
      const text=await beforeDeadline(()=>vault.read(note),Math.min(deadline,performance.now()+15000),'读取正文和嵌入',signal);
      check();
      if (typeof text!=='string' || note.path!==key || vault.getAbstractFileByPath(key)!==note)
        throw new Error('正文或嵌入已变化，请重新渲染。');
      const prepared=forExpansion(text);
      files.set(key,{note,text,prepared});
      if (files.size%12===0) await pause();
      return prepared;
    };
    const input=await load(file);
    await pause();
    let resolved=0;
    const resolveLink=async(link,from)=>{
      check();
      // Repeated references do not hit the file reader, but expansion must
      // still give a cancel or file-open event a chance to run.
      if (++resolved%32===0) await pause();
      const dest=scope.resolveLink(link,from);
      if (dest?.path) dependencies.add(dest.path);
      return dest;
    };
    const expanded=await beforeDeadline(()=>expandEmbeds(input,path,{
      resolveLink,readFile:load,selectSubpath:scope.selectSubpath,isQuestionNote:text=>isQuestionNote(metadata(text))
    }),deadline,'展开嵌入',signal);
    check();
    let checked=0;
    for (const [key,{note,text}] of files) {
      check();
      const again=await beforeDeadline(()=>vault.read(note),Math.min(deadline,performance.now()+15000),'核对正文和嵌入',signal);
      check();
      if (again!==text || note.path!==key || vault.getAbstractFileByPath(key)!==note)
        throw new Error('读取期间正文或嵌入已变化，请重新渲染。');
      if (++checked%12===0) await pause();
    }
    return {expandedMarkdown:expanded.markdown,embeddedCards:expanded.embeddedCards || []};
  }

  function project(snapshot,target,preferences={}) {
    const embedded=cardDisplay(preferences.embeddedCardDisplay);
    const numbered=cardDisplay(preferences.numberedQuestionDisplay ?? preferences.embeddedCardDisplay);
    const cards=(snapshot.embeddedCards||[]).filter(c=>c.quoted?embedded.showTitle:numbered.showTitle);
    const input=withCardTitles(snapshot.expandedMarkdown,cards);
    const visible=visibleSource(stripFrontmatter(input));
    const markdown=withMeasurement(target,()=>normalizeBlanks(rewriteAnswers(visible.markdown,'teacher')));
    return {markdown,blocks:visible.blocks,answers:visible.answers,showNumbers:preferences.showQuestionNumbers!==false};
  }

  function finishEmbeds(root,showNumbers) {
    for (const end of root.querySelectorAll('span[data-mwb-embed-end]')) {
      const holder=end.parentElement;
      end.remove();
      if (holder!==root && holder.matches('p,div.el-p') && !holder.children.length && !holder.textContent.trim()) holder.remove();
    }
    for(const number of root.querySelectorAll('span.mwb-auto-question-number,span.mwb-question-set-number')) {
      const heading=number.closest('h5,h6');
      if(!heading || heading.closest('code,pre') || !/^[1-9]\d*\.$/.test(number.textContent.trim())) continue;
      const standalone=heading.textContent.trim()===number.textContent.trim() &&
        !heading.querySelector('img,mjx-container,.math,.katex,svg');
      if (!standalone) {if(!showNumbers) number.remove();continue;}
      const parent=heading.parentElement;
      const wrapper=parent!==root && parent.matches('div') && parent.children.length===1 &&
        parent.textContent.trim()===heading.textContent.trim() ? parent : heading;
      if(number.matches('.mwb-auto-question-number')) inlineNumber(wrapper,showNumbers?number.textContent.trim():null);
      else if(!showNumbers) wrapper.remove();
    }
  }

  function requirements(markdown) {
    const lines=scanLines(markdown,{renderMathGuard:true});
    let math=0, diagrams=0, fence=null;
    for (const row of lines) {
      if (row.yaml) continue;
      if (!row.code) { fence=null; math+=row.scan?.mathCount || 0; continue; }
      const mark=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(row.body);
      if (!mark) continue;
      if (fence && row.depth===fence.depth && mark[1][0]===fence.mark[0] &&
          mark[1].length>=fence.mark.length && !mark[2].trim()) { fence=null; continue; }
      if (fence && row.depth>=fence.depth) continue;
      fence={mark:mark[1],depth:row.depth};
      if (/^tikz(?:jax)?$/i.test(mark[2].trim())) diagrams++;
    }
    // Count declared, visible bitmap occurrences with the existing Markdown
    // resource scanner. A late host processor may not have inserted its img yet.
    const images=mediaIn(markdown).dependencies.filter(item=>item.status==='declared' &&
      (/\.(?:png|jpe?g|webp|bmp|avif|gif|ico)(?:$|[?#])/i.test(item.target) ||
        /^data:image\//i.test(item.target))).length;
    return {math,diagrams,images};
  }
  return {read,project,finishEmbeds,requirements};
};
