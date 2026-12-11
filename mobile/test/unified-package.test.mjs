import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import vm from 'node:vm';
import {unzipSync} from 'fflate';
import {buildUnified} from '../unified-package.mjs';
import chromium from '../../tests/helpers/run-chromium.cjs';

const requireDesktop = createRequire(import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const legacyPath = '.lesson-config/plugins/mathsemble-mobile/data.json';
const directories = {questionRoots:['高中题库'],knowledgeRoots:['高中知识'],recursive:true};

function loadPackage(source, manifest, platform, {current=null,old=null,legacyEnabled=false}={}) {
  const modules = [],commands = new Map(),notices = [],reads = [],writes = [];
  const classList = new Set();
  classList.remove = classList.delete;
  const adapter = {
    exists:async path => path === legacyPath && old !== null,
    read:async path => {reads.push(path); assert.equal(path,legacyPath); return JSON.stringify(old);},
  };
  const app = {
    vault:{configDir:'.lesson-config',adapter,on() {},getAbstractFileByPath:() => null,
      create() {},createFolder() {},createBinary() {}},
    metadataCache:{on() {}},workspace:{on() {},onLayoutReady() {},getLeavesOfType:() => []},
    plugins:{enabledPlugins:new Set(legacyEnabled ? ['mathsemble-mobile'] : []),plugins:{}},
  };
  class Plugin {
    constructor() { this.app=app; this.manifest=manifest; }
    async loadData() { return structuredClone(current); }
    async saveData(data) { writes.push(data); current = structuredClone(data); }
    addCommand(command) { assert.ok(!commands.has(command.id)); commands.set(command.id,command); }
    register() {} registerView() {} registerEvent() {} registerDomEvent() {}
    addRibbonIcon() {} registerMarkdownPostProcessor() {} registerEditorExtension() {}
  }
  const api = {Plugin,Modal:class {},ItemView:class {},MarkdownView:class {},Component:class {},parseYaml:JSON.parse,
    Notice:class {constructor(message) {notices.push(message);}},
    Platform:{isAndroidApp:platform==='android',isDesktopApp:platform==='desktop',isMobileApp:platform!=='desktop'}};
  const loader = name => {
    modules.push(name);
    if (name==='obsidian') return api;
    if (platform!=='desktop') throw Error('Unexpected desktop module on ' + platform + ': ' + name);
    if (name==='@codemirror/view') return {WidgetType:class {},Decoration:{},ViewPlugin:{fromClass() {}}};
    return requireDesktop(name);
  };
  const module = {exports:{}};
  vm.runInNewContext(source,{module,exports:module.exports,require:loader,document:{body:{classList}},
    setTimeout,clearTimeout,console,structuredClone,TextEncoder,TextDecoder,crypto:globalThis.crypto});
  return {plugin:new module.exports(),commands,notices,reads,writes,modules};
}

test('one installation ZIP starts with the correct host and preserves existing settings',async t => {
  const dir = await mkdtemp(join(tmpdir(),'mathsemble-unified-regression-'));
  t.after(() => rm(dir,{recursive:true,force:true,maxRetries:5}));
  const result = await buildUnified(dir);
  const zip = await readFile(result.zip);
  const members = unzipSync(zip);
  const files = ['main.js','manifest.json','styles.css'];
  assert.deepEqual(Object.keys(members).sort(), files.map(name=>'mathsemble/'+name).sort());
  assert.equal(digest(zip),result.sha256);
  const receipt = await readFile(result.checksums,'utf8');
  assert.ok(receipt.includes(result.sha256) && receipt.includes(basename(result.zip)));
  for (const name of files) {
    const bytes = members['mathsemble/' + name];
    assert.equal(digest(bytes),digest(await readFile(join(result.dir,name))));
    assert.ok(receipt.includes(digest(bytes)));
  }
  const decode = name => new TextDecoder().decode(members['mathsemble/' + name]);
  const manifest = JSON.parse(decode('manifest.json')), source = decode('main.js');
  assert.equal(manifest.id,'mathsemble');
  assert.equal(manifest.isDesktopOnly,false);
  assert.equal(manifest.minAppVersion,'1.15.1');
  const editId = 'edit-current-handout';
  const printId = 'preview-current-markdown-document';

  await t.test('the same ZIP registers the same editor command and only loads desktop services on Windows',async () => {
    for (const platform of ['desktop','android']) {
      const h = loadPackage(source,manifest,platform);
      await h.plugin.onload();
      assert.equal(h.commands.get(editId)?.name,'编辑当前讲义（加题、换题、调序）');
      assert.equal(typeof h.commands.get(editId).editorCallback,'function');
      assert.equal(h.commands.has(printId),platform==='desktop');
      assert.equal(h.modules.includes('fs'),platform==='desktop');
      if (platform==='android') assert.deepEqual([...new Set(h.modules)],['obsidian']);
    }
  });
  await t.test('Android keeps current settings and only falls back to the old question and knowledge directories',async () => {
    const h = loadPackage(source,manifest,'android',{old:{assemblySettings:directories,oldOnly:'out'},current:{keep:true}});
    await h.plugin.onload();
    const data = await h.plugin.loadData();
    assert.deepEqual(JSON.parse(JSON.stringify(data)),{keep:true,assemblySettings:directories});
    assert.ok(h.reads.length>0);
    assert.equal(h.writes.length,0);
    const canonical = {assemblySettings:{...directories,questionRoots:['当前题库']},keep:true};
    const next = loadPackage(source,manifest,'android',{old:{assemblySettings:directories},current:canonical});
    await next.plugin.onload();
    assert.deepEqual(JSON.parse(JSON.stringify(await next.plugin.loadData())),canonical);
    assert.equal(next.reads.length,0);
  });
  await t.test('Android imports custom subject directories and the last selection from the pilot',async () => {
    const subjectRoots = {
      '初中数学':{questionRoots:['分校/甲'],knowledgeRoots:[]},
      '高中数学':{questionRoots:['分校/乙'],knowledgeRoots:['知识/上册'],methodRoots:['备课/演算']}
    };
    const old = {oldOnly:true,assemblyLastSubject:'初中数学',assemblySettings:{recursive:false,subjectRoots}};
    const legacy = loadPackage(source,manifest,'android',{old,current:{keep:true}});
    const expected = {questionRoots:[],knowledgeRoots:[],recursive:false,subjectRoots};
    assert.deepEqual(JSON.parse(JSON.stringify(await legacy.plugin.loadData())),{
      keep:true,assemblyLastSubject:'初中数学',assemblySettings:expected
    });
    assert.equal(legacy.writes.length,0);
    const current = {assemblySettings:null,assemblyLastSubject:'高中数学'};
    const preferred = loadPackage(source,manifest,'android',{old,current});
    assert.deepEqual(JSON.parse(JSON.stringify(await preferred.plugin.loadData())),{
      assemblyLastSubject:'高中数学',assemblySettings:expected
    });
    const all = loadPackage(source,manifest,'android',{old:{assemblySettings:directories,assemblyLastSubject:''}});
    assert.equal((await all.plugin.loadData()).assemblyLastSubject,'');
    const onlyMethods = loadPackage(source,manifest,'android',{old:{assemblySettings:{methodRoots:['专项/方法']}}});
    assert.deepEqual(JSON.parse(JSON.stringify((await onlyMethods.plugin.loadData()).assemblySettings)),
      {questionRoots:[],knowledgeRoots:[],methodRoots:['专项/方法'],recursive:true});
    old.assemblySettings.subjectRoots['初中数学'].methodRoots=['../其他库'];
    const invalid = loadPackage(source,manifest,'android',{old,current:{keep:true}});
    assert.deepEqual(JSON.parse(JSON.stringify(await invalid.plugin.loadData())),{keep:true});
  });
  await t.test('an enabled old Android plugin cannot register a second editor',async () => {
    const h = loadPackage(source,manifest,'android',{legacyEnabled:true});
    await h.plugin.onload();
    assert.equal(h.commands.size,0);
    assert.ok(h.notices.some(message=>message.includes('Mathsemble Mobile')));
    assert.equal(h.writes.length,0);
  });
  await t.test('one stylesheet applies desktop modal styles and tablet touch sizes in the matching window',async t => {
    const chrome = [process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/google-chrome']
      .find(file => file && existsSync(file));
    if (!chrome) {
      if (process.env.CI) throw Error('Set CHROME_PATH for unified style regression');
      return t.skip('Set CHROME_PATH');
    }
    const html = '<!doctype html><style>'+decode('styles.css')+'</style>'+
      '<div class="mwb-modal"><div class="mwb-controls"></div></div>'+
      '<button class="mwb-assembly-order-close"></button><pre id="mwb-test-results"></pre>'+
      '<script>function sample() {return [getComputedStyle(document.querySelector(".mwb-controls")).display,'+
      'getComputedStyle(document.querySelector("button")).minWidth];} const desktop=sample();'+
      'document.body.classList.add("is-mobile","mathsemble-mobile-active");'+
      'document.querySelector("pre").textContent=JSON.stringify([desktop,sample()]);</script>';
    const file = join(dir,'platform-styles.html');
    await writeFile(file,html);
    const [desktop,tablet] = await chromium.runChromeDocument(chrome,file,join(dir,'profile'));
    assert.equal(desktop[0],'flex');
    assert.notEqual(desktop[1],'44px');
    assert.equal(tablet[0],'block');
    assert.equal(tablet[1],'44px');
  });
});
