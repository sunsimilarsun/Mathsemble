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
  const alias = '课堂卷·' + '参考'.repeat(12) + '·第2题';
  const card = fromFields('source: "' + source + '"\nsource_short: "' + alias + '"');
  assert.deepEqual(display(card), [alias]);
  assert.deepEqual(display(card, []), []);
  assert.deepEqual(display(card, ['source_short']), []);
  assert.equal(card.source, source);
  for (const short of [null, '', 18, ['简称'], {title:'简称'}, '../内部/别名', 'file:///private/卷', '材料.pdf']) {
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
