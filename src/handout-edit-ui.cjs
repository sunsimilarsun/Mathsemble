'use strict';

const excerpt = (text, limit = 100) => {
  const value = text.trim().replace(/\s+/g, ' ');
  return value.length > limit ? value.slice(0, limit - 1) + '…' : value;
};

const anchor = /^\s*<a\b(?=[^>]*\b(?:id|name)\s*=)[^>]*>\s*<\/a>\s*$/i;
const manualMarker = /^ {0,3}(?:!!\[\](?:[ \t]+.*)?|<!-- 题目 -->)[ \t]*$/;
const comment = /^\s*<!--.*-->\s*$/;

function anchorBefore(lines, line) {
  let first = line;
  for (let i = line - 1; i >= 0; i--) {
    if (manualMarker.test(lines[i])) break;
    if (anchor.test(lines[i])) first = i;
    else if (lines[i].trim() && !comment.test(lines[i])) break;
  }
  return first;
}

function questionGroups(lines, embeds, headings, resolveQuestion) {
  const breaks = new Set(headings.map(heading => heading.first));
  const embedLine = /^\s*(?:>\s*)*!{1,2}\[\[[^\]]+\]\]\s*$/;
  const sectionNote = /^\s*>\s*\[!teacher\][-+]?\s*(?:独立(?:教师)?(?:注|说明)|全(?:章|节|课|班))/;
  for (let i = 0; i < lines.length; i++) {
    // A standalone knowledge fragment can have a #subheading and therefore
    // never appear in the list of whole-note question links.
    if (manualMarker.test(lines[i]) || anchor.test(lines[i]) || embedLine.test(lines[i]) || sectionNote.test(lines[i]) ||
        /^\s*>\s*\[!(?:question|knowledge)\]/i.test(lines[i])) breaks.add(i);
  }
  const groups = [];
  let headingIndex = -1;
  for (const embed of embeds) {
    while (headings[headingIndex + 1]?.line < embed.line) headingIndex++;
    const heading = headings[headingIndex];
    const question = resolveQuestion(embed.target);
    if (!question) continue;
    let preceding = embed.line - 1;
    while (preceding >= 0 && !lines[preceding].trim()) preceding--;
    // An immediately preceding H5 or standalone handwritten question number belongs with its card.
    const label = (lines[preceding] || '').trim().replace(/^\*\*(.*)\*\*$/, '$1');
    const numbered = /^[【[(（]?\s*(?:第\s*[\d一二三四五六七八九十百]+\s*题|(?:例题?|变式|练习|检测|题)\s*[\d一二三四五六七八九十百]+)\s*[】\])）.、：:]?$/.test(label);
    // Grouped handouts put the first card underneath an H3–H5 with optional directions.
    // A second card under the same heading is its own occurrence.
    const belowTitle = heading && heading.level >= 3 && heading.level <= 5 &&
      (!groups.length || heading.line > groups[groups.length - 1].line) &&
      !lines.slice(heading.line + 1, embed.line).some(value => manualMarker.test(value) || /^\s*(?:>\s*)*!{1,2}\[/.test(value));
    const first = belowTitle ? heading.first : anchorBefore(lines, numbered ? preceding : embed.line);
    const intro = belowTitle ? excerpt(lines.slice(heading.line + 1, embed.line)
      .filter(value => value.trim() && !anchor.test(value) && !comment.test(value)).join(' ')) : '';
    breaks.add(first);
    groups.push({...embed, question, first, intro, title:belowTitle ? heading.title : ''});
  }
  for (const group of groups) {
    let last = group.line;
    const notes = [];
    for (let i = group.line + 1; i < lines.length && !breaks.has(i); i++) {
      if (!lines[i].trim()) continue;
      last = i;
      if (!comment.test(lines[i])) notes.push(lines[i].trim());
    }
    group.last = last;
    const callout = notes.findIndex(value => />\s*\[!teacher\]/i.test(value));
    const start = callout >= 0 ? callout : Math.max(0, notes.findIndex(value => /点拨|点评/.test(value)));
    group.notes = excerpt(notes.slice(start, start + 3).join(' '), 160);
  }
  return groups;
}

