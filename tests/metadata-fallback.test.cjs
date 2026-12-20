'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../src/plugin.js'), 'utf8');
const obsidian = {
  Plugin: class {}, Modal: class {}, Notice: class {},
  MarkdownRenderer: {}, MarkdownView: class {},
  finishRenderMath: () => Promise.resolve(),
};
const context = {
  module: { exports: {} },
  require: name => name === 'obsidian' ? obsidian : require(name),
  console, Buffer,
};
vm.runInNewContext(source + '\n;globalThis.metadataReview = { metadataOf, metadataAudit, teachingRoleMetadata, MODE_DEFAULTS, formatMeta };', context);
const { metadataOf, metadataAudit, teachingRoleMetadata, MODE_DEFAULTS, formatMeta } = context.metadataReview;
const fromFields = fields => metadataOf({ markdown: `---\n${fields}\n---\nQuestion text` });

test('both paper editions start with no optional card metadata selected', () => {
  assert.deepEqual(Array.from(MODE_DEFAULTS.student), []);
  assert.deepEqual(Array.from(MODE_DEFAULTS.teacher), []);
});

test('structured exam citations respect field selection, path privacy and the original score boundary', () => {
  const entry={exam_type:'高考真题',year:2025,title:'新课标I卷',paper_id:'INTERNAL',question_number:8,original_score:5};
  const display=(value,fields=['source'])=>Array.from(formatMeta({
    source:'历史记录',source_short:'旧名',exam_sources:[value]
  },fields),row=>row.value);
  assert.deepEqual(display(entry,[]),[]);
  assert.deepEqual(display(entry),['2025年新课标I卷 第8题']);
  assert.deepEqual(display({...entry,title:'private/note.md'}),[]);
  assert.deepEqual(display({...entry,relation:'改编'}),['旧名']);
});

test('printed question type accepts genuine legacy aliases and omits document kinds', () => {
  const printed = meta => Array.from(formatMeta(meta,['question_type']),row=>row.value);
  for (const type of ['题卡','question','知识页','']) assert.deepEqual(printed({type}),[]);
  assert.deepEqual(printed({type:'choice'}),['单选']);
  assert.deepEqual(printed({type:'多选题'}),['多选题']);
  assert.deepEqual(printed({type:'choice',question_type:'proof'}),['证明']);
});

test('public authorship note keeps its slash while private source paths remain hidden', () => {
  const display = source => Array.from(formatMeta({source},['source']),row=>row.value);
  const label = '例题同类变式（自编/改编）';
  for (const value of [label,'自编/改编','题库变式 (自编/改编)']) {
    assert.deepEqual(display(value),[value]);
    assert.deepEqual(display({title:value}),[value]);
  }
  for (const value of [
    '自编/改编原稿','教师自编/改编','(自编/改编稿)','选编/改编',
    '自编/改编/原稿','../题库/素材','/Users/sun/题库','C:\\材料\\来源',
    '正文（自编/改编）取自 题库/内部资料 修订','见 ../卷/试题（自编/改编）',
    '（自编/改编）来自 https://example.org/a','参考 file:///private/卷（自编/改编）',
    '来源试卷.pdf（自编/改编）','（自编/改编）详见原稿.md 第三题','题单.tex',
  ]) {
    assert.deepEqual(display(value),[],value);
    assert.deepEqual(display({title:value}),[],value);
  }
});

test('difficulty prints one star per difficulty level without inferring a missing rating', () => {
  const stars = difficulty => Array.from(formatMeta({difficulty},['difficulty']),row=>row.value);
  for (let level = 1; level <= 5; level++) {
    for (const value of [level, ' '+level+' ']) assert.deepEqual(stars(value), ['★'.repeat(level)]);
  }
  for (const value of [null, undefined, '', '?', '基础', 0, 6, 2.5, true, [3], {level:3}])
    assert.deepEqual(stars(value), []);
});

test('a source alias is used only for a selected, public source', () => {
  const display = (meta, fields = ['source']) => Array.from(formatMeta(meta, fields), row => row.value);
  const source = '2022年普通高等学校招生全国统一考试数学（新高考Ⅰ卷） 第2题';
  const alias = '课堂卷·第2题';
  const card = fromFields('source: "' + source + '"\nsource_short: "' + alias + '"');
  assert.deepEqual(display(card), [alias]);
  assert.deepEqual(display(card, []), []);
  assert.deepEqual(display(card, ['source_short']), []);
  assert.equal(card.source, source);
  for (const short of [null, '', 18, ['简称'], {title:'简称'}, '../内部/别名', 'file:///private/卷', '材料.pdf',
    '公开'.repeat(100) + ' file:///private/原卷.pdf']) {
    assert.deepEqual(display({source, source_short:short}), ['2022 新高考Ⅰ卷 第2题']);
  }
  const privateSource = '上'.repeat(185) + ' file:///private/原卷.pdf';
  for (const origin of [null, '', '../教案/原卷', privateSource, {title:privateSource}]) {
    assert.deepEqual(display({source:origin, source_short:alias}), []);
  }
});

