import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { rollup } from 'rollup';
import { parseAst } from 'rollup/parseAst';
import postcss from 'postcss';

const here = fileURLToPath(new URL('./', import.meta.url));
const root = resolve(here, '..');
const shared = 'mathsemble:shared';
const sharedNames = [
  'mwbAssemblyCore', 'mwbAssemblyMarkdown', 'mwbAssemblyService', 'mwbAssemblyView',
  'mwbAssemblyPresentation', 'mwbAssemblyBrowseStore', 'handoutPlan', 'mwbInlineQuestionNumber',
  'mwbDecorateReadingTypedSlots', 'MwbReadingAnswerController', 'isQuestion'
];

async function sharedModule() {
  // The desktop source contains named modules, including the edition projector.
  // Link their declarations without running the desktop plugin entry or its imports.
  const source = (await readFile(resolve(root, 'src/plugin.js'), 'utf8'))
    .replaceAll("require('./assembly-fragments.cjs')",'MWB_ASSEMBLY_FRAGMENTS');
  const declarations = ['const MWB_MOBILE_BUILD = true;'];
  for (const statement of parseAst(source).body) {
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
    const selected = rule.selectors.filter(selector => /mwb-(?:assembly|presentation|ordering|reading|hover-answer|fill-answer|choice-answer|answer-note|typography|option)/.test(selector));
    if (!selected.length) { rule.remove(); return; }
    rule.selectors = selected.map(selector => 'body.mathsemble-mobile-active ' + selector);
  });
  css.walkComments(comment => comment.remove());
  return css.toString() + '\n' + await readFile(resolve(here,'touch.css'),'utf8');
}

export async function buildMobile(outDir = resolve(here,'dist/mathsemble-mobile')) {
  const bundle = await rollup({
    input: resolve(here, 'plugin.mjs'), external: ['obsidian'],
    treeshake: {propertyReadSideEffects:false},
    plugins: [{name:'shared-mathsemble', resolveId: id => id === shared ? '\0' + id : null,
      load: id => id === '\0' + shared ? sharedModule() : null}],
    onwarn(warning, warn) { if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message); warn(warning); }
  });
  let code;
  try {
    const {output} = await bundle.generate({format:'cjs',exports:'default',generatedCode:'es2015'});
    code = output[0].code;
  } finally { await bundle.close(); }
  const forbidden = /\brequire\s*\((?!['"]obsidian['"]\))|\b(?:BrowserWindow|Buffer|printToPDF)\b/;
  const dependency = code.split('\n').find(line => forbidden.test(line));
  if (dependency) throw new Error('Non-portable Android dependency: ' + dependency.trim());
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
