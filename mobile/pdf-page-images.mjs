import { mwbBeforeDeadline } from 'mathsemble:shared';

const svgNamespace = 'http://www.w3.org/2000/svg';
const pageWidthMm = 210;
const pageHeightMm = 297;
const maxPages = 200;
const maxDocumentChars = 64 * 1024 * 1024;
const maxPageChars = 24 * 1024 * 1024;
const blockedMarkup = 'script,iframe,object,embed,base,link,meta[http-equiv="refresh" i],audio,video,canvas,foreignObject';
const cssUrls = /\burl\(\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^)]*?))\s*\)/gi;
const deadline = () => performance.now() + 30000;

function createFrame(doc, html, signal) {
  const frame = doc.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-100000px;top:0;width:${pageWidthMm}mm;height:${pageHeightMm}mm;border:0;opacity:0;pointer-events:none`;
  const load = () => new Promise((resolve, reject) => {
    frame.onload = () => {
      const isolated = frame.contentDocument;
      if (isolated?.querySelector('.mwb-export-doc')) resolve(isolated);
    };
    frame.onerror = () => reject(new Error('无法读取待输出的 A4 页面'));
    // Add a second policy before any source assets are parsed. The snapshot's
    // own policy is kept, and scripts also remain disabled by the sandbox.
    const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">';
    frame.srcdoc = html.replace(/<head>/i, match => match + policy);
    doc.body.append(frame);
  });
  return { frame, ready: mwbBeforeDeadline(load, deadline(), '读取待输出的 A4 页面', signal) };
}

function svgDataUrl(markup) {
  // Use an inline data address. Some Android Chromium versions taint canvas
  // when an SVG image containing foreignObject is loaded from a blob URL.
  return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(markup.toWellFormed());
}

async function paintSvg(doc, markup, paint, signal) {
  const image = doc.createElement('img');
  try {
    image.src = svgDataUrl(markup);
    await mwbBeforeDeadline(() => image.decode(), deadline(), '绘制 A4 图像', signal);
    signal?.throwIfAborted();
    paint.drawImage(image, 0, 0);
  } finally {
    image.removeAttribute('src');
  }
}

async function requireForeignObject(doc, signal) {
  const probe = doc.createElement('canvas');
  probe.width = 24;
  probe.height = 6;
  const paint = probe.getContext('2d', { willReadFrequently: true });
  if (!paint) throw new Error('当前 WebView 无法创建 PDF 图像画布');
  const pixel = doc.createElement('canvas');
  pixel.width = pixel.height = 1;
  const pixelPaint = pixel.getContext('2d');
  if (!pixelPaint) throw new Error('当前 WebView 无法创建 PDF 图像画布');
  pixelPaint.fillStyle = '#ff0000';
  pixelPaint.fillRect(0, 0, 1, 1);
  const png = pixel.toDataURL('image/png');
  const svg = svgDataUrl(`<svg xmlns="${svgNamespace}" width="1" height="1"><path fill="#00ff00" d="M0 0h1v1H0Z"/></svg>`);
  const markup = `<svg xmlns="${svgNamespace}" width="24" height="6"><foreignObject width="24" height="6">
  <html xmlns="http://www.w3.org/1999/xhtml"><head><style>html,body{margin:0;padding:0}main{display:flex}i{width:6px;height:6px;background:#000}</style></head>
  <body><main><i></i>
  <img width="6" height="6" src="${png}"/><img width="6" height="6" src="${svg}"/>
  <svg xmlns="${svgNamespace}" width="6" height="6"><defs><path id="pdf-probe" fill="#0000ff" d="M0 0h6v6H0Z"/></defs><use href="#pdf-probe"/></svg>
  </main></body></html>
  </foreignObject></svg>`;
  try {
    await paintSvg(doc, markup, paint, signal);
    for (const [x, expected] of [[3, [0, 0, 0, 255]], [9, [255, 0, 0, 255]], [15, [0, 255, 0, 255]], [21, [0, 0, 255, 255]]]) {
      if (!paint.getImageData(x, 3, 1, 1).data.every((value, i) => value === expected[i]))
        throw new Error('当前 WebView 无法完整复制矢量图或内嵌图片');
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('当前 WebView 无法离线绘制完整 A4 页面，请改用已保存的 HTML', { cause: error });
  } finally {
    probe.width = pixel.width = 0;
  }
}

async function verifyPaperImages(page, signal) {
  for (const image of page.querySelectorAll('img')) {
    signal?.throwIfAborted();
    if (image.hasAttribute('srcset') || !/^data:image\//i.test(image.getAttribute('src') || ''))
      throw new Error('页面仍引用尚未内联的图片');
    await mwbBeforeDeadline(() => image.decode(), deadline(), '读取已内嵌的图片', signal);
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('页面中有图片无法解码');
  }
}

function assertPortableTree(root) {
  if (root.querySelector(blockedMarkup)) throw new Error('打印页面包含无法离线重绘的元素');
  const ids = new Set([...root.querySelectorAll('[id]')].map(node => node.id));
  const validReference = value => {
    if (/^data:/i.test(value)) return;
    if (value.startsWith('#') && ids.has(value.slice(1))) return;
    throw new Error('页面引用了未随本页保存的图片、字体或图元');
  };
  for (const node of root.querySelectorAll('*')) {
    for (const attr of node.attributes) {
      if (/^on/i.test(attr.name)) throw new Error('打印页面包含活动内容');
      if (node.namespaceURI === svgNamespace && attr.localName === 'href' && node.localName !== 'a')
        validReference(attr.value.trim());
      if (/\burl\(/i.test(attr.value) && (attr.name === 'style' || node.namespaceURI === svgNamespace)) {
        for (const match of attr.value.matchAll(cssUrls)) validReference((match[1] ?? match[2] ?? match[3]).trim());
      }
    }
    if (node.localName !== 'style') continue;
    const css = node.textContent;
    if (/@import\b/i.test(css)) throw new Error('打印页面包含外部样式表');
    for (const match of css.matchAll(cssUrls)) {
      const url = (match[1] ?? match[2] ?? match[3]).trim();
      // Styles common to all pages may declare an unused local fragment.
      // References used by SVG elements and inline styles are checked above.
      if (!url.startsWith('#')) validReference(url);
    }
  }
}

function pageMarkup(doc, source, paper, width, height) {
  const {width: cssWidth, height: cssHeight} = paper.getBoundingClientRect();
  if (Math.abs(cssWidth - pageWidthMm * 96 / 25.4) > 1 || Math.abs(cssHeight - pageHeightMm * 96 / 25.4) > 1)
    throw new Error('页面尺寸不是完整 A4');
  const main = paper.parentElement.cloneNode(false);
  main.append(paper.cloneNode(true));
  const body = source.body.cloneNode(false);
  // The HTML serializer places reusable MathJax SVG glyph definitions beside
  // the paginated document. Keep them in the same visual scope as the page.
  for (const node of source.body.children)
    if (node.namespaceURI === svgNamespace) body.append(node.cloneNode(true));
  body.append(main);
  const head = source.head.cloneNode(false);
  for (const style of source.head.querySelectorAll(':scope > style')) head.append(style.cloneNode(true));
  const pageStyle = source.createElement('style');
  pageStyle.textContent = '.mwb-paper{outline:none!important}';
  head.append(pageStyle);
  const html = source.documentElement.cloneNode(false);
  html.append(head, body);
  assertPortableTree(html);
  const content = new doc.defaultView.XMLSerializer().serializeToString(html);
  if (content.length > maxPageChars) throw new Error('单页资源过大，请减少本页的图片体积');
  return `<svg xmlns="${svgNamespace}" width="${width}" height="${height}" viewBox="0 0 ${cssWidth} ${cssHeight}" preserveAspectRatio="none"><foreignObject width="${cssWidth}" height="${cssHeight}">${content}</foreignObject></svg>`;
}

function verifyInk(page, canvas, probe) {
  const includesBody = [...page.querySelectorAll('.mwb-paper-body,.mwb-trial-header')]
    .some(node => node.textContent.trim() || node.querySelector('img,svg,math,table,hr'));
  const fullHeight = includesBody ? Math.floor(canvas.height * (pageHeightMm - 13) / pageHeightMm) : canvas.height;
  const context = probe.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, canvas.width, fullHeight, 0, 0, probe.width, probe.height);
  const pixels = context.getImageData(0, 0, probe.width, probe.height).data;
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i] < 240 || pixels[i+1] < 240 || pixels[i+2] < 240) return;
  throw new Error('页面绘制结果为空白');
}

export async function* renderPdfPageImages(html, {document: doc = globalThis.document, signal, dpi = 180, expectedPages} = {}) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(dpi) || dpi < 96 || dpi > 240) throw new Error('PDF 图像精度必须在 96–240 DPI 之间');
  if (typeof html !== 'string' || !/<head>/i.test(html) || html.length > maxDocumentChars)
    throw new Error('A4 页面未准备完成或资源超过 PDF 原型的处理范围');
  await requireForeignObject(doc, signal);
  const { frame, ready } = createFrame(doc, html, signal);
  const canvas = doc.createElement('canvas');
  const probe = doc.createElement('canvas');
  canvas.width = Math.round(pageWidthMm / 25.4 * dpi);
  canvas.height = Math.round(pageHeightMm / 25.4 * dpi);
  probe.width = 240;
  probe.height = 336;
  try {
    const source = await ready;
    if (source.querySelector(blockedMarkup)) throw new Error('打印页面包含无法离线重绘的元素');
    const papers = [...source.querySelectorAll('.mwb-export-doc > .mwb-paper')];
    if (!papers.length || papers.length > maxPages || expectedPages !== undefined && papers.length !== expectedPages)
      throw new Error('PDF 页数与 A4 预览不一致，或超过 200 页');
    await mwbBeforeDeadline(() => source.fonts?.ready, deadline(), '读取已内嵌的字体', signal);
    if ([...(source.fonts || [])].some(font => font.status === 'error')) throw new Error('页面中有字体无法解码');
    const paint = canvas.getContext('2d', { alpha: false });
    if (!paint) throw new Error('当前 WebView 无法创建 PDF 图像画布');
    for (const [index, paper] of papers.entries()) {
      signal?.throwIfAborted();
      const pageNumber = index + 1;
      try {
        await verifyPaperImages(paper, signal);
        const markup = pageMarkup(doc, source, paper, canvas.width, canvas.height);
        paint.fillStyle = '#fff';
        paint.fillRect(0, 0, canvas.width, canvas.height);
        await paintSvg(doc, markup, paint, signal);
        verifyInk(paper, canvas, probe);
        const jpeg = await mwbBeforeDeadline(() => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95)),
          deadline(), '压缩 A4 图像', signal);
        if (!jpeg || jpeg.type !== 'image/jpeg') throw new Error('当前 WebView 无法生成 JPEG 页面');
        const bytes = new Uint8Array(await jpeg.arrayBuffer());
        signal?.throwIfAborted();
        yield {pageNumber, pages: papers.length, width: canvas.width, height: canvas.height, bytes};
      } catch (error) {
        signal?.throwIfAborted();
        throw new Error(`第 ${pageNumber} 页无法生成 PDF：${error.message || error}`, { cause: error });
      }
    }
  } finally {
    frame.onload = frame.onerror = null;
    frame.remove();
    canvas.width = probe.width = 0;
  }
}
