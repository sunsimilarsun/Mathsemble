const mimeByExtension = {
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp',
  avif:'image/avif', bmp:'image/bmp', ico:'image/x-icon', svg:'image/svg+xml',
  woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', otf:'font/otf', eot:'application/vnd.ms-fontobject'
};
const svgNamespace = 'http://www.w3.org/2000/svg';
const singleLimit = 16 * 1024 * 1024;
const totalLimit = 64 * 1024 * 1024;
const deadlineMs = 60000;
const privateAttributes = ['data-mwb-question-label','data-mwb-source-path','data-mwb-diagnostic-id'];
const nonPortableContent = 'iframe,object,embed,audio,video,canvas,foreignObject';
const androidFileRoute = /^\/(?:_capacitor_(?:file|content)_\/|storage\/|sdcard\/|data\/)/;
const relativeAddress = value => !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(value) && !androidFileRoute.test(value);
const sourceLabel = (node, fallback) => node?.closest?.('[data-mwb-source-path]')?.getAttribute('data-mwb-source-path') || fallback;
const decoded = path => { try { return decodeURIComponent(path); } catch { return path; } };

export function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset,offset + 16384)));
  }
  return btoa(chunks.join(''));
}

function assetLabel(value) {
  if (/^data:/i.test(value)) return '内嵌资源';
  if (/^blob:/i.test(value)) return '宿主临时资源';
  try {
    const url = new URL(value);
    const location = decoded(url.pathname.split('/').pop());
    return (url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname + '/' : '') + location;
  } catch { return decoded(String(value).split(/[?#]/)[0]).slice(0,120); }
}

function resourceError(raw, sourcePath, reason) {
  return new Error(`${assetLabel(raw) || '未命名资源'}${sourcePath ? `（来源 ${sourcePath}）` : ''}：${reason}`);
}

function mimeFor(path) {
  return mimeByExtension[path.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()];
}

function fileUrlPath(url) {
  return decoded(url.pathname).replace(/^\/_capacitor_file_(?=\/)/,'');
}

function addressKey(url) {
  return `${url.protocol}//${url.host}${fileUrlPath(url)}`;
}

function vaultRelativePath(path, context) {
  const parts = path.startsWith('/') ? [] : context.split('/').slice(0,-1);
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return '';
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join('/');
}

function createVaultResolver(app, document) {
  const vault = app?.vault;
  let root = '';
  let resourceFiles;
  try { root = String(vault?.adapter?.getBasePath?.() || vault?.adapter?.basePath || '').replace(/\/$/,''); }
  catch { /* Some Android storage adapters expose only resource addresses. */ }
  const host = new URL(document.baseURI);
  const ownHost = url => url.protocol === host.protocol && url.host === host.host;
  const trustedVaultUrl = url => /^(?:app:|capacitor:|content:|file:)$/.test(url.protocol) || ownHost(url);
  const knownFile = path => vault?.getFileByPath?.(path) || vault?.getAbstractFileByPath?.(path);

  function find(raw, url, sourcePath, lookupLink) {
    if (!vault) return null;
    const linkPath = decoded(raw.split(/[?#]/)[0]);
    if (lookupLink && relativeAddress(raw)) {
      const canonical = vaultRelativePath(linkPath,sourcePath || '');
      const file = knownFile(canonical) || app.metadataCache?.getFirstLinkpathDest(linkPath,sourcePath || '');
      if (file?.extension !== undefined) return file;
      return null;
    }
    if (!trustedVaultUrl(url)) return null;
    const path = fileUrlPath(url);
    const address = url.protocol === 'content:' ? `${url.protocol}//${url.host}${path}` : path;
    if (root && address.startsWith(root + '/')) {
      const file = knownFile(address.slice(root.length + 1));
      if (file?.extension !== undefined) return file;
    }
    // SAF resource addresses are opaque. Compare with addresses issued by this
    // vault rather than turning their paths into guessed filesystem locations.
    if (!resourceFiles) {
      resourceFiles = new Map();
      for (const file of vault.getFiles?.() || []) {
        if (!mimeFor(file.path)) continue;
        try { resourceFiles.set(addressKey(new URL(vault.getResourcePath(file),host)),file); }
        catch { /* Invalid address for an unrelated vault file. */ }
      }
    }
    return resourceFiles.get(addressKey(url));
  }

  const isOutsideVault = url => /^(?:file:|content:)$/.test(url.protocol) ||
    (trustedVaultUrl(url) && androidFileRoute.test(decoded(url.pathname)));
  return {vault, find, ownHost, isOutsideVault};
}

// Vault reads cannot be interrupted, so resolve the caller's timeout or cancel
// promptly and ignore any late bytes. Fetch has a real abort signal as well.
async function withinDeadline(work, signal, time) {
  signal?.throwIfAborted();
  if (time <= 0) throw new Error('准备离线资源超时');
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  let timer;
  signal?.addEventListener('abort',abort,{once:true});
  try {
    return await Promise.race([
      Promise.resolve().then(() => { controller.signal.throwIfAborted(); return work(controller.signal); }),
      new Promise((_, reject) => {
        controller.signal.addEventListener('abort',() => reject(controller.signal.reason),{once:true});
        timer = setTimeout(() => controller.abort(new Error('读取资源超时')),time);
        if (signal?.aborted) abort();
      })
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}

async function responseBytes(response) {
  if (Number(response.headers.get('content-length')) > singleLimit) throw new Error('单个资源超过 16 MiB');
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > singleLimit) throw new Error('单个资源超过 16 MiB');
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > singleLimit) throw new Error('单个资源超过 16 MiB');
      chunks.push(value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
  return bytes;
}

function validMime(mime, kind) {
  return kind === 'image' ? /^image\/[a-z0-9.+-]+$/.test(mime) :
    /^font\/[a-z0-9.+-]+$|^application\/(?:font-woff|x-font-woff|x-font-ttf|vnd.ms-fontobject)$/.test(mime);
}

function createAssets(app, document, signal, onAsset) {
  const local = createVaultResolver(app,document);
  const resources = new Map();
  const deadline = performance.now() + deadlineMs;
  let total = 0;
  const run = work => withinDeadline(work,signal,Math.min(15000,deadline - performance.now()));

  async function capture(raw, {base = document.baseURI, sourcePath = '', linkContext = sourcePath,
    kind = 'image', lookupLink = false, chain = []} = {}) {
    signal?.throwIfAborted();
    const value = String(raw || '').trim();
    if (value.startsWith('#')) return value;
    if (!value || /[\x00-\x1f\x7f]/.test(value)) throw resourceError(value,sourcePath,'资源地址无效');
    if (value.length > singleLimit * 4) throw resourceError(value,sourcePath,'资源地址超过大小上限');
    try {
      const url = new URL(value,base);
      if (url.username || url.password) throw new Error('资源地址含有凭据');
      const fragment = url.hash;
      url.hash = '';
      const file = local.find(value,url,linkContext,lookupLink);
      const key = `${kind}:${file ? `vault:${file.path}` : url.href}`;
      if (chain.includes(key) || chain.length > 8) throw new Error('SVG 资源依赖循环或嵌套过深');
      if (resources.has(key)) return resources.get(key) + fragment;

      let bytes, mime, resourceBase = url.href;
      if (file) {
        if (file.stat?.size > singleLimit) throw new Error('单个资源超过 16 MiB');
        bytes = new Uint8Array(await run(() => local.vault.readBinary(file)));
        mime = mimeFor(file.path);
        resourceBase = new URL(local.vault.getResourcePath(file),document.baseURI).href;
      } else {
        if (local.vault && lookupLink && relativeAddress(value)) throw new Error('无法在库内定位此相对资源');
        if (local.isOutsideVault(url)) throw new Error('Android 无法读取库外文件，或该附件尚未同步');
        const network = /^https?:$/.test(url.protocol);
        if (!network && !local.ownHost(url) && !/^(?:blob:|data:)$/.test(url.protocol)) throw new Error('资源协议不受支持');
        const response = await run(async readSignal => {
          const response = await fetch(url.href,{signal:readSignal,credentials:'omit',referrerPolicy:'no-referrer'});
          if (!response.ok) throw new Error(`读取失败（HTTP ${response.status}）`);
          return {bytes:await responseBytes(response),mime:response.headers.get('content-type'),url:response.url};
        });
        bytes = response.bytes;
        const declared = response.mime?.split(';')[0]?.trim().toLowerCase() || '';
        mime = validMime(declared,kind) ? declared : mimeFor(url.pathname);
        resourceBase = response.url || resourceBase;
      }
      if (!bytes.length) throw new Error('资源为空');
      if (bytes.length > singleLimit) throw new Error('单个资源超过 16 MiB');
      if (!validMime(mime || '',kind)) throw new Error(kind === 'font' ? '不支持的字体格式' : '不支持的图片格式');
      total += bytes.length;
      if (total > totalLimit) throw new Error('离线资源合计超过 64 MiB');
      const originalBytes = bytes;
      if (mime === 'image/svg+xml') {
        bytes = await freezeSvg(bytes,{base:resourceBase,sourcePath:file?.path || sourcePath,signal,run,lookupLocalLinks:!!file,
          capture:(target, options) => capture(target,{...options,chain:[...chain,key]})});
      }
      if (bytes.length > singleLimit) throw new Error('内联后的 SVG 超过 16 MiB');
      const uri = `data:${mime};base64,${bytesToBase64(bytes)}`;
      onAsset?.({address:file ? resourceBase : url.href,sourcePath,bytes,originalBytes,file,mime,kind});
      resources.set(key,uri);
      return uri + fragment;
    } catch (error) {
      signal?.throwIfAborted();
      throw resourceError(value,sourcePath,error instanceof TypeError ? 'WebView 无法读取资源，请确认附件和网络可用' : error.message);
    }
  }
  return {capture, run};
}

const cssUrls = /\burl\(\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^)]*?))\s*\)/gi;

async function freezeCss(css, capture, options) {
  if (/@import\b/i.test(css)) throw new Error('离线 HTML 不支持外部样式表引用');
  const parts = [];
  let cursor = 0;
  for (const match of css.matchAll(cssUrls)) {
    const value = (match[1] ?? match[2] ?? match[3]).trim();
    if (!value || value.startsWith('#')) continue;
    const target = await capture(value,options);
    parts.push(css.slice(cursor,match.index),`url("${target}")`);
    cursor = match.index + match[0].length;
  }
  return parts.length ? parts.join('') + css.slice(cursor) : css;
}

function removeActiveContent(root) {
  root.querySelectorAll('script,link,base,meta,template,svg animate,svg set,svg animateMotion,svg animateTransform,svg mpath').forEach(node => node.remove());
  const comments = root.ownerDocument.createTreeWalker(root,128);
  const commentNodes = [];
  while (comments.nextNode()) commentNodes.push(comments.currentNode);
  for (const comment of commentNodes) comment.remove();
  for (const node of [root,...root.querySelectorAll('*')]) {
    for (const {name, value} of [...node.attributes]) {
      if (/^on/i.test(name) || /^(?:nonce|srcdoc|action|formaction|ping|autofocus|contenteditable|xml:base)$/i.test(name)) {
        node.removeAttribute(name);
      } else if (/^(?:src|href|xlink:href)$/i.test(name) && /^\s*(?:javascript|vbscript):/i.test(value)) {
        node.removeAttribute(name);
      } else if (node.localName === 'a' && /^(?:href|xlink:href)$/i.test(name) && !/^(?:#|https?:|mailto:)/i.test(value)) {
        node.removeAttribute(name);
      }
    }
    if (node.localName === 'a' && node.hasAttribute('href')) node.setAttribute('rel','noopener noreferrer');
  }
}

function assertSupportedContent(root, sourcePath) {
  for (const node of root.querySelectorAll(`${nonPortableContent},.internal-embed.is-unresolved,.media-embed.is-unresolved`)) {
    const target = node.getAttribute('src') || node.getAttribute('data-src') || node.getAttribute('data-href') ||
      node.getAttribute('alt') || node.localName;
    throw resourceError(target,
      sourceLabel(node,sourcePath), '独立 HTML 无法呈现此内容，请检查未同步附件或改用图片');
  }
}

async function freezeMarkup(root, {capture, run, base, sourcePath, signal, lookupLocalLinks = true}) {
  assertSupportedContent(root,sourcePath);
  removeActiveContent(root);
  for (const node of [root,...root.querySelectorAll('*')]) {
    signal?.throwIfAborted();
    const where = sourceLabel(node,sourcePath);
    if (node.localName === 'img') {
      const responsive = node.hasAttribute('srcset') || node.parentElement?.localName === 'picture';
      if (responsive && !node.currentSrc) {
        node.setAttribute('loading','eager');
        try { await run(() => node.decode()); }
        catch { signal?.throwIfAborted(); }
      }
      const original = node.getAttribute('src');
      const url = responsive ? node.currentSrc : original || node.currentSrc;
      if (!url) throw resourceError(original || node.getAttribute('alt') || '图片',where,'无法确定图片资源');
      node.setAttribute('src',await capture(url,{base,sourcePath:where,linkContext:sourcePath,lookupLink:lookupLocalLinks && !responsive}));
      node.removeAttribute('srcset');
      node.removeAttribute('loading');
      if (node.parentElement?.localName === 'picture') node.parentElement.querySelectorAll('source').forEach(source => source.remove());
    }
    if (node.namespaceURI === svgNamespace) {
      for (const attr of ['href','xlink:href']) {
        const raw = node.getAttribute(attr);
        if (!raw || raw.startsWith('#') || node.localName === 'a') continue;
        if (!['image','feImage'].includes(node.localName)) throw resourceError(raw,where,'SVG 含外部图元引用，请先将图元合入 SVG');
        // Keep xlink attributes in their original namespace for saved SVGs.
        node.getAttributeNode(attr).value = await capture(raw,{base,sourcePath:where,linkContext:sourcePath,lookupLink:lookupLocalLinks});
      }
    }
    const attributes = [...node.attributes].filter(attr => /url\(/i.test(attr.value) &&
      (attr.name === 'style' || node.namespaceURI === svgNamespace));
    for (const attr of attributes) {
      attr.value = await freezeCss(attr.value,capture,{base,sourcePath:where,linkContext:sourcePath,lookupLink:lookupLocalLinks});
    }
    if (node.localName === 'style' && node.textContent) {
      const rules = node.textContent;
      node.textContent = await freezeCss(rules,(raw,options) => capture(raw,{...options,kind:fontUri(raw) ? 'font' : 'image'}),
        {base,sourcePath:where,linkContext:sourcePath,lookupLink:lookupLocalLinks});
    }
  }
}

async function freezeSvg(bytes, options) {
  const source = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE/i.test(source)) throw new Error('SVG 含不支持的文档类型声明');
  const svg = new DOMParser().parseFromString(source,'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || svg.namespaceURI !== svgNamespace) throw new Error('SVG 文件无法解析');
  await freezeMarkup(svg,options);
  return new TextEncoder().encode(new XMLSerializer().serializeToString(svg));
}

function fontUri(raw) {
  return validMime(mimeFor(raw) || raw.match(/^data:([^;,]+)/i)?.[1]?.toLowerCase() || '', 'font');
}

export async function freezeOfflineResources(root, {app, sourcePath = '', signal, onAsset} = {}) {
  const document = root.ownerDocument;
  const assets = createAssets(app,document,signal,onAsset);
  await freezeMarkup(root,{...assets,base:document.baseURI,sourcePath,signal});
  return root;
}

function families(value) {
  return String(value || '').split(',').map(family => family.trim().replace(/^['"]|['"]$/g,'').toLowerCase());
}

function freezeSvgFonts(root) {
  const view = root.ownerDocument.defaultView;
  const usedFamilies = new Set();
  for (const label of root.querySelectorAll('svg text,svg tspan,svg textPath')) {
    const style = view?.getComputedStyle(label);
    for (const property of ['font-family','font-size','font-style','font-weight','font-stretch']) {
      const value = style?.getPropertyValue(property);
      if (value) label.style.setProperty(property,value);
    }
    for (const name of families(label.style.fontFamily || label.getAttribute('font-family'))) usedFamilies.add(name);
  }
  return usedFamilies;
}

function mathStyles(doc, root, svgFamilies) {
  const usesMath = !!root.querySelector('mjx-container,.MathJax');
  const usesMathFonts = !!root.querySelector('mjx-container[jax="CHTML" i],mjx-container mjx-math,.MathJax_CHTML');
  const mathSelector = /mjx-|mathjax/i;
  const neededFont = name => svgFamilies.has(name) || usesMathFonts && /mjx|mathjax/i.test(name);
  const selectedSheets = new Set();
  const selected = [];
  const selectedFontFamilies = new Set();
  function rulesFrom(sheet) {
    if (selectedSheets.has(sheet)) return;
    selectedSheets.add(sheet);
    try {
      const base = sheet.href || doc.baseURI;
      for (const css of select(sheet.cssRules)) selected.push({css,base});
    } catch { /* A cross-origin stylesheet may forbid CSSOM inspection. */ }
  }
  function select(rules) {
    const relevant = [];
    for (const rule of rules || []) {
      if (rule.styleSheet) rulesFrom(rule.styleSheet);
      else if (rule.cssRules?.length && rule.selectorText === undefined) {
        const nested = select(rule.cssRules);
        if (nested.length) relevant.push(rule.cssText.slice(0,rule.cssText.indexOf('{') + 1) + nested.join('\n') + '}');
      } else if (/^@font-face/i.test(rule.cssText)) {
        const requested = families(rule.style?.getPropertyValue('font-family'));
        if (requested.some(neededFont)) {
          for (const name of requested) selectedFontFamilies.add(name);
          relevant.push(rule.cssText);
        }
      } else if (usesMath && (mathSelector.test(rule.selectorText || '') ||
          // MathJax 4 emits standalone font classes such as .TEX-N and .TEX-LO.
          // Their selectors lack an mjx prefix, but the glyph metrics require
          // their matching font families.
          usesMathFonts && families(rule.style?.getPropertyValue('font-family')).some(neededFont))) relevant.push(rule.cssText);
    }
    return relevant;
  }
  for (const sheet of doc.styleSheets || []) rulesFrom(sheet);
  for (const font of doc.fonts || []) {
    const names = families(font.family);
    if (font.status === 'loaded' && names.some(name => neededFont(name) && !selectedFontFamilies.has(name))) {
      throw resourceError(font.family,'','WebView 未公开数学或 TikZ 字体的离线地址');
    }
  }
  return selected;
}

function copyMathDefs(doc, root) {
  const definitions = doc.createElementNS(svgNamespace,'defs');
  const known = new Set([...root.querySelectorAll('[id]')].map(node => node.id));
  for (const use of root.querySelectorAll('mjx-container use,.MathJax use')) {
    const reference = use.getAttribute('href') || use.getAttribute('xlink:href');
    if (!reference?.startsWith('#')) continue;
    const id = reference.slice(1);
    if (known.has(id)) continue;
    const glyph = doc.getElementById(id);
    if (glyph?.namespaceURI !== svgNamespace || glyph.localName !== 'path' || !/^MJX-/i.test(id) || !glyph.getAttribute('d')) {
      throw resourceError(id,sourceLabel(use,''),'MathJax SVG 字形尚未生成');
    }
    const path = doc.createElementNS(svgNamespace,'path');
    path.id = id;
    path.setAttribute('d',glyph.getAttribute('d') || '');
    if (glyph.hasAttribute('transform')) path.setAttribute('transform',glyph.getAttribute('transform'));
    definitions.append(path);
    known.add(id);
  }
  if (!definitions.childNodes.length) return null;
  const svg = doc.createElementNS(svgNamespace,'svg');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('width','0');
  svg.setAttribute('height','0');
  svg.style.cssText = 'position:absolute;overflow:hidden';
  svg.append(definitions);
  return svg;
}

function removeDiagnostics(root) {
  for (const node of [root,...root.querySelectorAll('[data-mwb-question-id],[data-mwb-question-label],[data-mwb-source-path],[data-mwb-diagnostic-id],.mwb-diagnostic-focus')]) {
    if (node.hasAttribute('data-mwb-question-id')) node.removeAttribute('title');
    for (const attribute of privateAttributes) node.removeAttribute(attribute);
    node.classList.remove('mwb-diagnostic-focus');
  }
}

function removeObsidianLinkMetadata(root) {
  for (const node of root.querySelectorAll('.internal-link,.internal-embed,.media-embed')) {
    node.removeAttribute('data-href');
    node.removeAttribute('data-src');
    if (node.localName !== 'img' && node.namespaceURI !== svgNamespace) node.removeAttribute('src');
  }
}

function setStyle(document, css) {
  const style = document.createElement('style');
  style.textContent = css.replace(/<\/style/gi,'<\\/style');
  document.head.append(style);
}

function stringify(documentElement) {
  const html = '<!doctype html>\n' + documentElement.outerHTML;
  if (html.length > totalLimit * 2) throw new Error('独立 HTML 文件过大，请减少讲义图片或拆分方案');
  return html;
}

export async function serializeOfflineHtml(root, {title, css = '', sourceDocument = root.ownerDocument, app, signal, includeDiagnostics = false, onAsset} = {}) {
  signal?.throwIfAborted();
  const svgFamilies = freezeSvgFonts(root);
  const assets = createAssets(app,sourceDocument,signal,onAsset);
  const styleGroups = mathStyles(sourceDocument,root,svgFamilies);
  const mathCss = [];
  for (const {css,base} of styleGroups) {
    const isFont = /^@font-face/i.test(css) || /@font-face/i.test(css) && !/\b(?:background|content)\s*:/i.test(css);
    mathCss.push(await freezeCss(css,(raw,options) => assets.capture(raw,{...options,kind:isFont || fontUri(raw) ? 'font' : 'image'}),{base}));
  }
  const glyphs = copyMathDefs(sourceDocument,root);
  const document = sourceDocument.implementation.createHTMLDocument(String(title || 'Mathsemble'));
  document.documentElement.lang = 'zh-CN';
  const charset = document.createElement('meta');
  charset.setAttribute('charset','utf-8');
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'";
  document.head.prepend(charset,policy);
  setStyle(document,`html,body{margin:0;padding:0;background:#fff;color:#141414}
.mwb-export-doc{box-sizing:border-box;width:210mm}
@page{size:A4 portrait;margin:0}`);
  setStyle(document,mathCss.join('\n'));
  setStyle(document,css);
  const printable = document.importNode(root,true);
  removeObsidianLinkMetadata(printable);
  if (!includeDiagnostics) removeDiagnostics(printable);
  if (glyphs) document.body.append(document.importNode(glyphs,true));
  document.body.append(printable);
  signal?.throwIfAborted();
  return stringify(document.documentElement);
}

export function serializePaginatedHtml(document) {
  const html = document.documentElement.cloneNode(true);
  removeDiagnostics(html);
  return stringify(html);
}
