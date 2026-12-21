import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// Both the desktop runtime and the mobile linker consume the same source.
export function synchronizeReading(source, root) {
  const start='/* MWB_READING_START */',end='/* MWB_READING_END */';
  if (source.indexOf(start)<0 || source.indexOf(end)<=source.indexOf(start) ||
      source.indexOf(start)!==source.lastIndexOf(start) || source.indexOf(end)!==source.lastIndexOf(end))
    throw new Error('Missing or ambiguous continuous reading module markers');
  const modules=['source','render','geometry','session','view'].map(name=>{
    const code=readFileSync(resolve(root,'src/reading/'+name+'.cjs'),'utf8').replace(/\r\n?/g,'\n');
    const binding='mwbReading'+name[0].toUpperCase()+name.slice(1);
    return 'const '+binding+' = (() => { const module = {exports:{}};\n'+code+'\nreturn module.exports; })();';
  });
  return source.slice(0,source.indexOf(start))+[start,...modules,end].join('\n')+
    source.slice(source.indexOf(end)+end.length);
}