function movableGroups(lines, groups) {
  const quoted = /^ {0,3}>/;
  const callout = /^ {0,3}>\s*\[![^\]]+\]/;
  const result = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (!quoted.test(lines[group.line])) {result.push(group);continue;}
    // Quoted cards in M02 carry the anchor and title inside the callout.
    let first = group.line, last = group.line;
    while (first > 0 && !callout.test(lines[first]) && quoted.test(lines[first - 1])) first--;
    while (quoted.test(lines[last + 1] || '') && !callout.test(lines[last + 1])) last++;
    if (groups[i - 1]?.line >= first || groups[i + 1]?.line <= last) continue;
    result.push({...group, first:anchorBefore(lines, first), last});
  }
  return result;
}

async function openHandoutEditor(context) {
  const {text, line, selection, core, choose, notice} = context;
  const lines = text.split(/\r\n|\n|\r/);
  const headings = core.listHeadings(text).map(heading => ({...heading, first:anchorBefore(lines, heading.line)}));
  const embeds = context.listEmbeds ? await context.listEmbeds() : core.listEmbeds(text);
  const groups = questionGroups(lines, embeds, headings, context.resolveQuestion);
  const wholeGroups = movableGroups(lines, groups);
  const current = groups.find(group => group.line === line);
  const lineText = i => '第 ' + (i + 1) + ' 行 · ' + (excerpt(lines[i]) || '空行');

  function sourceItem(group) {
    return {group, label:group.question.label,
      detail:[group === current ? '光标所在题' : '', '第 ' + (group.line + 1) + ' 行', group.title, group.question.path,
        group.intro, group.notes].filter(Boolean).join(' · ')};
  }
  async function chooseSource(title) {
    const ordered = current ? [current, ...groups.filter(group => group !== current)] : groups;
    return (await choose(title, ordered.map(sourceItem)))?.group;
  }
  async function chooseQuestion(title, exceptPath) {
    const questions = (await context.listQuestions()).filter(question => question.path !== exceptPath);
    if (!questions.length) {
      notice(exceptPath ? '当前题库没有其他可替换的题卡。' : '当前题库中没有可添加的题卡。');
      return null;
    }
    return choose(title, questions);
  }
  function sides(first, last, beforeLabel, afterLabel) {
    return [
      {label:beforeLabel, detail:lineText(first), line:first, after:false},
      {label:afterLabel, detail:lineText(last), line:last, after:true}
    ];
  }
  const questionSides = group => sides(group.first, group.last, group.title ? '放到「' + group.title + '」及其导语之前' : '放到这道题之前',
    group.last > group.line ? '放到这道题及其后续文字之后' : '放到这道题之后');
  function headingSides(i) {
    const heading = headings[i];
    let next = i + 1;
    while (next < headings.length && headings[next].level > heading.level) next++;
    let last = (headings[next]?.first ?? lines.length) - 1;
    while (last > heading.line && !lines[last].trim()) last--;
    return sides(heading.first, last, '放到标题之前', '放到该标题的小节末尾');
  }
  function cursorSides() {
    if (current) return questionSides(current);
    const i = headings.findIndex(heading => heading.line === line);
    if (i >= 0) return headingSides(i);
    return sides(line, line, '放到光标行之前', '放到光标行之后');
  }

  const actions = [{id:'insert', label:'在光标处加题', detail:lineText(line)}];
  if (groups.length) actions.push({id:'replace', label:'替换讲义中的题卡', detail:current?.question.label || '选取讲义中的一处题卡引用'});
  if (selection || groups.length) actions.push({id:'move', label:selection ? '移动选中的完整行' : '移动一处题卡引用',
    detail:selection ? '第 ' + (selection.startLine + 1) + '–' + (selection.endLine + 1) + ' 行，连同选中的题号和点拨移动' :
      '要连同手写题号、点拨一起移动，可先在编辑器中选中完整题组'});
  if (wholeGroups.length) actions.push({id:'move-group', label:'移动整组题目', detail:'选择首题和末题，连同题号、点拨和变式一起移动'});
  const action = await choose('编辑讲义', actions);
  if (!action) return false;

  if (action.id === 'insert') {
    const question = await chooseQuestion('选择要加入讲义的题卡');
    if (!question) return false;
    let position = {line, after:true};
    if (!/^(?:\s*>)*\s*$/.test(lines[line])) {
      position = await choose('新题放在哪里', cursorSides());
      if (!position) return false;
    }
    await context.apply(core.insertEmbed(text, position.line, context.targetFor(question), position.after, line, context.strictQuestionEmbeds ? 'question' : null));
    return true;
  }

  if (action.id === 'replace') {
    const group = await chooseSource('选择讲义中要替换的一处题卡');
    if (!group) return false;
    const question = await chooseQuestion('将「' + group.question.label + '」替换为', group.question.path);
    if (!question) return false;
    if (group.intro || group.notes) {
      const confirmed = await choose('请核对原题旁的文字是否适合新题', [{
        label:'替换为「' + question.label + '」并保留原有文字',
        detail:[group.intro && '题前导语 · ' + group.intro, group.notes && '题后文字 · ' + group.notes].filter(Boolean).join('　')
      }]);
      if (!confirmed) return false;
    }
    await context.apply(core.replaceEmbed(text, group.line, context.targetFor(question)));
    return true;
  }

  let range = selection, groupSummary = '';
  if (action.id === 'move-group') {
    const atCursor = wholeGroups.find(group => group.first <= line && line <= group.last);
    const ordered = atCursor ? [atCursor,...wholeGroups.filter(group => group !== atCursor)] : wholeGroups;
    const first = (await choose('选择要移动的第一道题',ordered.map(sourceItem)))?.group;
    if (!first) return false;
    const endings = [];
    let previous;
    for (const group of wholeGroups.slice(wholeGroups.indexOf(first))) {
      // A knowledge embed, an unrelated heading or another independent section
      // in the gap stays put. Only adjacent question blocks form one range.
      if (previous && lines.slice(previous.last + 1,group.first).some(value => value.trim())) break;
      const number = endings.length + 1;
      const summary = '第 ' + (first.first + 1) + '–' + (group.last + 1) + ' 行 · '+number+' 道 · '+first.question.label+' → '+group.question.label;
      endings.push({...sourceItem(group),summary,detail:[summary,group.title,'末行：'+excerpt(lines[group.last])].filter(Boolean).join(' · ')});
      previous = group;
    }
    const last = await choose('选择本组最后一道题或变式',endings);
    if (!last) return false;
    range = {startLine:first.first,endLine:last.group.last};
    groupSummary = last.summary;
  } else if (!range) {
    const group = await chooseSource('选择要移动的题卡引用；随题点拨可在编辑器中一并选中');
    if (!group) return false;
    range = {startLine:group.line, endLine:group.line};
  }
  const {startLine, endLine} = range;
  const outside = i => i < startLine || i > endLine;
  const usable = side => outside(side.line) && (side.after ? side.line !== startLine - 1 : side.line !== endLine + 1);
  const targets = [];
  function addTarget(item, positions) {
    const available = positions.filter(usable);
    if (available.length) targets.push({...item, positions:available});
  }
  if (outside(line)) addTarget({label:'光标所在位置', detail:lineText(line)}, cursorSides());
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i];
    if (!outside(heading.line)) continue;
    addTarget({label:heading.title, detail:'标题 · ' + lineText(heading.line)}, headingSides(i));
  }
  for (const group of action.id === 'move-group' ? wholeGroups : groups) {
    if (outside(group.line)) addTarget(sourceItem(group), questionSides(group));
  }
  const count = lines.length - (text.endsWith('\n') ? 1 : 0);
  const byLine = {label:'按正文行选择位置', detail:'搜索行号或正文片段，选择该行前后'};
  const otherLines = startLine > 0 || endLine < count - 1;
  let target = null;
  if (targets.length) {
    if (otherLines) targets.push(byLine);
    target = await choose('选择目标题位、标题或光标位置', targets);
    if (!target) return false;
  } else if (otherLines) {
    target = byLine;
  }
  if (target === byLine) {
    const rows = [];
    for (let i = 0; i < count; i++) {
      if (!outside(i)) continue;
      const positions = sides(i, i, '放到该行之前', '放到该行之后').filter(usable);
      if (positions.length) rows.push({label:lineText(i), positions});
    }
    target = await choose('搜索要移动到的正文行', rows);
    if (!target) return false;
  }
  if (!target) {
    notice('所选内容已包含全部正文。请缩小选区后再移动。');
    return false;
  }
  const prompt = groupSummary ? '将题组移动到「'+target.label+'」' :
    '移动第 ' + (startLine + 1) + '–' + (endLine + 1) + ' 行；请核对手写题号和点拨';
  const positions = groupSummary ? target.positions.map(side => ({...side,detail:groupSummary+' · 落点：'+side.detail})) : target.positions;
  const side = await choose(prompt, positions);
  if (!side) return false;
  await context.apply(core.moveLines(text, startLine, endLine, side.line, side.after));
  return true;
}

module.exports = {openHandoutEditor};
