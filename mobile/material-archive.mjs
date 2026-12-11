import { mwbAssemblyCore as core, mwbExportArchive, mwbPortableSha256 as sha256 } from 'mathsemble:shared';

const maxBytes = 64 * 1024 * 1024;
const singleLimit = 16 * 1024 * 1024;
const imageTypes = {
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp',
  svg:'image/svg+xml', bmp:'image/bmp', avif:'image/avif', ico:'image/x-icon'
};

function displayAddress(address) {
  try {
    const url = new URL(address);
    if (url.protocol === 'data:') return undefined;
    if (!/^https?:$/.test(url.protocol) || ['localhost','127.0.0.1','[::1]'].includes(url.hostname))
      return '[Obsidian 资源]';
    url.username = url.password = url.search = url.hash = '';
    return url.href;
  } catch { return undefined; }
}

function readLocal(vault, file, signal) {
  signal?.throwIfAborted();
  let timer, abort;
  return Promise.race([
    Promise.resolve().then(async () => {
      if (file.stat?.size > singleLimit) throw new Error('附件超过 16 MiB');
      const bytes = new Uint8Array(await vault.readBinary(file));
      if (!bytes.length || bytes.length > singleLimit) throw new Error('附件为空或超过 16 MiB');
      return bytes;
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('读取附件超时')),15000);
      abort = () => reject(signal.reason || new DOMException('读取附件已取消','AbortError'));
      signal?.addEventListener('abort',abort,{once:true});
    })
  ]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  });
}

function createCollection(captured) {
  const blobs = new Map(captured?.blobs);
  const resources = new Map(captured?.resources);
  const omissions = new Map(captured?.omissions);
  const warnings = new Map(captured?.warnings);
  let bytesUsed = captured?.bytesUsed ?? 0;
  const note = (code, address, sourcePath, reason, localPath) => {
    const urlSha256 = sha256(address);
    const omissionId = sha256([code,urlSha256,sourcePath].join('\0'));
    const displayUrl = localPath ? undefined : displayAddress(address);
    omissions.set(omissionId,{omissionId,urlSha256, ...(localPath ? {localPath} : {}),
      ...(displayUrl ? {displayUrl} : {}), sourcePath, kind:'image', stage:'read', reasonCode:code, reason});
  };
  function add({address,localPath,sourcePath = '',bytes,mime,kind,representation,hash = sha256(bytes)}) {
    const urlSha256 = sha256(address);
    if (!blobs.has(hash)) {
      if (bytesUsed + bytes.length > maxBytes) {
        note('RESOURCE_BUDGET_EXCEEDED',address,sourcePath,'归档媒体超过 64 MiB，未捕获此文件',localPath);
        return;
      }
      blobs.set(hash,bytes);
      bytesUsed += bytes.length;
    }
    const key = [urlSha256,hash,representation].join(':');
    const previous = resources.get(key);
    const kinds = [...new Set([...(previous?.kinds || []),kind])].sort();
    const displayUrl = localPath ? undefined : displayAddress(address);
    resources.set(key,{urlSha256,...(localPath ? {localPath} : {}),...(displayUrl ? {displayUrl} : {}),
      blobId:hash,sha256:hash,mime,bytes:bytes.length,representation,kinds});
  }
  function snapshot() {
    return {
      blobs:new Map(blobs), resources:new Map(resources), omissions:new Map(omissions), warnings:new Map(warnings), bytesUsed
    };
  }
  function report() {
    return {
      manifest:{schemaVersion:1,bytesUsed,maxBytes,resources:[...resources.values()].sort((a,b)=>a.urlSha256.localeCompare(b.urlSha256)),
        omissions:[...omissions.values()].sort((a,b)=>a.omissionId.localeCompare(b.omissionId)),warnings:[...warnings.values()]},
      readBlob:id=>blobs.get(id)
    };
  }
  return {add,note,snapshot,report,warnings};
}

// Retain the exact projected bytes and the hashes of the source files used
// during layout. The media collection is private to the preview and archive.
export function createMobileMediaSnapshot(vault) {
  const collection = createCollection();
  const originals = new Map();
  function capture({address, sourcePath, bytes, originalBytes, file, mime, kind}) {
    const hash = sha256(bytes), path = file?.path;
    if (path) {
      const originalHash = originalBytes === bytes ? hash : sha256(originalBytes);
      const previous = originals.get(path);
      if (previous && (previous.file !== file || previous.hash !== originalHash))
        throw new Error('排版期间附件内容已变化：'+path);
      originals.set(path,{file,hash:originalHash});
      collection.add({address,localPath:path,sourcePath,bytes:originalBytes,mime,kind,
        representation:'original',hash:originalHash});
      if (originalHash !== hash)
        collection.add({address,localPath:path,sourcePath,bytes,mime,kind,representation:'self-contained-svg',hash});
    } else {
      collection.add({address,sourcePath,bytes,mime,kind,
        representation:address.startsWith('data:')?'original':'captured-response',hash});
    }
  }
  async function assertCurrent(signal) {
    for (const [path,{file,hash}] of originals) {
      const live = vault.getAbstractFileByPath(path);
      if (live !== file || sha256(await readLocal(vault,file,signal)) !== hash || vault.getAbstractFileByPath(path) !== file)
        throw new Error('附件内容已变化，请重新排版：'+path);
    }
    signal?.throwIfAborted();
  }
  return {capture,assertCurrent,snapshot:collection.snapshot};
}