test('compact exam names retain volume, question number and source qualifications', () => {
  const display = source => Array.from(formatMeta({source}, ['source']), row => row.value);
  const base = '2022年普通高等学校招生全国统一考试数学（新高考Ⅰ卷）';
  assert.deepEqual(display(base + ' 第2题'), ['2022 新高考Ⅰ卷 第2题']);
  assert.deepEqual(display({title:base + ' 第12题'}), ['2022 新高考Ⅰ卷 第12题']);
  for (const qualifier of ['（节选）','（改编）']) {
    assert.deepEqual(display(base + ' 第12题' + qualifier), ['2022 新高考Ⅰ卷 第12题' + qualifier]);
  }
  assert.deepEqual(display('新高考适应性训练 第2题'), ['新高考适应性训练 第2题']);
  for (const [detail, qualifier] of [
    ['（选录时只更换字号和公式字体，题干和选项没有改编）', /没有改编|未(?:经)?改编/],
    ['（为方便学生阅读而重新排版，修订稿尚待核定是否改编）', /是否改编|改编待核/],
  ]) {
    const [value] = display(base + ' 第12题' + detail);
    assert.ok(value.includes('第12题'), value);
    assert.match(value, qualifier);
    assert.doesNotMatch(value, /·改编(?:·|$)|（改编）/);
  }
});

test('long textbook, handout and exercise sources retain their locator and revision', () => {
  const compact = source => formatMeta({source}, ['source'])[0]?.value;
  const cases = [
    [
      '人教A版 必修第一册 P110 习题4.1第9题（讲义同型改编）',
      ['人教A','必修1','P110','4.1','9','同型改编'],
    ],
    [
      '高中同步讲义 M17 条件转化：频率与周期；原讲义所载：C05_L02-fills-2 | 新增短诊断；据 B1C05-K11',
      ['同步','M17','条件转化','频率与周期','新增'],
    ],
    [
      '高中同步讲义 M58 思考链 6：从对称性出发推导离散型随机变量的概率分布',
      ['同步','M58','思考链6'],
    ],
    [
      '高中同步讲义 M02 条件转化：保持讨论范围并改写量词和条件；原讲义所载：本轮原创必要过渡任务；needs_review',
      ['M02','原创'],
    ],
    [
      '跨校数学教研组高中二年级上学期函数与方程专题练习教师研讨修订本附录二第十六题',
      ['高二上','函数与方程','附录二','第十六题'],
    ],
  ];
  for (const [source, tokens] of cases) {
    const value = compact(source);
    assert.ok(value && [...value].length <= 24, value);
    for (const token of tokens) assert.ok(value.replace(/\s+/g, '').includes(token), value + ' lost ' + token);
    assert.doesNotMatch(value, /原讲义所载|C05_L02|B1C05-K11/);
    if (source.includes('needs_review')) {
      assert.match(value, /待核|未核/);
      assert.match(value, /讨论范围|量词/);
    } else assert.doesNotMatch(value, /…/);
    assert.equal(compact({title:source}), value);
  }
});

test('local revisions retain uncertain attribution while other slash-delimited sources stay private', () => {
  const compact = source => Array.from(formatMeta({source}, ['source']), row => row.value);
  const provenance = '2026-11-17 本库修订/改编；原来源线索：原始题源未核实';
  const [value] = compact(provenance);
  assert.match(value, /本库修订\/改编/);
  assert.match(value, /来源未核/);
  assert.doesNotMatch(value, /…/);
  assert.deepEqual(compact(provenance + '；另见私有教案/原稿'), []);
  assert.deepEqual(compact({title:provenance + '；另见私有教案/原稿'}), []);
  assert.deepEqual(compact('本库修订/改编资料/内部记录'), []);
});

