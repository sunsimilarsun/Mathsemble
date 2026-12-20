import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { rollup } from 'rollup';
import { parseAst } from 'rollup/parseAst';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import postcss from 'postcss';

const here = fileURLToPath(new URL('./', import.meta.url));
const root = resolve(here, '..');
const shared = 'mathsemble:shared';
const sharedNames = [
  'mwbAssemblyCore', 'mwbAssemblyMarkdown', 'mwbAssemblyService', 'mwbAssemblyView',
  'mwbAssemblyPresentation', 'mwbAssemblyBrowseStore', 'handoutPlan', 'mwbInlineQuestionNumber',
  'mwbDecorateReadingTypedSlots', 'MwbReadingAnswerController', 'isQuestion', 'mwbRegisterHandoutEditorCommand',
  'mwbRegisterQuestionNumberViews',
  'typographyCss', 'paginatePrintDocument', 'mwbPrintScriptDiagnostic', 'mwbBeforeDeadline',
  'mwbCreateRenderOwner', 'mwbReleaseRenderOwner', 'mwbRenderMarkdown',
  'mwbRenderColumnMath', 'mwbRenderSignalFor', 'mwbRenderDeadlineFor',
  'mwbWithAnswerMeasurement', 'mwbTeacherMeasurementPlan', 'teacherSolutionHeights', 'DEFAULT_SPACE_SETTINGS',
  'injectSpaceNodes', 'auditSpaceGeometry', 'waitForStableRender', 'layoutOptionGrids',
  'mwbHandoutQuestionPlan', 'mwbApplyHandoutQuestions', 'mwbTrialDetailsFromMetadata',
  'mwbCreateTrialHeader', 'mwbSourceMetadata', 'mwbEmbeddedCardPrintDisplay',
  'mwbAssemblyBlueprint', 'mwbAssemblyBlueprintUi', 'mwbAssemblyFamily', 'mwbAssemblyFamilyUi',
  'mwbAssemblySimilarity', 'mwbAssemblySimilarityUi', 'mwbAssemblyUsage', 'mwbAssemblyUsageUi',
  'mwbAssemblyLibrary', 'mwbAssemblyLibraryUi', 'mwbExportArchive',
  'mwbPortableSha256', 'mwbPortableRandomUuid'
];

function embeddedModule(body, name) {
  const declaration = body.flatMap(statement => statement.declarations || [])
    .find(({id}) => id.properties?.some(({key}) => key?.name === name));
  return declaration?.init?.callee?.body?.body || [];
}

async function sharedModule() {
  // The desktop source contains named modules, including the edition projector.
  // Link their declarations without running the desktop plugin entry or its imports.
  const source = (await readFile(resolve(root, 'src/plugin.js'), 'utf8'))
    .replaceAll("require('./assembly-markdown.cjs')",'mwbAssemblyMarkdown')
    .replaceAll("require('./assembly-fragments.cjs')",'MWB_ASSEMBLY_FRAGMENTS')
    .replaceAll("require('./assembly-similarity-text.cjs')",'MWB_ASSEMBLY_SIMILARITY_TEXT');
  const statements = parseAst(source).body;
  const printHost = embeddedModule(statements, 'pdfBufferFromHtml');
  const printModule = embeddedModule(printHost, 'paginatePrintDocument');
  // The desktop adapter already serializes this standalone browser function.
  // Link just the paginator and its diagnostic reporter without the desktop adapter.
  const cryptoPath = JSON.stringify(resolve(here, 'portable-crypto.mjs').replaceAll('\\','/'));
  const declarations = [
    `import { mwbPortableSha256, mwbPortableSha256Async, mwbPortableRandomUuid } from ${cryptoPath};`,
    'const MWB_MOBILE_BUILD = true;'
  ];
  for (const name of ['paginatePrintDocument', 'mwbPrintScriptDiagnostic']) {
    const declaration = [...statements, ...printModule, ...printHost].find(statement =>
      statement.type === 'FunctionDeclaration' && statement.id.name === name);
    if (!declaration) throw new Error(`Missing browser print function ${name} in src/plugin.js`);
    if (!statements.includes(declaration)) declarations.push(source.slice(declaration.start, declaration.end));
  }
  for (const statement of statements) {
    if (!['VariableDeclaration','ClassDeclaration','FunctionDeclaration'].includes(statement.type)) continue;
    let code = source.slice(statement.start, statement.end);
    if (statement.type === 'VariableDeclaration' && statement.declarations.length === 1) {
      const declaration = statement.declarations[0];
      const init = declaration.init;
      if (init?.callee?.name === 'require' && init.arguments[0]?.value === 'obsidian') {
        code = "import * as hostApi from 'obsidian';\nconst " +
          source.slice(declaration.id.start, declaration.id.end) + ' = hostApi;';
      } else if (init?.type === 'CallExpression' && init.callee.type === 'ArrowFunctionExpression') {
        // Unused embedded desktop modules may import Electron during evaluation.
        const offset = init.start - statement.start;
        code = code.slice(0,offset) + '/*#__PURE__*/' + code.slice(offset);
      }
    }
    declarations.push(code);
  }
  return declarations.join('\n') + '\nexport { ' + sharedNames.join(', ') + ' };';
}

