'use strict';

const quotePattern = /^(?: {0,3}>[ \t]?)*[ \t]*/;
const embedPattern = /^((?: {0,3}>[ \t]?)* {0,3})(!!?)\[\[([^\[\]#|\r\n]+)\]\][ \t]*$/;
const indentPattern = /^(?: {0,3}>[ \t]?)*(?: {4}|\t)/;

function validTarget(target) {
  return typeof target === 'string' && target.trim() && !/[\u0000-\u001f\u007f\[\]#|\\]/.test(target) &&
    !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(target.trim());
}
function linkTarget(target) {
  if (!validTarget(target)) throw Error('请选择有效的整题笔记链接，不能带标题片段或别名。');
  return target.trim();
}

function escaped(text,position) {
  let start=position;
  while (start>0 && text[start-1]==='\\') start--;
  return (position-start)%2===1;
}

// Record the literal ranges in original editor offsets. Their line boundaries
// stay available so an explicitly selected whole question can carry its math,
// code and comments while a partial selection cannot split them.
function documentLines(text) {
  if (typeof text!=='string' || text.includes('\r')) throw Error('请使用编辑器中的 LF 换行文本。');
  const lines=text.split('\n'), starts=[];
  let offset=0;
  for (const line of lines) { starts.push(offset); offset+=line.length+1; }
  const ranges=[];
  const yaml=/^\uFEFF?---[ \t]*$/.test(lines[0]);
  const tokens=/^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})([^\n]*)|^(?: {0,3}>[ \t]?)*(?: {4}|\t)[^\n]*|<!--|%%|<(pre|code|script|style|textarea|table|div|details|figure)\b[^>]*>|`+|\$\$?|\\[\[(]/gim;
  if (yaml) {
    const end=lines.findIndex((line,i)=>i>0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
    const to=end<0 ? text.length+1 : starts[end]+lines[end].length;
    ranges.push({from:0,to});
    tokens.lastIndex=to;
  }
  let match;
  while ((match=tokens.exec(text))) {
    const from=match.index, token=match[0];
    let to;
    if (match[1] && !(match[1][0]==='`' && match[2].includes('`'))) {
      const fence=match[1];
      const closing=new RegExp('^(?: {0,3}>[ \\t]?)* {0,3}'+fence[0]+'{'+fence.length+',}[ \\t]*$','gm');
      closing.lastIndex=tokens.lastIndex;
      const found=closing.exec(text);
      to=found ? closing.lastIndex : text.length+1;
    } else if (indentPattern.test(token)) {
      // Keep a run of indented code together, including its internal blank lines.
      const rest=/\n(?:[ \t]*\n)*(?: {0,3}>[ \t]?)*(?: {4}|\t)[^\n]*/y;
      rest.lastIndex=tokens.lastIndex;
      to=tokens.lastIndex;
      while (rest.exec(text)) to=rest.lastIndex;
    } else if (escaped(text,from)) {
      continue;
    } else if (match[3]) {
      const close=new RegExp('</'+match[3]+'\\s*>','ig');
      close.lastIndex=tokens.lastIndex;
      to=token.endsWith('/>') ? tokens.lastIndex : close.exec(text) ? close.lastIndex : text.length+1;
    } else if (token==='<!--' || token==='%%') {
      const close=token==='%%' ? '%%' : '-->', end=text.indexOf(close,tokens.lastIndex);
      to=end<0 ? text.length+1 : end+close.length;
    } else {
      const code=/^`+$/.test(token);
      if (!code && !['$','$$','\\[','\\('].includes(token)) continue;
      const close=token==='\\[' ? '\\]' : token==='\\(' ? '\\)' : token;
      let at=tokens.lastIndex;
      while ((at=text.indexOf(close,at))>=0) {
        if (token==='$' && /\n[ \t]*\n/.test(text.slice(from,at))) break;
        if (code ? text[at-1]!=='`' && text[at+close.length]!=='`' :
            !escaped(text,at) && !(token==='$' && (text[at-1]==='$' || text[at+1]==='$'))) {
          to=at+close.length; break;
        }
        at+=close.length;
      }
      if (to===undefined && !code && token!=='$') to=text.length+1;
    }
    if (to!==undefined) {
      ranges.push({from,to});
      tokens.lastIndex=to;
    }
  }
  function containing(pos) {
    let lo=0,hi=ranges.length;
    while (lo<hi) {
      const mid=Math.floor((lo+hi)/2);
      if (ranges[mid].to<=pos) lo=mid+1;
      else hi=mid;
    }
    const range=ranges[lo];
    return range?.from<=pos ? range : null;
  }
  function checkLine(line) {
    if (!Number.isInteger(line) || line<0 || line>=lines.length) throw Error('行号已变化，请重新选择位置。');
  }
  function checkBoundary(line) {
    const pos=starts[line] ?? text.length, range=containing(pos);
    if ((yaml && line===0) || (range && range.from<pos))
      throw Error('该位置会拆开讲义属性、公式、代码或注释，请选择完整内容的边界。');
  }
  return {lines,starts,containing,checkLine,checkBoundary,yaml};
}

function embedAt(doc,line) {
  const match=embedPattern.exec(doc.lines[line]);
  if (!match || !validTarget(match[3]) || doc.containing(doc.starts[line]+match[1].length)) return null;
  const target=match[3].trim();
  const from=doc.starts[line]+match[1].length+match[2].length+2+match[3].indexOf(target);
  return {line,target,from,to:from+target.length};
}
function listEmbeds(text,{numberedOnly=false}={}) {
  const doc=documentLines(text), result=[];
  for (let line=0;line<doc.lines.length;line++) {
    if (numberedOnly && !/^ {0,3}!!\[\[/.test(doc.lines[line])) continue;
    const embed=embedAt(doc,line);
    if (embed) result.push(embed);
  }
  return result;
}
function listHeadings(text) {
  const doc=documentLines(text), result=[];
  for (let line=0;line<doc.lines.length;line++) {
    const match=/^( {0,3})(#{1,6})(?:[ \t]+(.*)|$)/.exec(doc.lines[line]);
    if (match && !doc.containing(doc.starts[line]+match[1].length))
      result.push({line,level:match[2].length,title:(match[3] || '').replace(/(?:^|[ \t]+)#+[ \t]*$/,'').trim()});
  }
  return result;
}
function replaceEmbed(text,line,newTarget) {
  const doc=documentLines(text);
  doc.checkLine(line);
  const embed=embedAt(doc,line);
  if (!embed) throw Error('所选行没有可替换的独立整题嵌入。');
  return {from:embed.from,to:embed.to,insert:linkTarget(newTarget)};
}
// Markdown lets an ordinary paragraph continue inside a blockquote even if
// its next line has fewer ">" markers. An empty line at the outer depth ends it.
function quoteBreak(left='',right='') {
  const leftPrefix=quotePattern.exec(left)[0], rightPrefix=quotePattern.exec(right)[0];
  const depth=prefix=>(prefix.match(/>/g) || []).length;
  if (left===leftPrefix || right===rightPrefix || depth(leftPrefix)<=depth(rightPrefix)) return null;
  if (/^#{1,6}(?:[ \t]|$)/.test(right.slice(rightPrefix.length))) return null;
  return rightPrefix.trimEnd();
}
function blankRow(row) {
  return typeof row==='string' && quotePattern.exec(row)[0]===row;
}
function inlineEmbedTarget(target,mode) {
  if (mode == null) return linkTarget(target);
  if (!['card','question','question-set'].includes(mode)) throw Error('不支持的嵌入用途。');
  const parts=typeof target==='string' && target.split('#');
  if (!parts || parts.length>2 || !validTarget(parts[0]) ||
      (parts.length===2 && (!parts[1].trim() || /[\u0000-\u001f\u007f\[\]#|\\]/.test(parts[1]))))
    throw Error('请选择可准确定位的 Markdown 笔记或标题。');
  return parts.join('#').trim();
}
function insertEmbed(text,line,newTarget,after=true,prefixLine=line,mode=null) {
  const doc=documentLines(text);
  doc.checkLine(line);
  doc.checkLine(prefixLine);
  const prefix=quotePattern.exec(doc.lines[prefixLine])[0];
  if (mode==='question' && prefix.includes('>'))
    throw Error('请在正文顶层插入要编号的题目；仅用于引用时请选择「插入卡片」。');
  const embed=prefix+(mode==='question'?'!![[':'![[')+inlineEmbedTarget(newTarget,mode)+']]';
  let row=doc.lines[line], fillBlank=row===prefix;
  if (indentPattern.test(row) || indentPattern.test(prefix))
    throw Error('请在缩进代码以外的正文或引用行插入题卡。');
  // Retain a separator already beside the target on the side that needs it.
  if (after && quoteBreak(row,embed)!==null && blankRow(doc.lines[line+1]) && line+1<doc.lines.length-1) line++;
  else if (!after && quoteBreak(embed,row)!==null && blankRow(doc.lines[line-1])) line--;
  if (row!==doc.lines[line]) {row=doc.lines[line];fillBlank=false;}
  const start=doc.starts[line];
  const previous=doc.lines[line-(fillBlank || !after ? 1 : 0)] || '';
  const next=doc.lines[line+(fillBlank || after ? 1 : 0)] || '';
  const beforeBreak=quoteBreak(previous,embed), afterBreak=quoteBreak(embed,next);
  const leading=beforeBreak===null ? '' : beforeBreak+'\n';
  const trailing=afterBreak!==null && (fillBlank || quoteBreak(previous,next)===null) ? '\n'+afterBreak : '';
  if (fillBlank) {
    doc.checkBoundary(line);
    const at=start+row.length;
    if (doc.containing(at)) throw Error('请选择公式、代码或注释以外的空行。');
    const eol=at===text.length && text.endsWith('\n') ? '\n' : '';
    return {from:start,to:at,insert:leading+embed+trailing+eol};
  }
  doc.checkBoundary(line+(after?1:0));
  const at=after ? start+row.length : start;
  const inserted=leading+embed+trailing;
  return {from:at,to:at,insert:after ? '\n'+inserted : inserted+'\n'};
}
function insertManualQuestion(text,line) {
  const doc=documentLines(text);
  doc.checkLine(line);
  const row=doc.lines[line], pos=doc.starts[line];
  if (quotePattern.exec(row)[0]?.includes('>') || indentPattern.test(row) ||
      /^ {0,3}(?:#{1,6}(?:[ \t]|$)|!+\[|[-+*]\s|\d+[.)]\s)/.test(row) || doc.containing(pos))
    throw Error('请选择正文题干或正文空行；不要在标题、已嵌入题、引用或受保护内容中重复标记。');
  doc.checkBoundary(line);
  if (!row.trim()) {
    if (doc.containing(pos+row.length)) throw Error('请选择正文空行。');
    return {from:pos,to:pos+row.length,insert:'!![]\n\n'};
  }
  // Put the marker above a full source line to avoid splitting mathematical
  // syntax or introducing a new prompt paragraph into pasted prose.
  return {from:pos,to:pos,insert:'!![]\n\n'};
}
function moveLines(text,startLine,endLine,targetLine,after=false) {
  const doc=documentLines(text), {lines,starts}=doc;
  for (const line of [startLine,endLine,targetLine]) doc.checkLine(line);
  const count=lines.length-(text.endsWith('\n')?1:0);
  if (startLine>endLine || endLine>=count || !text) throw Error('请选择要移动的完整正文行。');
  if (targetLine>=startLine && targetLine<=endLine) throw Error('目标位于所选内容内。');
  let destination=Math.min(count,targetLine+(after?1:0));
  if (after && destination<count && blankRow(lines[destination]) &&
      quoteBreak(lines[targetLine],lines[startLine])!==null) destination++;
  else if (!after && blankRow(lines[destination-1]) &&
      quoteBreak(lines[endLine],lines[targetLine])!==null) destination--;
  if (destination>=startLine && destination<=endLine+1) throw Error('目标位于所选内容内或已经在原位。');
  doc.checkBoundary(startLine);
  doc.checkBoundary(endLine+1);
  doc.checkBoundary(destination);
  const before=destination<startLine;
  const first=before ? destination : startLine, last=before ? endLine : destination-1;
  const moved=lines.slice(startLine,endLine+1);
  const across=before ? lines.slice(destination,startLine) : lines.slice(endLine+1,destination);
  const left=before ? moved : across, right=before ? across : moved;
  const breaks=[quoteBreak(lines[first-1],left[0]),quoteBreak(left.at(-1),right[0]),quoteBreak(right.at(-1),lines[last+1])];
  const ordered=[...(breaks[0]===null?[]:[breaks[0]]),...left,...(breaks[1]===null?[]:[breaks[1]]),...right,
    ...(breaks[2]===null?[]:[breaks[2]])];
  if (first===0 && /^\uFEFF?---[ \t]*$/.test(ordered[0]) && !doc.yaml)
    throw Error('移动后文件首行会变成讲义属性分隔符，请调整所选范围。');
  if (last===count-1 && !text.endsWith('\n') && ordered.at(-1)==='')
    throw Error('移动会改变文件的末尾换行，请将空行与其后正文一起移动。');
  return {from:starts[first],to:starts[last]+lines[last].length,insert:ordered.join('\n')};
}

module.exports={listEmbeds,listHeadings,replaceEmbed,insertEmbed,insertManualQuestion,moveLines};
