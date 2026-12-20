'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {getEventListeners} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/plugin.js'), 'utf8');

// Drive the actual wait, deadline, and abort helpers. Drain Promise jobs between
// virtual events so resource completion can cancel its own deadline timer.
function scenario({wake650 = 650, mathTime = 0} = {}) {
  let now = 0, id = 0, firstWake = true, observer, observing = 0, released = 0;
  const timers = new Map(), audit = [], math = [], wakes = [];
  const controller = new AbortController();
  const timer = (fn, delay) => {
    const key = ++id;
    timers.set(key, {fn, at: now + delay});
    return key;
  };
  const cancel = key => timers.delete(key);
  class Observer {
    constructor(callback) { this.notify = callback; }
    observe() { observer = this; observing++; }
    disconnect() { observer = null; released++; }
  }
  const fonts = {status: 'loaded', ready: Promise.resolve()};
  const formula = {
    closest: () => null,
    getBoundingClientRect: () => ({left: 10, right: 28, width: 18, height: 15})
  };
  let embedded = false;
  const root = {
    ownerDocument: {fonts, defaultView: {MutationObserver: Observer}},
    querySelector: selector => embedded && selector.includes('.math-inline') ? formula : null,
    querySelectorAll: selector => embedded && selector.startsWith('mjx-container,') ? [formula] : [],
    getBoundingClientRect() {
      audit.push(now);
      return {left: 0, right: 600, width: 600};
    }
  };
  const obsidian = {
    Plugin: class {}, Modal: class {}, Notice: class {},
    finishRenderMath() {
      math.push(now);
      return mathTime ? new Promise(resolve => timer(resolve, mathTime)) : Promise.resolve();
    }
  };
  const waitForStableRender = vm.runInNewContext(source + '\n;waitForStableRender', {
    module: {exports:{}}, require: name => name === 'obsidian' ? obsidian : require(name),
    Buffer, console, performance: {now: () => now}, setTimeout: timer, clearTimeout: cancel
  });
  async function run(text = '嵌入材料', timeout = 3000, align = true) {
    let done = false, failure, result;
    const task = align
      ? waitForStableRender(root, text, undefined, timeout, controller.signal, true)
      : waitForStableRender(root, text, undefined, timeout, controller.signal);
    task.then(value => {result = value; done = true;}, error => {failure = error; done = true;});
    for (let tick = 0; ; tick++) {
      await new Promise(resolve => setImmediate(resolve));
      if (done) break;
      assert.ok(tick < 80 && timers.size, 'hung guard or busy-poll loop');
      const [key, task] = [...timers].sort((a,b) => a[1].at - b[1].at)[0];
      timers.delete(key);
      now = task.at;
      if (firstWake && now === 650) { now = wake650; firstWake = false; }
      wakes.push(now);
      task.fn();
    }
    assert.deepEqual([observing, released, timers.size], [1, 1, 0], 'observer and timers released');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    if (failure) throw failure;
    assert.equal(result.length, 0);
    return now;
  }
  return {
    run, audit, math, wakes,
    mutate(at) { timer(() => observer.notify([]), at); },
    embed(at) { timer(() => { embedded = true; observer.notify([]); }, at); },
    fonts(at, readyAt) {
      let finish;
      timer(() => {
        fonts.status = 'loading';
        fonts.ready = new Promise(resolve => {finish = resolve;});
      }, at);
      if (readyAt !== undefined) timer(() => { fonts.status = 'loaded'; finish(); }, readyAt);
    },
    abort(at) { timer(() => controller.abort(), at); }
  };
}

test('without explicit opt-in the original 100 ms cadence remains intact', async () => {
  const s = scenario();
  assert.equal(await s.run('正文', 3000, false), 700);
  assert.deepEqual(s.audit, [700]);
});

test('stable guard stops at 650 ms without rounding the tail up to the next poll', async () => {
  const s = scenario();
  assert.equal(await s.run(), 650);
  assert.deepEqual(s.audit, [650]);
});

test('a DOM mutation at 649 ms gets a fresh 650 ms quiet window', async () => {
  const s = scenario();
  s.mutate(649);
  assert.equal(await s.run(), 1299);
  assert.deepEqual(s.audit, [1299]);
});

test('continuing DOM changes cannot push the absolute deadline forward', async () => {
  const s = scenario();
  s.mutate(649);
  s.mutate(1298);
  await assert.rejects(s.run('正文', 1400), /超时.*DOM 持续变化/);
  assert.equal(s.wakes.at(-1), 1400);
});

test('an early timer wake cannot shorten the quiet window', async () => {
  const s = scenario({wake650: 649});
  assert.equal(await s.run(), 650);
  assert.ok(s.wakes.includes(649));
  assert.deepEqual(s.audit, [650]);
});

test('late first embedded formula gets MathJax settlement plus a fresh quiet window', async () => {
  const s = scenario({mathTime: 17});
  s.embed(649);
  const done = await s.run();
  assert.deepEqual(s.math, [1299]);
  assert.equal(done, 1299 + 17 + 650);
  assert.deepEqual(s.audit, [done]);
});

test('late font loading without a DOM mutation defers measurement until a full post-load window', async () => {
  const s = scenario();
  s.fonts(640, 693);
  assert.equal(await s.run(), 693 + 650);
  assert.deepEqual(s.audit, [1343]);
});

test('a late stalled font uses the original absolute deadline', async () => {
  const s = scenario();
  s.fonts(640);
  await assert.rejects(s.run('正文', 800), /超时.*字体/);
  assert.equal(s.wakes.at(-1), 800);
  assert.deepEqual(s.audit, []);
});

test('a timer delayed beyond the render deadline cannot return a successful layout', async () => {
  const s = scenario({wake650: 710});
  await assert.rejects(s.run('正文', 680), /渲染守卫超时/);
});

test('cancellation during the tail or pending font readiness releases all guard resources', async () => {
  for (const duringFonts of [false, true]) {
    const s = scenario();
    if (duringFonts) s.fonts(640);
    s.abort(duringFonts ? 675 : 649);
    await assert.rejects(s.run(), {name: 'AbortError', code: 'MWB_RENDER_ABORTED'});
    assert.deepEqual(s.audit, []);
  }
});

test('an unresolved formula remains a blocker with bounded retries after the quiet threshold', async () => {
  const s = scenario();
  await assert.rejects(s.run('求 $x$。', 895), /超时.*尚未检测到渲染结果/);
  assert.deepEqual(s.math, [0]);
  assert.deepEqual(s.audit, [650, 750, 850, 895]);
});