async function mobileStyles() {
  const css = postcss.parse(await readFile(resolve(root,'styles.css'),'utf8'));
  css.walkAtRules('media', rule => { if (/\bprint\b/.test(rule.params)) rule.remove(); });
  css.walkRules(rule => {
    if (rule.parent.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return;
    const selected = rule.selectors.filter(selector => /mwb-(?:assembly|presentation|ordering|reading|hover-answer|fill-answer|choice-answer|answer-note|typography|option|print-document|blueprint|family|similarity|usage|library)/.test(selector));
    if (!selected.length) { rule.remove(); return; }
    rule.selectors = selected.map(selector => 'body.mathsemble-mobile-active ' + selector);
  });
  css.walkComments(comment => comment.remove());
  const additions = await Promise.all(['touch.css','advanced.css'].map(name => readFile(resolve(here,name),'utf8')));
  return [css.toString(), ...additions].join('\n');
}

function assertMobileDependencies(code) {
  const desktopIdentifiers = new Set(['BrowserWindow','Buffer','printToPDF']);
  const pending = [parseAst(code)];
  while (pending.length) {
    const node = pending.pop();
    const desktop = node.type === 'Identifier' && desktopIdentifiers.has(node.name);
    const otherModule = node.type === 'CallExpression' && node.callee.type === 'Identifier' &&
      node.callee.name === 'require' && node.arguments[0]?.value !== 'obsidian';
    if (desktop || otherModule)
      throw new Error('Non-portable Android dependency: ' + code.slice(node.start,node.end));
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) pending.push(...child.filter(value => typeof value?.type === 'string'));
      else if (typeof child?.type === 'string') pending.push(child);
    }
  }
}

export async function buildMobile(outDir = resolve(here,'dist/mathsemble-mobile')) {
  const bundle = await rollup({
    input: resolve(here, 'plugin.mjs'), external: ['obsidian'],
    treeshake: {propertyReadSideEffects:false},
    plugins: [{name:'shared-mathsemble', resolveId: id => id === shared ? '\0' + id : null,
      load: id => id === '\0' + shared ? sharedModule() : null}, nodeResolve({browser:true,preferBuiltins:false})],
    onwarn(warning, warn) { if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message); warn(warning); }
  });
  let code;
  try {
    const hashLicense = await readFile(resolve(here,'node_modules/@noble/hashes/LICENSE'),'utf8');
    const {output} = await bundle.generate({format:'cjs',exports:'default',generatedCode:'es2015',
      banner:'/* @noble/hashes\n' + hashLicense.trim() + '\n*/'});
    code = output[0].code;
  } finally { await bundle.close(); }
  assertMobileDependencies(code);
  const manifest = await readFile(resolve(here,'manifest.json'),'utf8');
  const settings = JSON.parse(manifest);
  const pkg = JSON.parse(await readFile(resolve(here,'package.json'),'utf8'));
  if (settings.id !== pkg.name || settings.version !== pkg.version || settings.isDesktopOnly !== false)
    throw new Error('Invalid mobile manifest');
  await mkdir(outDir,{recursive:true});
  await Promise.all([writeFile(resolve(outDir,'main.js'),code),
    writeFile(resolve(outDir,'manifest.json'),manifest),writeFile(resolve(outDir,'styles.css'),await mobileStyles())]);
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await buildMobile());
}
