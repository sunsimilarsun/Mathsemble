const encoder = new TextEncoder();
const pageWidth = (210 * 72 / 25.4).toFixed(6);
const pageHeight = (297 * 72 / 25.4).toFixed(6);
const maxPages = 200;
const maxPdfBytes = 64 * 1024 * 1024;

// Read the frame header for the dimensions and color components that DCTDecode
// will actually see. The rendering step supplies the JPEG scan data.
function jpegColorSpace(bytes, width, height, pageNumber) {
  const badImage = () => new Error(`第 ${pageNumber} 页没有可写入 PDF 的 JPEG 图像。`);
  if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 ||
      bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) throw badImage();
  let offset = 2;
  while (offset < bytes.length - 1 && bytes[offset++] === 255) {
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 218 || marker === 217 || offset + 2 > bytes.length) break;
    const length = bytes[offset] * 256 + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    if ([192, 193, 194].includes(marker)) {
      if (length < 8) break;
      const jpegHeight = bytes[offset + 3] * 256 + bytes[offset + 4];
      const jpegWidth = bytes[offset + 5] * 256 + bytes[offset + 6];
      const components = bytes[offset + 7];
      if (bytes[offset + 2] !== 8 || jpegWidth !== width || jpegHeight !== height ||
          length !== 8 + 3 * components) break;
      if (components === 1) return 'DeviceGray';
      if (components === 3) return 'DeviceRGB';
      break;
    }
    offset += length;
  }
  throw badImage();
}

function pdfTitle(title) {
  const text = Array.from(String(title ?? '').trim()).slice(0, 512).join('');
  if (!text) return '';
  let hex = 'FEFF';
  for (let index = 0; index < text.length; index++) {
    hex += text.charCodeAt(index).toString(16).padStart(4, '0');
  }
  return ` /Title <${hex}>`;
}

// Page images are consumed one at a time. Only their compressed bytes are
// retained while the PDF is assembled; no image canvases live in this writer.
export async function writeRasterA4Pdf(pages, { signal, title, expectedPages } = {}) {
  signal?.throwIfAborted();
  if (expectedPages !== undefined && (!Number.isSafeInteger(expectedPages) || expectedPages < 1 || expectedPages > maxPages))
    throw new Error(`PDF 页数必须在 1 到 ${maxPages} 之间。`);
  const chunks = [], offsets = [0], pageRefs = [];
  let byteLength = 0;

  function append(value) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    if (byteLength + bytes.length > maxPdfBytes) throw new Error('PDF 超过 64 MiB，请将讲义分段后重试。');
    chunks.push(bytes);
    byteLength += bytes.length;
  }

  function object(id, dictionary, stream) {
    offsets[id] = byteLength;
    append(`${id} 0 obj\n${dictionary}\n`);
    if (stream) {
      append('stream\n');
      append(stream);
      append('\nendstream\n');
    }
    append('endobj\n');
  }

  append('%PDF-1.4\n');
  append(Uint8Array.of(37, 226, 227, 207, 211, 10));
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(3, `<< /Producer (Mathsemble Mobile)${pdfTitle(title)} >>`);
  const paint = encoder.encode(`q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/PageImage Do\nQ\n`);

  for await (const { bytes, width, height } of pages) {
    signal?.throwIfAborted();
    const pageNumber = pageRefs.length + 1;
    if (pageNumber > maxPages || (expectedPages !== undefined && pageNumber > expectedPages))
      throw new Error('PDF 页数超出预览范围。');
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width * height > 16_000_000 || Math.abs(width * 297 / 210 - height) > 3)
      throw new Error(`第 ${pageNumber} 页的 A4 图像尺寸无效。`);

    const colorSpace = jpegColorSpace(bytes, width, height, pageNumber);
    const pageId = 4 + pageRefs.length * 3;
    const contentId = pageId + 1, imageId = pageId + 2;
    object(pageId, `<< /Type /Page /Parent 2 0 R /Resources << /XObject << /PageImage ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    object(contentId, `<< /Length ${paint.length} >>`, paint);
    object(imageId, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${colorSpace}` +
      ` /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>`, bytes);
    pageRefs.push(`${pageId} 0 R`);
  }

  signal?.throwIfAborted();
  if (!pageRefs.length || (expectedPages !== undefined && pageRefs.length !== expectedPages))
    throw new Error('PDF 页面缺失，请重新打开 A4 预览。');
  object(2, `<< /Type /Pages /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Count ${pageRefs.length} /Kids [${pageRefs.join(' ')}] >>`);

  const startXref = byteLength;
  const entries = offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${entries}` +
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${startXref}\n%%EOF\n`);

  const result = new Uint8Array(byteLength);
  let cursor = 0;
  for (const chunk of chunks) {
    signal?.throwIfAborted();
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}
