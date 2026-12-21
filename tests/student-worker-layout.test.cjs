'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../src/plugin.js'), 'utf8');
const start = source.indexOf('  showPaginatedPreview() {');
const end = source.indexOf('\n  }', start) + 4;
assert.ok(start > 0 && end > start);
function exercise(options = {}, fail = false) {
  const history = [];
  let hidden = options.hidden || false;
  const page = {
    get hidden() { return hidden; },
    set hidden(x) { history.push(x); hidden = x; },
    after() { assert.equal(hidden, options.hidden || false); },
    classList:{add(){}}, setAttribute(){}
  };
  const view = {classList:{add(){}}, remove(){ history.push('removed'); }};
  const subject = {
    page, rendered:{cloneNode(){ return view; }}, preparingEdition:true, documentMode:true,
    modalEl:{inert:true}, mode:'student', layout:'default', clearPaginatedPreview(){},
    updateQuestionBounds(){ history.push('bounds'); }, ...options
  };
  const show = vm.runInNewContext('({' + source.slice(start,end) + '}).showPaginatedPreview', {
    expandPrintCallouts(){},
    paginatePreviewDocument(node,partial,preview,omit,student){
      assert.equal(node,view);
      assert.deepEqual([partial,preview,omit,student],[false,true,!!options.overflowOmissionEnabled,subject.documentMode && subject.mode === 'student']);
      history.push('read:' + hidden);
      if (fail) throw Error('layout failed');
      return {pages:2};
    }
  });
  if (fail) assert.throws(()=>show.call(subject), /layout failed/);
  else assert.equal(show.call(subject).pages,2);
  assert.equal(hidden,options.hidden||false);
  return history;
}
test('inert student worker restores the original before bounds or error cleanup', () => {
  assert.deepEqual(exercise(),[true,'read:true',false,'bounds']);
  assert.deepEqual(exercise({},true),[true,'read:true',false,'removed']);
});
test('visible previews, teacher, custom layout, omission and hidden source keep existing behavior', () => {
  for(const opt of [{preparingEdition:false},{documentMode:false},{modalEl:{inert:false}},
    {mode:'teacher'},{mode:'document'},{layout:'two-column'},{overflowOmissionEnabled:true}])
    assert.deepEqual(exercise(opt),['read:false','bounds']);
  assert.deepEqual(exercise({hidden:true}),['read:true','bounds']);
});
