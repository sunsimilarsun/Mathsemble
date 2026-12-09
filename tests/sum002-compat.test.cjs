'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/assembly-core.cjs');
const {createBlueprintEngine} = require('../src/assembly-blueprint.cjs');
const {createFamilyEngine} = require('../src/assembly-family.cjs');

function note(id, family, fields = {}) {
  return {
    path: '题库/第一章/小节一/' + id + '.md', kind: 'question', markdown: id,
    metadata: {id, question_type:'choice', family_id:family, role:'训练', ...fields},
  };
}

const merged = note('card-both', 'FAM-0101-01', {
  related_family_ids:['FAM-0202-02'], roles:['训练','例题'], related_section_names:['小节二'],
  教学阶段:['高一上','总复习'], teaching_contexts:[
    {stage:'高一上',tier:'基础'}, {stage:'总复习',tier:'培优'},
  ],
});
const index = core.buildIndex([merged, note('card-first','FAM-0101-01'), note('card-second','FAM-0202-02')]);

test('merged card keeps the related section, secondary role, family and stage-specific teaching tier', () => {
  const filters = {kind:'question', chapter:'第一章', section:'小节二', role:'例题',
    familyId:'FAM-0202-02', teachingStage:'总复习', tier:'培优'};
  const matches = core.filterItems(index,filters);
  assert.deepEqual(matches.map(item => item.id), ['card-both']);
  assert.deepEqual(core.filterItems(index,{...filters, tier:'基础'}), []);
  assert.deepEqual(core.filterItems(index,{...filters, chapter:'第二章'}), []);
  const plan = core.addSelectedQuestions(core.createPlan(),index,filters,matches);
  assert.equal(plan.entries[0].role, '例题');
  assert.equal(matches[0].role, '训练');
});

test('ordinary replacement can retain either family of a merged card', () => {
  const engine = createFamilyEngine({core});
  const plan = core.addItem(core.createPlan(),index.items.find(item => item.id === 'card-both'));
  for (const [familyId, expected] of [['FAM-0101-01','card-first'],['FAM-0202-02','card-second']]) {
    const result = engine.prepareReplacement({index,plan,entryId:plan.entries[0].entryId,filters:{familyId}});
    assert.equal(result.status,'ready');
    assert.deepEqual(result.candidates.map(item => item.id),[expected]);
  }
});

test('blueprint cap counts a merged question against both families', () => {
  const engine = createBlueprintEngine({core});
  const rows = ['card-both','card-second'].map(query => ({rowId:query,label:query,count:1,filters:{query}}));
  for (const [maxPerFamily, expected] of [[1,'infeasible'],[2,'complete']]) {
    const blueprint = {schemaVersion:1,blueprintId:'family-limits',revision:1,title:'题族配额',rows,
      constraints:{uniqueQuestion:true,maxPerFamily}};
    const result = engine.prepareAllocation({index,plan:core.createPlan(),blueprint});
    assert.equal(result.status,'ready');
    assert.equal(engine.allocateQuestions(result.problem).status,expected);
  }
});