test('mixed editorial records publish only a recognized handout header and public status', () => {
  const display = source => Array.from(formatMeta({source}, ['source']), row => row.value);
  const evidence = '；原讲义所载：ADAPTED C12-L01-F02 | 内部资料/卷.tex';
  const [value] = display('高中同步讲义 M38 条件转化：两定点重合' + evidence);
  assert.match(value, /同步M38/);
  assert.match(value, /两定点重合/);
  assert.match(value, /改编/);
  assert.doesNotMatch(value, /ADAPTED|C12|内部资料|\.tex|\//);
  for (const origin of [
    '高中同步讲义 M38 条件转化：私有资料/题目' + evidence,
    '本地讲义 条件转化：两定点重合' + evidence,
    '高中同步讲义 M38 条件转化：见内部资料/卷.tex',
  ]) assert.deepEqual(display(origin), [], origin);
});

test('typed textbook page separators and related variant IDs retain both locators', () => {
  const display = source => formatMeta({source}, ['source'])[0]?.value;
  const twoPages = '人教A版 选择性必修第一册 P48 图/p49题 复习参考题1第12题';
  const book = display(twoPages);
  assert.match(book, /48/);
  assert.match(book, /49/);
  assert.match(book, /12/);
  assert.ok([...book].length <= 24);
  assert.equal(display(twoPages + ' 附件/教案.tex'), undefined);
  const related = display('变式题 MATH-CH01-008 MATH-CH01-009');
  assert.match(related, /MATH-CH01-008.+009/);
  assert.equal(related.split('MATH-CH01').length, 2);
  assert.doesNotMatch(related, /…/);
  assert.ok([...related].length <= 24);
});

test('long textbook notes cannot separate the exercise number from its section', () => {
  for (const [source,page,locator] of [
    ['人教A版 必修第二册 P189 习题9.1第12题（讲义补充资料缺失的作答规则）', 'P189', /9\.1(?:第|[-·])12/],
    ['人教A版 必修第二册 P250 习题10.2第5题及正八面体原图（讲义改编）', 'P250', /10\.2(?:第|[-·])5/],
    ['人教A版 必修第一册 P57 复习参考题2第1题；按整顶帐篷多余区分容量关系', 'P57', /2(?:第|[-·])1/],
    ['人教A版 必修第二册 P54 习题6.4第18题，原题明确引用第10题', 'P54', /6\.4(?:第|[-·])18/],
  ]) {
    const [row] = formatMeta({source}, ['source']);
    assert.ok(row.value.includes(page) && [...row.value].length <= 24, row.value);
    assert.match(row.value.replace(/\s+/g, ''), locator);
    if (source.includes('改编')) assert.match(row.value, /改编/);
    if (source.includes('引用')) assert.match(row.value, /引[^0-9]*10/);
  }
});

test('rewritten questions retain the complete linked card ID and an explicit new question type', () => {
  for (const [id, change] of [
    ['MWQL-Q-001545','改写两边的元素表达式，补入恰有三个元素的条件，改为判断'],
    ['MWQL-Q-001584','第（2）问取空集分支，改为判断'],
  ]) {
    const source = '[[' + id + ']] ' + change;
    const [row] = formatMeta({source}, ['source']);
    assert.ok(row.value.includes(id), row.value);
    assert.match(row.value, /判断/);
    assert.ok([...row.value].length <= 24, row.value);
  }
});

test('generic sources use 14 leading and 9 trailing graphemes only when longer than 24', () => {
  const display = source => Array.from(formatMeta({source}, ['source']), row => row.value);
  const first14 = '𠮷'.repeat(12) + 'e\u0301' + '🇨🇳';
  const last9 = '甲'.repeat(7) + 'e\u0301' + '🌟';
  const limit = first14 + '中' + last9;
  assert.deepEqual(display(limit), [limit]);
  for (const middle of ['中间', '长'.repeat(200)]) {
    const expected = first14 + '…' + last9;
    assert.deepEqual(display(first14 + middle + last9), [expected]);
    assert.deepEqual(display({title:first14 + middle + last9}), [expected]);
  }
});

test('long authored aliases and exam annotations fit the same 24-grapheme limit as plain sources', () => {
  const count = value => Array.from(new Intl.Segmenter('zh', {granularity:'grapheme'}).segment(value)).length;
  const source = '2022年普通高等学校招生全国统一考试数学（新高考Ⅰ卷） 第12题';
  const alias = '校际模拟·' + '𠮷e\u0301'.repeat(15) + '·第12题';
  const annotated = source + '（依据课堂讲授需要选取前两问，调整条件与数据后改编）';
  const excerpt = '2024年普通高等学校招生全国统一考试数学（新课标Ⅰ卷）第19题第（1）（2）问（节选）';
  for (const [metadata, tokens] of [
    [{source, source_short:alias}, ['校际模拟','12']],
    [{source:annotated}, ['2022', '新高考Ⅰ卷', '12', '改编']],
    [{source:{title:annotated}}, ['2022', '新高考Ⅰ卷', '12', '改编']],
    [{source:excerpt}, ['2024','新课标Ⅰ卷','19','(1)','(2)','节选']],
  ]) {
    const before = JSON.stringify(metadata);
    const [row] = formatMeta(metadata, ['source']);
    assert.ok(row && count(row.value) <= 24, row?.value);
    for (const token of tokens) assert.ok(row.value.normalize('NFKC').includes(token.normalize('NFKC')), row.value + ' lost ' + token);
    assert.equal(JSON.stringify(metadata), before);
  }
});

test('fallback distinguishes absent keys, empty values and explicit YAML nulls', () => {
  const absent = fromFields('object_type: question');
  assert.equal(Object.hasOwn(absent, 'parent_id'), false);
  for (const value of ['', 'null', 'Null', 'NULL', '~', 'null # unknown relationship']) {
    const meta = fromFields(`parent_id: ${value}`);
    assert.equal(Object.hasOwn(meta, 'parent_id'), true, value);
    assert.equal(meta.parent_id, null, value);
  }
});

test('quoted null-like tokens remain literal strings', () => {
  for (const token of ['null', 'Null', 'NULL', '~']) {
    for (const quote of ['"', "'"]) {
      const meta = fromFields(`source: ${quote}${token}${quote}`);
      assert.equal(meta.source, token);
    }
  }
  assert.equal(fromFields('source: nUlL').source, 'nUlL');
  assert.equal(fromFields('source: null-result').source, 'null-result');
});

test('null required values are audited as missing without inventing metadata', () => {
  const required = ['id', 'subject', 'question_type', 'role', 'teaching_tier', 'difficulty', 'source'];
  const nullable = ['family_id', 'knowledge_nodes', 'methods'];
  const fields = [...required, ...nullable].map(key => `${key}: null`).join('\n');
  const meta = fromFields(fields);
  const audit = metadataAudit(meta);
  assert.deepEqual(Array.from(audit.missing), required);
  assert.deepEqual(Object.keys(meta).sort(), [...required, ...nullable].sort());
  assert.ok(Object.values(meta).every(value => value === null));

  const absent = metadataAudit(fromFields('object_type: question'));
  for (const key of [...required, ...nullable]) assert.ok(absent.missing.includes(key), key);
});

test('a variant does not require a parent field in the ten-field contract', () => {
  const meta = fromFields('role: variant\nparent_id: null');
  assert.equal(meta.parent_id, null);
  assert.equal(metadataAudit(meta).warnings.some(x => x.includes('parent_id')), false);
  assert.equal(fromFields('parent_id: "null"').parent_id, 'null');
});

test('teaching roles treat unquoted YAML nulls as unknown and quoted tokens as invalid', () => {
  for (const field of ['role', 'teaching_role']) {
    for (const value of ['', 'null', 'Null', 'NULL', '~', 'null # unknown role']) {
      const role = teachingRoleMetadata(`---\n${field}: ${value}\n---\nQuestion text`);
      assert.equal(role.state, 'missing', field + ': ' + value);
      assert.equal(role.raw, '');
      assert.equal(role.role, null);
    }
    for (const value of ['"null"', "'null'", '"~"', "'~'"]) {
      const role = teachingRoleMetadata(`---\n${field}: ${value}\n---\nQuestion text`);
      assert.equal(role.state, 'invalid', field + ': ' + value);
      assert.notEqual(role.raw, '');
      assert.equal(role.role, null);
    }
  }
  const fallback = teachingRoleMetadata('---\nteaching_role: null\nrole: practice\n---');
  assert.equal(fallback.role, 'practice');
  assert.equal(fallback.state, 'valid');
});

test('host metadata remains authoritative over the narrow offline fallback', () => {
  const metadata = { id: 'host-id', parent_id: 'null', knowledge_nodes: ['K1'], difficulty: 2 };
  const record = { metadata, markdown: '---\nid: null\nparent_id: null\nknowledge_nodes: null\n---' };
  assert.equal(metadataOf(record), metadata);
  assert.equal(metadata.parent_id, 'null');
  assert.deepEqual(metadata.knowledge_nodes, ['K1']);
});

test('document-kind type does not conflict with question_type while legacy question-type conflicts remain visible', () => {
  for (const questionType of ['choice','multiple_choice','fill_blank','true_false','short_answer']) {
    const audit = metadataAudit(fromFields(`type: 题卡\nquestion_type: ${questionType}`));
    assert.deepEqual(Array.from(audit.warnings), []);
  }
  assert.deepEqual(Array.from(metadataAudit(fromFields('type: 多选题\nquestion_type: multiple_choice')).warnings), []);
  assert.deepEqual(Array.from(metadataAudit(fromFields('type: fill_blank\nquestion_type: choice')).warnings),
    ['question_type 与 type 题型冲突']);
  assert.ok(metadataAudit(fromFields('type: 题卡\nquestion_type: unknown')).warnings.includes('question_type 不在正式题型枚举中'));
});