async function includeDeclaredMedia(collection, app, declarations, captured, signal) {
  const vault = app.vault;
  const resolvedPaths = new Set([...captured.resources.values()].map(row=>row.localPath).filter(Boolean));
  const addresses = new Set([...captured.resources.values()].map(row=>row.urlSha256));
  for (const {target,sourcePath,status} of declarations) {
    signal?.throwIfAborted();
    const address = target || sourcePath;
    if (addresses.has(sha256(address))) continue;
    if (!target || status === 'unsupported' || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(target)) {
      collection.note('DECLARED_MEDIA_UNAVAILABLE',address,sourcePath,'原文依赖未包含在预览已捕获的资源中');
      continue;
    }
    const link = target.split(/[?#]/)[0];
    const file = app.metadataCache.getFirstLinkpathDest(link,sourcePath);
    if (file && resolvedPaths.has(file.path)) continue;
    const extension = file?.extension?.toLowerCase();
    const mime = Object.hasOwn(imageTypes,extension) ? imageTypes[extension] : undefined;
    if (!file || !mime || vault.getAbstractFileByPath(file.path) !== file) {
      collection.note('DECLARED_MEDIA_UNAVAILABLE',address,sourcePath,'原文附件缺失或格式未支持',file?.path);
      continue;
    }
    const path = file.path;
    try {
      const bytes = await readLocal(vault,file,signal);
      const hash = sha256(bytes);
      if (vault.getAbstractFileByPath(path) !== file || sha256(await readLocal(vault,file,signal)) !== hash ||
          vault.getAbstractFileByPath(path) !== file) throw new Error('捕获期间附件内容已变化');
      collection.add({address:'vault:'+path,sourcePath,localPath:path,bytes,mime,kind:'image',representation:'original',hash});
      resolvedPaths.add(path);
      if (mime === 'image/svg+xml' && svgReferencesOtherFiles(bytes))
        collection.warnings.set(path,{code:'SVG_EXTERNAL_REFERENCE',localPath:path});
    } catch {
      signal?.throwIfAborted();
      collection.note('DECLARED_MEDIA_UNAVAILABLE',address,sourcePath,'附件读取失败或在捕获时发生变化',path);
    }
  }
}

function svgReferencesOtherFiles(bytes) {
  const text = new TextDecoder().decode(bytes);
  const external = value => value?.trim() && !/^(?:#|data:)/i.test(value.trim());
  for (const pattern of [
    /\b(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,
    /@import\s+(?:"([^"]*)"|'([^']*)')/gi
  ]) for (const match of text.matchAll(pattern)) if (external(match[1] ?? match[2] ?? match[3])) return true;
  return /<!DOCTYPE[\s\S]*?\b(?:SYSTEM|PUBLIC)\s+["']/i.test(text);
}

export function createMobileMaterialArchive({app,pluginVersion}) {
  const service = mwbExportArchive.createExportArchiveService({vault:app.vault,validatePlan:core.validatePlan});
  return async ({preview,result,edition,layout,settings,path,archive=false,signal,
    format='html',content=result.html,rasterDpi}) => {
    const {declaredDependencies,...evidence} = preview.getEvidence();
    const run = service.beginRun({...evidence,origin:'assembly',
      settings:{...settings,layout,edition,...(rasterDpi ? {rasterDpi} : {})},options:{archiveRequested:archive},
      runtime:{platform:'android',...(pluginVersion ? {pluginVersion} : {})}
    },{archive});
    run.recordArtifact({artifactId:format+'-'+edition,kind:format,edition,state:'saved',
      path,pages:result.report.pages,bytes:content});
    const captured = result.media.snapshot();
    const collection = createCollection(captured);
    if (archive) {
      try { await includeDeclaredMedia(collection,app,declaredDependencies,captured,signal); }
      catch { collection.warnings.set('DECLARED_CAPTURE_INTERRUPTED',{code:'DECLARED_CAPTURE_INTERRUPTED'}); }
    }
    run.setResources(collection.report());
    return run.finalize({outcome:'saved'});
  };
}
