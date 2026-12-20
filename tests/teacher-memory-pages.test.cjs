const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../src/plugin.js'), 'utf8');
const declaration = source.match(/^  function planMemoryPages\b[\s\S]*?^  }$/m);
assert.ok(declaration, 'find the production planner inside the browser pagination function');
const plan = vm.runInNewContext('(' + declaration[0] + ')', Object.create(null));

function ranges(heights, capacity, used) {
  // The actual function runs without a browser. Copy solely to normalize
  // cross-realm prototypes for strict equality assertions.
  return Array.from(plan(Object.freeze(heights.slice()), capacity, used), range => ({...range}));
}

test('an empty run yields no ranges for an empty or occupied page', () => {
  assert.deepEqual(ranges([], 100, 0), []);
  assert.deepEqual(ranges([], 100, 83), []);
});

test('range top is occupied height before the first item, and ranges are half-open', () => {
  assert.deepEqual(ranges([30.5, 20.75, 45.25, 53.5, 23], 100, 49), [
    {start:0, end:2, top:49, newSheet:false},
    {start:2, end:4, top:0, newSheet:true},
    {start:4, end:5, top:0, newSheet:true},
  ]);
  assert.deepEqual(ranges([12, 10], 100, 92), [
    {start:0, end:2, top:0, newSheet:true},
  ]);
  assert.deepEqual(ranges([12, 10], 100, 0), [
    {start:0, end:2, top:0, newSheet:false},
  ]);
});

test('the 1.25 px allowance applies once per page including fractional prefixes', () => {
  for (const height of [40.984375, 41]) {
    assert.deepEqual(ranges([height], 100, 60.25), [
      {start:0, end:1, top:60.25, newSheet:false},
    ]);
  }
  assert.deepEqual(ranges([41.015625], 100, 60.25), [
    {start:0, end:1, top:0, newSheet:true},
  ]);
  assert.deepEqual(ranges([33.75, 33.75, 33.75, 1 / 64], 100, 0), [
    {start:0, end:3, top:0, newSheet:false},
    {start:3, end:4, top:0, newSheet:true},
  ]);
});

// Enumerate *all* break patterns, including a break before the first item.
// A legal partition places each item by order on a page with sufficient
// capacity. The lexicographically earliest vector of page indices is the
// required greedy packing. Work in integer 1/64 px ticks for the oracle.
function earliestLegalPages(heights, capacity, used) {
  let best = null;
  for (let mask = 0; mask < 2 ** heights.length; mask++) {
    const totals = [used];
    const pages = [];
    for (let i = 0; i < heights.length; i++) {
      if (mask & (1 << i)) totals.push(0);
      const page = totals.length - 1;
      totals[page] += heights[i];
      pages.push(page);
    }
    if (totals.some(height => height > capacity + 80)) continue;
    const firstDiff = best ? pages.findIndex((page, i) => page !== best[i]) : -1;
    if (!best || (firstDiff !== -1 && pages[firstDiff] < best[firstDiff])) best = pages;
  }
  assert.ok(best, 'each test item fits on a fresh page');
  return best;
}

test('small fractional runs match all possible ordered partitions', () => {
  const capacity = 480;
  const prefixes = [0, 79, 240, 480, 560];
  const inputs = [1, 120, 240, 321];
  let checked = 0;
  function check(heights) {
    for (const used of prefixes) {
      const actual = ranges(heights.map(height => height / 64), capacity / 64, used / 64);
      const expected = earliestLegalPages(heights, capacity, used);
      const pages = [];
      let page = 0;
      for (const range of actual) {
        assert.equal(range.start, pages.length);
        assert.ok(range.end > range.start && range.end <= heights.length);
        if (range.newSheet) page++;
        assert.equal(range.top, page === 0 ? used / 64 : 0);
        while (pages.length < range.end) pages.push(page);
      }
      assert.deepEqual(pages, expected, JSON.stringify({heights, used}));
      checked++;
    }
    if (heights.length < 5) for (const height of inputs) check([...heights, height]);
  }
  check([]);
  assert.equal(checked, 6825);
});
