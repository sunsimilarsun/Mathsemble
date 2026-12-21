import {synchronizeReading} from './reading-modules.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { synchronizePrintCss } from './print-css.mjs';
const root = resolve(import.meta.dirname, '..');
const read = (s) => readFileSync(resolve(root,s));
const manifest = JSON.parse(read('manifest.json').toString('utf8'));
const pkg = JSON.parse(read('package.json').toString('utf8'));
const required = ['main.js','src/plugin.js','styles.css','manifest.json','README.md','tests/regression.test.cjs'];
for (const name of required) if (!existsSync(resolve(root,name))) throw new Error('Missing: '+name);
if (manifest.id !== 'mathsemble') throw new Error('Plugin ID mismatch');
if (!/^\d+\.\d+\.\d+(?:-sum002\.(?:0|[1-9]\d*))?$/.test(manifest.version)) throw new Error('Expected a release version or local SUM002 revision');
if (pkg.version !== manifest.version) throw new Error('Package/manifest versions differ');
const lock = JSON.parse(read('package-lock.json').toString('utf8'));
if (lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version)
  throw new Error('Package-lock/package versions differ');
if (manifest.isDesktopOnly !== true) throw new Error('Node/Electron requires desktopOnly=true');
if (!manifest.description.endsWith('.') || manifest.description.length>250) throw new Error('Invalid manifest description');
if (!read('main.js').equals(read('src/plugin.js'))) throw new Error('Build differs from source');
const pluginSource = read('src/plugin.js').toString('utf8');
if (synchronizeReading(pluginSource,root)!==pluginSource) throw new Error('Continuous reading modules are stale; run npm run build');
const embeds = read('src/handout-embeds.cjs').toString('utf8').replace(/\r\n?/g,'\n');
if (!pluginSource.includes('/* MWB_HANDOUT_EMBEDS_START */\nconst MWB_HANDOUT_EMBEDS = (() => { const module = {exports:{}};\n' +
    embeds + '\nreturn module.exports; })();\n/* MWB_HANDOUT_EMBEDS_END */'))
  throw new Error('Embedded handout module is stale; run npm run build');
for (const [file, binding] of [['handout-edit', 'mwbHandoutEdit'], ['handout-edit-ui', 'mwbHandoutEditUi']]) {
  const body = read('src/' + file + '.cjs').toString('utf8').replace(/\r\n?/g,'\n');
  if (!pluginSource.includes(`const ${binding} = (() => { const module = {exports:{}};\n${body}\nreturn module.exports; })();`))
    throw new Error('Embedded ' + file + ' is stale; run npm run build');
}
if (pluginSource.includes('/* MWB_EXPORT_GENERATED_START */')) {
  const modules = ['resources','archive','host'].map(name => {
    const body = read(`src/export-${name}.cjs`).toString('utf8').replace(/\r\n?/g,'\n');
    return `const mwbExport${name[0].toUpperCase()+name.slice(1)} = (() => { const module = {exports:{}};\n${body}\nreturn module.exports; })();`;
  }).join('\n');
  if (!pluginSource.includes('/* MWB_EXPORT_GENERATED_START */\n' + modules + '\n/* MWB_EXPORT_GENERATED_END */'))
    throw new Error('Embedded export modules are stale; run npm run build');
}
if (pluginSource.includes('/* MWB_ASSEMBLY_GENERATED_START */')) {
  const modules = ['fragments','core','markdown','blueprint','family','similarity-text','similarity','browse-store','service','usage','usage-ui','library','library-ui','presentation','blueprint-ui','family-ui','similarity-ui','view'].map(name => {
    const body = read(`src/assembly-${name}.cjs`).toString('utf8').replace(/\r\n?/g,'\n');
    const label = name.split('-').map(part=>part[0].toUpperCase()+part.slice(1)).join('');
    const alias=name==='fragments'?'\nconst MWB_ASSEMBLY_FRAGMENTS = mwbAssemblyFragments;':
      name==='similarity-text'?'\nconst MWB_ASSEMBLY_SIMILARITY_TEXT = mwbAssemblySimilarityText;':'';
    return `const mwbAssembly${label} = (() => { const module = {exports:{}};\n${body}\nreturn module.exports; })();${alias}`;
  }).join('\n');
  const expected = '/* MWB_ASSEMBLY_GENERATED_START */\n' + modules + '\n/* MWB_ASSEMBLY_GENERATED_END */';
  if (!pluginSource.includes(expected)) throw new Error('Embedded assembly modules are stale; run npm run build');
  const css = read('styles.css').toString('utf8').replace(/\r\n?/g,'\n');
  if (!css.endsWith('/* MWB_ASSEMBLY_STYLES_START */\n' + read('styles/assembly.css').toString('utf8').replace(/\r\n?/g,'\n')))
    throw new Error('Assembly UI CSS is stale; run npm run build');
}
if (synchronizePrintCss(read('src/plugin.js').toString('utf8'), read('styles.css').toString('utf8')) !== read('src/plugin.js').toString('utf8'))
  throw new Error('Embedded print CSS is stale; run npm run build');
execFileSync(process.execPath,['--check',resolve(root,'main.js')]);
// This validation is intentionally separate from publish readiness. Do not
// create the first public release before choosing a LICENSE and performing
// the browser/community account steps documented in docs/PUBLISHING.md.
const sha=(n)=>createHash('sha256').update(read(n)).digest('hex');
console.log(JSON.stringify({status:'passed-local-checks',id:manifest.id,version:manifest.version,sourceSha256:sha('src/plugin.js'),bundleSha256:sha('main.js'),styleSha256:sha('styles.css')},null,2));
