'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../src/assembly-core.cjs');
const {createFamilyEngine}=require('../src/assembly-family.cjs');

const final=Object.freeze({exam_type:'期末考试',year:2025,paper_id:'P1',title:'高一上学期期末数学统考试卷'});
const national=Object.freeze({exam_type:'高考真题',year:2025,paper_id:'P2',title:'新课标I卷',question_number:9,original_score:6});
function card(id,sources,extra={}) {
  const metadata={id,subject:'高中数学',question_type:'choice',chapter:'集合',教学阶段:'高一上',family_id:'F',...extra};
  if(sources!==undefined)metadata.exam_sources=sources;
  return {path:'题库/'+id+'.md',kind:'question',metadata,markdown:'---\n'+JSON.stringify(metadata)+'\n---\n求集合的交集。'};
}
const ids=(index,filters)=>core.filterItems(index,filters).map(item=>item.id);

test('exam type matches any record once per card in browsing and random selection',()=>{
  const index=core.buildIndex([
    card('A',[final,national,{...final,year:2024,paper_id:'P0'}]),
    card('B',[final]),card('C',[national]),card('D')
  ]);
  assert.deepEqual(ids(index,{examType:'期末考试'}),['A','B']);
  assert.deepEqual(ids(index,{examType:'高考真题'}),['A','C']);
  assert.deepEqual(ids(index,{examType:''}),['A','B','C','D']);
  assert.equal(index.items[0].examSources.length,3);
  const filters={examType:'高考真题'},plan=core.createPlan();
  const draw=core.selectQuestions(index,filters,plan,10,()=>0);
  assert.equal(draw.available,2);
  assert.deepEqual(draw.items.map(item=>item.id),['A','C']);
  const added=core.addSelectedQuestions(plan,index,filters,draw.items);
  assert.deepEqual(core.selectQuestions(index,{examType:'期末考试'},added,10).items.map(item=>item.id),['B']);
});

test('exam type intersects with chapter, question type and teaching stage independently',()=>{
  const index=core.buildIndex([
    card('A',[final]),card('B',[final],{chapter:'函数'}),card('C',[final],{question_type:'proof'}),
    card('D',[national]),card('E',[final],{教学阶段:'总复习'}),card('F',undefined,{教学阶段:'总复习'})
  ]);
  const filters={chapter:'集合',questionType:'choice',examType:'期末考试'};
  assert.deepEqual(ids(index,filters),['A','E']);
  assert.deepEqual(ids(index,{...filters,teachingStage:['总复习']}),['E']);
  assert.deepEqual(ids(index,{...filters,examType:'高考真题'}),['D']);
  assert.deepEqual(ids(index,{...filters,examType:''}),['A','D','E','F']);
});

test('legacy text, filenames, invalid records and adaptations never imply an original exam',()=>{
  const index=core.buildIndex([
    card('高考真题-期末考试',undefined,{source:'2025 高考真题 第9题',教学阶段:'总复习'}),
    card('A',national),card('B','期末考试'),card('C',[null,42,[],{},'高考真题',{exam_type:'期末复习'}]),
    card('D',[{...national,relation:'改编'},final]),
    {...card('K',[national]),kind:'knowledge'}
  ]);
  assert.equal(index.items.length,6);
  assert.deepEqual(ids(index,{source:'高考真题'}),['高考真题-期末考试']);
  assert.deepEqual(ids(index,{examType:'高考真题'}),[]);
  assert.deepEqual(ids(index,{examType:'期末考试'}),['D']);
  assert.deepEqual(index.items[4].examSources.map(source=>source.exam_type),['期末考试']);
});

test('plan scoring and JSON round trip leave source data on the original card',()=>{
  const record=card('A',Object.freeze([national]),{source:'已核原始出处'});
  const before=JSON.stringify(record);
  const index=core.buildIndex([record]),plan=core.addItem(core.createPlan(),index.items[0]);
  assert.equal(plan.entries[0].score,undefined);
  const scored=core.updateEntry(plan,plan.entries[0].entryId,{score:12});
  const saved=JSON.stringify(scored);
  assert.doesNotMatch(saved,/original_score|exam_sources|新课标I卷/);
  const reopened=core.validatePlan(JSON.parse(saved));
  const [row]=core.resolvePlan(reopened,core.buildIndex([record])).entries;
  assert.equal(row.status,'ok');
  assert.equal(row.entry.score,12);
  assert.equal(row.item.examSources[0].question_number,9);
  assert.equal(row.item.examSources[0].original_score,6);
  assert.equal(row.item.metadata.source,'已核原始出处');
  assert.equal(JSON.stringify(record),before);
});

test('same-family replacements honor the current exam filter',()=>{
  const index=core.buildIndex([card('old',[final]),card('A',[final]),card('B',[national]),card('C')]);
  const plan=core.addItem(core.createPlan(),index.items[0]);
  const result=createFamilyEngine({core}).prepareReplacement({
    index,plan,entryId:plan.entries[0].entryId,filters:{examType:'高考真题'}
  });
  assert.deepEqual(result.candidates.map(candidate=>candidate.key),['id:B']);
});

test('a changed card invalidates a pending draw even if its exam type still matches',()=>{
  const plan=core.createPlan(),filters={examType:'期末考试'};
  const initial=core.buildIndex([card('A',[final])]);
  const drawn=core.selectQuestions(initial,filters,plan,1).items;
  assert.equal(drawn.length,1);
  assert.equal(drawn[0].examSources[0].original_score,undefined);
  assert.equal(drawn[0].examSources[0].question_number,undefined);
  const revised=core.buildIndex([card('A',[{...final,original_score:5,question_number:1}])]);
  assert.throws(()=>core.addSelectedQuestions(plan,revised,filters,drawn),/变化/);
  assert.deepEqual(plan.entries,[]);
});

test('public citations show year and paper once, dropping internal IDs and unverified details',()=>{
  const title='2024-2025学年市统考试卷';
  const rows=core.normalizeExamSources({exam_sources:[
    national,{...national,year:'2025',relation:'原题'},
    {...final,title,question_number:-2,original_score:'5分'}
  ]});
  assert.equal(rows.length,2);
  assert.equal(core.examCitation(rows[0]),'2025年新课标I卷 第9题');
  assert.equal(core.examCitation(rows[1]),title);
  assert.equal(rows[1].question_number,undefined);
  assert.equal(rows[1].original_score,undefined);
});
