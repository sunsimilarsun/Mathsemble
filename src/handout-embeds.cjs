'use strict';

const {stripFrontmatter, makeProtector, protectLiterals, rewriteLinks, escapedAt, markdownLinkBounds,
  cardDisplayParts, numberedQuestionHeading, embeddedCardTitle} =
  typeof mwbAssemblyMarkdown !== 'undefined' ? mwbAssemblyMarkdown : require('./assembly-markdown.cjs');

function destination(text) {
  const match = /^(?:<([^>\n]*)>|((?:\\.|[^\s])+))/.exec(text.trim());
  return match && (match[1] ?? match[2]).replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~ ])/g, '$1');
}

function decoded(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function questionParts(markdown) {
  const body = stripFrontmatter(markdown);
  const literal = makeProtector(body);
  const protectedBody = protectLiterals(body,literal).replace(/%%[\s\S]*?(?:%%|$)/g, value=>literal.save(value));
  const {heading,body:prompt} = cardDisplayParts(protectedBody,literal.restore);
  return {heading:literal.restore(heading),body:literal.restore(prompt)};
}
function questionOutputSource(markdown) {
  return questionParts(markdown).body;
}

const handoutFragments = typeof MWB_ASSEMBLY_FRAGMENTS !== 'undefined'
  ? MWB_ASSEMBLY_FRAGMENTS : require('./assembly-fragments.cjs');
// Names can warn of a misplaced key even when its body is just a value
// or a picture. This is a refusal signal only, never a grant of visibility.
function maybeAnswerFile(path) {
  const normalized = path.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu,'');
  return /(?:^|[/ ._【（(-])(?:参考答案|答案|解答|解析|教师(?:版|专用)?|answers?|solutions?|teacher)(?:[. _】）)/-]|$)/i.test(normalized) ||
    /(?:参考答案|答案|解答|解析|教师(?:版|专用)|解题步骤|解题过程|(?:^|[^a-z])(?:answer(?:key)?s?|solutions?|teacher))(?:详?图|示意图|专用图|版)?[ _-]*\d*(?:\.[a-z]+)?(?:\/|$)/i.test(normalized.replace(/\s/gu,''));
}
const ONLY_COMMENTS = /^[ \t]*(?:<!--[^\n]*?-->[ \t]*)*$/;
const MANUAL_QUESTION = /^ {0,3}!!\[\](?:[ \t]+(.*?))?[ \t]*$/;
const LEGACY_MANUAL_QUESTION = /^ {0,3}<!-- 题目 -->[ \t]*$/;
const GROUP_TYPES = /^(?:试卷|过关练|练习|检测|exam|practice|question-set)$/i;
const QUOTE_PREFIX = /^(?: {0,3}>[ \t]?)* {0,3}$/;
const PRIVATE_CALLOUT = /^(?:teacher|answer|solution|scaffold|question)$/i;
const STABLE_PART = /^#\^([A-Za-z][A-Za-z0-9_-]{0,63})$/;
const COURSE_VIEW = /^#课程视图[ \t]+(\d+)$/;
const isMarkdownFile = file => !!file?.path && /\.(?:md|markdown)$/i.test(file.path);
function isManualQuestionMarker(line) {
  return MANUAL_QUESTION.test(line) || LEGACY_MANUAL_QUESTION.test(line);
}
function isQuestionSetNote(markdown) {
  const source = markdown.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const frontmatter = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(source)?.[1] || '';
  for (const line of frontmatter.split('\n')) {
    const entry = /^(?:type|note_type|object_type):[ \t]*["']?([^"'#\n]+?)["']?(?:[ \t]+#.*)?[ \t]*$/.exec(line);
    if (entry && GROUP_TYPES.test(entry[1].trim())) return true;
  }
  return false;
}
function localQuestionHeading(ordinal) {
  // This is intentionally not the root H5 numbering marker. Root A4
  // grouping, existing question order and points must not be changed.
  return '###### <span class="mwb-question-set-number">' + ordinal + '.</span>';
}

function* lineEmbeds(line, protect) {
  for (const opening of line.matchAll(/!+\[/g)) {
    const index = opening.index;
    if (escapedAt(line,index)) continue;
    const bangs = opening[0].length - 1, left = index + bangs;
    if (line[left+1] === '[') {
      const close = line.indexOf(']]',left+2);
      if (close < 0) continue;
      const target = protect.restore(line.slice(left+2,close)).split('|')[0].trim();
      yield {index,end:close+2,target,syntax:'wiki-embed',bangs};
    } else {
      const bounds = markdownLinkBounds(line,left);
      if (!bounds) continue;
      const target = destination(protect.restore(line.slice(bounds.start,bounds.close)));
      if (target) yield {index,end:bounds.close+1,target,syntax:'markdown-image',bangs};
    }
  }
}

// Use the same protected tokens and physical source lines for the editor and
// for the immutable render snapshot. Only the host's card lookup differs.
function scanSource(raw, excerpt = false, joint = false) {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const body = excerpt ? normalized : stripFrontmatter(normalized);
  const frontmatter = normalized.slice(0, normalized.length - body.length);
  const protect = makeProtector(body);
  const scanned = protectLiterals(body, protect, {protectLinkDestinations:true, protectHtmlTags:true})
    .replace(/%%[\s\S]*?(?:%%|$)/g, match => protect.save(match));
  const lines = scanned.split('\n');
  let next = frontmatter.split('\n').length - 1, listIndent = 0, container;
  let answer = false;
  const callouts = [];
  const rows = lines.map((line,index) => {
    const raw = protect.restore(line), start = next;
    next += raw.split('\n').length;
    if (line.trim()) {
      const list = /^( {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+)/.exec(line);
      if (list) listIndent = list[1].length;
      else if (line.length - line.trimStart().length < listIndent) listIndent = 0;
    }
    const block = /^ {0,3}<(div|section|details|table|figure|aside|article|blockquote|ul|ol|template)(?:\s|>)/i.exec(raw);
    if (block && !container) container = new RegExp('</'+block[1]+'\\s*>','i');
    const root = !container && !listIndent && !/^(?: {4}|\t| {0,3}>)/.test(raw);
    const quote = /^((?: {0,3}>[ \t]?)+)/.exec(raw);
    const depth = (quote?.[1].match(/>/g) || []).length;
    if (line.trim()) {
      callouts.length = Math.min(depth,callouts.length);
      const start = quote && /^\[!([^\]]+)\]/.exec(raw.slice(quote[1].length));
      if (start && line.startsWith(quote[1])) callouts[depth-1] = {kind:start[1],raw,negative:raw[quote[1].length+start[0].length]==='-'};
    }
    const privateQuote = depth > 0 && callouts.some(parent => joint
      ? parent?.negative && parent.kind !== 'note'
      : PRIVATE_CALLOUT.test(parent?.kind || ''));
    const inContainer = !!container;
    if (container?.test(raw)) container = null;
    const heading = root && /^ {0,3}#{1,5}(?:[ \t]|$)/.test(line);
    const legacy = heading && /^##### <span class="mwb-auto-question-number">\d+\.<\/span>(?:（\d+(?:\.\d+)? 分）)?[ \t]*$/.test(raw);
    const handmade = root && MANUAL_QUESTION.exec(raw);
    const manual = !!handmade || (root && LEGACY_MANUAL_QUESTION.test(raw));
    const inlinePrompt = handmade?.[1]?.trim() || '';
    // A detached answer is not a question, even when it spans several lines.
    if (!/^ {0,3}>/.test(line)) answer = false;
    else if (/^ {0,3}(?:>[ \t]*)+\[![^\]]+\]/.test(line))
      answer = /^ {0,3}(?:>[ \t]*)+\[!(?:answer|solution)\]/i.test(line);
    const prompt = !answer && raw.trim() && !/^(?:<!--[\s\S]*-->|%%[\s\S]*%%|-{3,}|>+)$/.test(raw.trim());
    return {index,start,root,heading,manual,inlinePrompt,legacy,prompt,privateQuote,quoteDepth:depth,calloutHeaders:callouts.filter(Boolean).map(parent=>parent.raw),container:inContainer,list:!!listIndent,cardPath:null};
  });
  return {protect,lines,rows,frontmatter,body,end:next};
}

function finishPlan({rows,end}) {
  const questions = [], warnings = [];
  let pending;
  function finish(stop) {
    if (!pending) return;
    if (pending.promptStart != null) {
      questions.push({kind:'manual',start:pending.start,promptStart:pending.promptStart,end:stop,ordinal:questions.length+1});
    } else if (!pending.legacy) {
      warnings.push('第 ' + (pending.start+1) + ' 行的手写题目标记后没有题干，已跳过编号。');
    }
    pending = null;
  }
  for (const row of rows) {
    if (row.heading || row.manual || row.cardPath || row.passive) finish(row.start);
    if (row.cardPath) {
      questions.push({kind:'embedded',start:row.start,promptStart:row.start,end:row.start+1,
        ordinal:questions.length+1,path:row.cardPath});
    } else if (row.manual || row.legacy) { pending = row; if (row.inlinePrompt) pending.promptStart = row.start; }
    else if (pending && row.prompt && pending.promptStart == null) pending.promptStart = row.start;
  }
  finish(end);
  return {questions,warnings};
}

function planQuestionNumbers(markdown,sourcePath,{resolveLink,isQuestionFile}) {
  if (!markdown.includes('![') && !markdown.includes('<!-- 题目 -->') && !markdown.includes('mwb-auto-question-number'))
    return {questions:[],warnings:[]};
  let source;
  try { source = scanSource(markdown); }
  catch (error) {
    // A partly typed code fence or comment must not leave stale decorations.
    return {questions:[],warnings:[error.message]};
  }
  for (const row of source.rows) {
    const line = source.lines[row.index];
    if (!row.root || !/^ {0,3}!+\[/.test(line) || row.manual) continue;
    const [match] = lineEmbeds(line,source.protect);
    if (!match || !ONLY_COMMENTS.test(source.protect.restore(line.slice(match.end)))) continue;
    if (match.bangs === 1) row.prompt = false;
    if (match.bangs !== 2) continue;
    const [base,fragment] = match.target.split(/#(.*)/s,2);
    // Fragment validation needs the frozen Markdown, not an editor guess.
    if (fragment !== undefined) continue;
    const link = match.syntax === 'wiki-embed' ? base : decoded(base);
    if (!link || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(link)) continue;
    const file = resolveLink(link,sourcePath);
    if (isMarkdownFile(file) && isQuestionFile(file)) row.cardPath = file.path;
  }
  return finishPlan(source);
}

// Collect a second projection from the original source lines, *before* link
// rewriting, numbering or title insertion. It contains one copy per occurrence,
// including repeated descendants. The joint command compares this ordered
// witness with the expanded Markdown and with the host's rendered tree.
async function expandHandoutEmbeds(markdown, sourcePath, {resolveLink, readFile, selectSubpath, isQuestionNote, joint = false, markedDisplay}) {
  const witness = {}, ancestry = new Set([sourcePath]);
  let deepest = 0, repeats = 0, work = 0, retained = markdown.length, repeatedLinks = 0;
  const seen = new Set();
  const limit = (n,kind = '展开后正文') => {
    if (n > 1000000) throw new Error('同版讲义' + kind + '超过 100 万字符，请分册导出');
  };
  const snapshots = new Map(), embeddedLinks = [], embeddedCards = [], quotedCardTitles = [];
  const cardAtLine = new Map(), questionSets = [];
  let occurrence = 0, rootLines, warnings = [];

  async function visit(raw, path, file, isRoot, excerpt = false, group = null, proof = null, inPrivate = false) {
    if (!joint && isRoot && !raw.includes('![') && !raw.includes('<!-- 题目 -->') && !raw.includes('mwb-auto-question-number')) return raw;
    if (joint) {
      // Bound amplification as it happens, including many references to the
      // same stored file. Depth and the number of distinct notes are not caps.
      work += raw.length;
      limit(work,'按引用次数累计的源文');
      deepest = Math.max(deepest, ancestry.size - 1);
    }
    const source = scanSource(raw,excerpt,joint);
    const {protect,body,rows,lines} = source;
    const frontmatter = isRoot ? source.frontmatter : '';
    const plain = joint ? lines.map(line => protect.restore(line)) : null;
    let hasNestedSet = false;
    let marker = 'MWBHANDOUTEMBED';
    while (body.includes(marker)) marker += 'X';
    const children = [];
    const namespace = 'mwb-embed-' + ++occurrence;
    let previousContent = -1;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const previous = previousContent;
      if (line.trim()) previousContent = index;
      if ((isRoot && rows[index].heading) || rows[index].manual) continue;
      for (const match of lineEmbeds(line, protect)) {
        const explicitQuestion = match.bangs === 2;
        const row = rows[index];
        const privateContext = joint && (inPrivate || row.privateQuote);
        if (!explicitQuestion && QUOTE_PREFIX.test(line.slice(0,match.index))) row.prompt = false;
        const rawTarget = match.target;
        const hash = rawTarget.indexOf('#');
        const rawLink = hash < 0 ? rawTarget : rawTarget.slice(0, hash);
        const wiki = match.syntax === 'wiki-embed';
        const link = wiki ? rawLink : decoded(rawLink);
        const rawSubpath = hash < 0 ? '' : rawTarget.slice(hash);
        const subpath = wiki ? rawSubpath : decoded(rawSubpath);
        const invalid = message => {
          const chain = [...ancestry];
          const where = protect.restore(line.slice(match.index,match.end)) + '（来源：' +
            chain.slice(0,-1).concat(chain.at(-1) + ':' + (row.start+1)).join(' → ') + '）';
          throw new Error(message + '：' + where);
        };
        if (match.bangs > 2) invalid('嵌入只能使用一个 ! 或两个 !!');
        if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(rawLink)) {
          if (explicitQuestion) invalid('题目嵌入须是库内 Markdown 笔记');
          continue;
        }
        const target = link ? await resolveLink(link, path) : file || await resolveLink(path, path);
        const extension = (target?.extension || (target?.path || link).match(/\.([^.\/]+)$/)?.[1] || '').toLowerCase();
        if (extension && extension !== 'md' && extension !== 'markdown') {
          if (explicitQuestion) invalid('题目嵌入须是库内 Markdown 笔记');
          if (joint && !privateContext && maybeAnswerFile(target?.path || link))
            invalid('疑似答案图，请在教师专用框内引用');
          if (joint && row.root && !privateContext && /^(?:png|jpe?g|webp)$/.test(extension) &&
              !line.slice(0,match.index).trim() && !line.slice(match.end).trim()) row.prompt = true;
          continue;
        }
        if (!target?.path) invalid('找不到嵌入的 Markdown 笔记');
        const prefix = line.slice(0, match.index), after = line.slice(match.end);
        if (!QUOTE_PREFIX.test(prefix) || !ONLY_COMMENTS.test(protect.restore(after)))
          invalid('请将 Markdown 笔记嵌入单独放在正文或引用的一行');
        if (explicitQuestion && (row.list || row.container)) invalid('题目嵌入不能放在列表或 HTML 容器内');

        const key = target.path + subpath;
        if (joint) {
          if (seen.has(key)) repeatedLinks++;
          seen.add(key);
        }
        if (ancestry.has(key)) invalid('Markdown 笔记循环嵌入 ' + [...ancestry,key].join(' → '));

        let contents = markdown;
        if (target.path !== sourcePath) {
          if (!snapshots.has(target.path)) {
            const stored = await readFile(target);
            if (typeof stored !== 'string') invalid('无法读取嵌入的 Markdown 笔记');
            if (joint) limit(retained += stored.length,'不同文件的源文合计');
            snapshots.set(target.path, {path:target.path, file:target, markdown:stored});
          }
          contents = snapshots.get(target.path).markdown;
        }
        const questionNote = !!isQuestionNote?.(contents);
        const examNote = !explicitQuestion && !questionNote && isQuestionSetNote(contents);
        if (!joint && examNote && group) invalid('题组嵌入超出两层，不允许再嵌题组');
        // Standalone export retains its original two-level contract. In the
        // shared plan an explicitly typed nested set owns a new local sequence.
        // Ordinary references and private quotes never promote descendants.
        const questionSet = examNote && (isRoot || (joint && !!group?.visible && row.root)) && !row.list && !row.container;
        if (joint && questionSet && group) hasNestedSet = true;
        const standalone = (isRoot || !!group?.visible) && row.root && !prefix.trim();
        const view = COURSE_VIEW.exec(subpath);
        const requestedView = view && (explicitQuestion ||
          (previous >= 0 && /^#####(?:[ \t]|$)/.test(lines[previous])));
        const stablePart = explicitQuestion && STABLE_PART.exec(subpath);
        if (explicitQuestion && (!questionNote || (subpath && !requestedView && !stablePart)))
          invalid('题目嵌入仅接受题卡整题、已验证的小问 ID 或课程视图');
        if (questionSet && subpath && (/^#\^/.test(subpath) ||
          /^#\s*【?(?:answer|solution|teacher|答案|解答|解析|教师)/i.test(subpath)))
          invalid('题组仅接受独立的练习章节，不接受答案或教师小节');
        const activeQuestion = explicitQuestion && standalone;
        if (joint) {
          if (protect.restore(after).trim() || row.container || row.list)
            invalid('同版嵌入须单独成行，不能与标记、列表或 HTML 混排');
          if (subpath && !(questionSet || (activeQuestion && (stablePart || requestedView))))
            invalid('同版只能嵌入已验证的题组章节、课程视图或小问，不能直接引用答案片段');
          if (privateContext && (examNote || explicitQuestion || subpath))
            invalid('教师专用框内请使用完整参考笔记，不在框内编号');
          if (!privateContext && maybeAnswerFile(target.path))
            invalid('疑似答案笔记，请在教师专用框内引用');
          if (!privateContext && /^(?:type|note_type|object_type):\s*['"]?(?:答案|解答|解析|教师专用|教师版|answers?|solutions?|teacher)['"]?\s*$/im.test(scanSource(contents).frontmatter))
            invalid('答案类笔记须在教师专用框内引用');
        }
        let useView = false;
        if (stablePart) {
          try {
            contents = handoutFragments.resolveFragment({kind:'question',markdown:contents},
              {kind:'question-part',ids:[stablePart[1]]}).markdown;
          } catch (error) { invalid(error.message); }
        } else if (subpath) {
          try { contents = await selectSubpath?.(target, contents, subpath); }
          catch (error) { invalid(error.message); }
          if (typeof contents !== 'string' || !contents.trim()) invalid('无法定位嵌入的标题或块');
          if (questionSet && !/^ {0,3}#{1,6}[ \t]+\S/.test(contents.trimStart()))
            invalid('题组片段不是独立的练习章节');
          if (questionNote && requestedView && (standalone || explicitQuestion)) {
            const firstLine = /^#{1,6}[ \t]+课程视图[ \t]+(\d+)[ \t]*\r?(?:\n|$)/.exec(contents);
            if (firstLine && firstLine[1] === view[1]) {
              contents = contents.slice(firstLine[0].length);
              useView = true;
            } else if (explicitQuestion) invalid('无法验证题卡课程视图');
          }
        }
        embeddedLinks.push({sourcePath:path,target:link+rawSubpath,...(wiki ? {} : {syntax:match.syntax}),
          ...(questionSet ? {mode:'question-set'} : explicitQuestion ? {mode:'question'} : {})});
        const wholeQuestion = activeQuestion && !subpath;
        // Display-only whole cards preserve original prompt, title and
        // answer boundaries but consume neither a local nor a root ordinal.
        const quotedCard = isRoot && !!prefix.trim() && !subpath && questionNote;
        const displayCard = questionNote && !subpath && !activeQuestion && !quotedCard;
        const parts = activeQuestion || useView || stablePart || quotedCard || displayCard ? questionParts(contents) : null;
        if (explicitQuestion && parts &&
          !scanSource(parts.body,true).rows.some(row=>row.prompt && !row.privateQuote))
          invalid('题卡片段没有可作答的公开题干');
        const visibleSource = parts ? parts.body : contents;
        // A display-only card has no heading token of its own. Require a
        // local answer declaration, never borrow its surrounding question's.
        if (joint && displayCard && !privateContext && !markedDisplay?.(visibleSource))
          invalid('作为参考的题卡没有专用框或答案槽，无法核实作答范围');
        if (joint && parts?.heading && /(?:参考答案|【?答案|解答|解析|教师专用|教师版|[?!]\{)/.test(parts.heading) && !privateContext)
          invalid('题名含专用标记或答案槽，不能安全省略');
        const linkCount = embeddedLinks.length;
        const childNamespace = 'mwb-embed-' + (occurrence + 1);
        let childGroup = null;
        if (questionSet) {
          childGroup = {id:'question-set-' + (questionSets.length + 1),sourcePath:path,line:row.start+1,
            path:target.path,fragment:subpath,visible:!row.privateQuote,questions:[]};
          questionSets.push(childGroup);
        }
        const childProof = joint ? {} : null;
        ancestry.add(key);
        let expanded;
        try {
          expanded = await visit(visibleSource,target.path,target,false,!!subpath || !!wholeQuestion,childGroup,childProof,privateContext);
        } finally { ancestry.delete(key); }
        if (parts && linkCount !== embeddedLinks.length) expanded=questionOutputSource(expanded);
        // Fold state in the saved Markdown is a reading affordance, not
        // assessment visibility. A public explicitly declared group must
        // appear in the projected student edition even if its outer note
        // Callout is folded. Lift only the expanded group, never siblings
        // from that Callout and never an explicitly private group. Its own
        // answer/teacher Callouts retain their original quote depths.
        const lift = childGroup?.visible && !!prefix.trim();
        if (joint && lift) {
          // Lift only a public declared test in an otherwise empty note shell.
          // Other siblings could change ownership under Markdown lazy quoting.
          if (row.quoteDepth !== 1 || !/^> \[!note\][-+]?([ \t]+[^<>\[\]$`]*)?$/i.test(plain[index-1] || '') ||
              /^ *>/.test(plain[index+1] || '') || /^ *>/.test(plain[index-2] || ''))
            invalid('折叠题组外层有其他内容，无法核实可见范围');
          plain[index-1] = lines[index-1] = '';
        }
        const renderPrefix = lift ? '' : prefix;
        const quote = renderPrefix.trimEnd();
        if (joint) {
          if (renderPrefix.trim() && (!row.privateQuote || row.quoteDepth !== 1 || renderPrefix !== '> '))
            invalid('只支持单层教师专用框内的整篇参考');
          // Each original row has its actual quote prefix. Establish role
          // boundaries here, independently of automatic heading replacement.
          const body = childProof.plain.trimEnd();
          plain[index] = !renderPrefix ? '\n' + body + '\n' : quote + '\n' +
            body.split('\n').map(text=>text ? renderPrefix + text : quote).join('\n') + '\n' + quote;
        }
        // Deep unquoted chains need only a delimiter. Splitting every
        // descendant back into lines at each ancestor made those quadratic.
        const quoted = joint && !renderPrefix ? [expanded.trimEnd()] :
          expanded.trimEnd().split('\n').map(row => row ? renderPrefix + row : quote);
        // Delimit a transclusion on both sides. Adjacent standalone embeds,
        // including ones inside a quote, stay independent Markdown blocks.
        const block = [quote];
        const sourceTitle = parts?.heading && (activeQuestion || quotedCard || displayCard)
          ? await embeddedCardTitle(parts.heading,contents,target.path,childNamespace,{outputPath:sourcePath,resolveLink})
          : {title:''};
        if (activeQuestion) {
          row.cardPath = target.path;
          row.fragment = subpath;
          if (isRoot) block.push('', '');
          else block.push('');
        } else if ((quotedCard || (isRoot && displayCard)) && parts.heading) block.push(quote,quote);
        else if (!joint && displayCard && sourceTitle.title) block.push(prefix + '###### ' + sourceTitle.title,quote);
        if (questionSet) row.passive = true;
        if (isRoot && !(joint && row.privateQuote) && (activeQuestion || ((quotedCard || displayCard) && parts.heading))) {
          const placement = activeQuestion ? {} :
            {quoted:true,...(!explicitQuestion ? {reference:true} : {}),...(displayCard ? {standaloneReference:true} : {})};
          cardAtLine.set(index,{offset:1,card:{path:target.path,...sourceTitle,...placement}});
        }
        for (const text of quoted) block.push(text);
        block.push(quote);
        if (lift && row.calloutHeaders.length) {
          // If remaining quoted content still belongs to the source
          // Callout, reopen its exact headers in the generated copy so
          // lifting the group does not change their visibility either.
          const next = lines.slice(index+1).findIndex(line=>line.trim());
          const following = next < 0 ? null : rows[index+1+next];
          const followingRaw = next < 0 ? '' : protect.restore(lines[index+1+next]);
          if (following?.quoteDepth >= row.quoteDepth &&
              !/^((?: {0,3}>[ \t]?)+)\[![^\]]+\]/.test(followingRaw))
            block.push(...row.calloutHeaders);
        }
        if (isRoot && activeQuestion) block.push('<span data-mwb-embed-end=""></span>', '');
        lines[index] = marker + children.length + 'END';
        children.push(block);
        break;
      }
    }
    if (joint) {
      proof.plain = plain.join('\n');
      limit(proof.plain.length,'核对稿');
    }
    if (isRoot || group?.visible) {
      const plan = finishPlan(source);
      const ordinals = new Map(plan.questions.map(q=>[q.start,q.ordinal]));
      const replaceToken = new RegExp('^' + marker + '(\\d+)END$');
      if (group) {
        const rowsByStart = new Map(rows.map(row=>[row.start,row]));
        const previous = new Map();
        let selectedLineZero = 0;
        if (group.fragment && snapshots.has(group.path)) {
          // In this frame the line numbers are relative to the selected
          // excerpt; locate the excerpt as captured so diagnostics can map
          // back to the original note without guessing by title.
          const whole = snapshots.get(group.path).markdown.replace(/\r\n?/g,'\n');
          const start = whole.indexOf(raw.replace(/\r\n?/g,'\n'));
          if (start >= 0) selectedLineZero = whole.slice(0,start).split('\n').length-1;
        }
        for (const q of plan.questions) {
          const row = rowsByStart.get(q.start);
          const details = {kind:q.kind,ordinal:q.ordinal,sourcePath:path,sourceLine:q.start+selectedLineZero+1,
            ...(q.path ? {path:q.path,fragment:row.fragment || ''} : {})};
          group.questions.push(details);
          if (!q.path) continue;
          const earlier = previous.get(q.path) || [];
          const repeat = earlier.find(other=>!other.fragment || !details.fragment || other.fragment===details.fragment);
          if (repeat && joint) repeats++;
          if (repeat && !joint) warnings.push('题组存在同题重复：' + q.path + '（' + path + ':' +
            repeat.sourceLine + '、' + details.sourceLine + '）；保留原安排。');
          earlier.push(details); previous.set(q.path,earlier);
        }
        if (!plan.questions.length && !hasNestedSet) warnings.push('题组中没有可编号的独立题目：' + path + group.fragment);
        warnings.push(...plan.warnings.map(value=>path + '：' + value));
        for (const row of rows) {
          const n = ordinals.get(row.start);
          if (row.legacy || row.manual) lines[row.index] = n ? localQuestionHeading(n) + (row.inlinePrompt ? '\n\n' + row.inlinePrompt : '') : '';
          else if (row.cardPath) {
            const i = Number(replaceToken.exec(lines[row.index])?.[1]);
            children[i][1] = localQuestionHeading(n);
          }
        }
      }
      if (isRoot) {
        warnings.unshift(...plan.warnings);
        for (const row of rows) {
          if (row.legacy || row.manual) {
            const n = ordinals.get(row.start);
            lines[row.index] = n ? numberedQuestionHeading(n) + (row.inlinePrompt ? '\n\n' + row.inlinePrompt : '') : '';
          }
        }
        if (!children.length && !rows.some(row=>row.manual || row.legacy)) return raw;
        let original = frontmatter.split('\n').length;
        rootLines = Array.from({length:original - 1}, (_, i) => i + 1);
        const replaced = new RegExp('^' + marker + '(\\d+)END$');
        const restored = lines.map((line, i) => {
          const index = replaced.exec(line);
          const block = index && children[Number(index[1])];
          const occurrence = cardAtLine.get(i);
          if (occurrence) {
            occurrence.card.line = rootLines.length+1+occurrence.offset;
            if (occurrence.card.quoted) quotedCardTitles.push(occurrence.card);
            else {
              block[1] = numberedQuestionHeading(ordinals.get(rows[i].start));
              embeddedCards.push(occurrence.card);
            }
          }
          const value = block ? block.join('\n') : protect.restore(line);
          const generated = !!index || !!rows[i].inlinePrompt;
          for (const _ of value.split('\n')) {
            rootLines.push(original);
            if (!generated) original++;
          }
          if (generated) original++;
          return value;
        });
        return frontmatter + restored.join('\n');
      }
    }
    let text = protect.restore(lines.join('\n'));
    const literals = makeProtector(text);
    let protectedText = protectLiterals(text, literals);
    protectedText = protectedText.replace(/%%[\s\S]*?(?:%%|$)/g, match => literals.save(match));
    text = literals.restore(await rewriteLinks(protectedText, path, namespace, {outputPath:sourcePath, resolveLink}, literals));
    // Restore only markers emitted in this frame. Child Markdown already
    // uses the handout's path and its own reference/footnote namespace.
    return frontmatter + text.replace(new RegExp(marker + '(\\d+)END','g'), (_, i) => children[Number(i)].join('\n'));
  }

  const expanded = await visit(markdown, sourcePath, null, true, false, null, joint ? witness : null);
  if (joint) limit(expanded.length);
  return {markdown:expanded, ...(joint ? {jointOrigin:{plain:witness.plain,depth:deepest,occurrences:occurrence-1,repeats,repeatedLinks,work,retained}} : {}), dependencies:[...snapshots.values()], warnings, embeddedLinks, embeddedCards, quotedCardTitles, questionSets, ...(rootLines ? {rootLines} : {})};
}

module.exports = {planQuestionNumbers,expandHandoutEmbeds,questionOutputSource,isManualQuestionMarker};
