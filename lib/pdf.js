// Reads a PDF's properties and the text of its first pages with PDF.js
// (Mozilla's PDF reader, the one built into Firefox).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

// Run PDF.js in this process instead of a separate worker thread.
globalThis.pdfjsWorker ??= pdfWorker;

const OPTIONS = { isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 };

// source: { data: Uint8Array } for a downloaded file, or
//         { length, fetchRange(begin, end) → Promise<Uint8Array> } to read only the parts needed.
export async function readPdf(source) {
  let params;
  if (source.data) {
    params = { ...OPTIONS, data: source.data };
  } else {
    const transport = new pdfjs.PDFDataRangeTransport(source.length, null);
    transport.requestDataRange = (begin, end) => {
      source.fetchRange(begin, end)
        .then(chunk => transport.onDataRange(begin, chunk))
        .catch(() => transport.abort?.());
    };
    params = { ...OPTIONS, range: transport, length: source.length, rangeChunkSize: 65536, disableAutoFetch: true, disableStream: true };
  }
  const task = pdfjs.getDocument(params);
  try {
    const doc = await task.promise;
    const { info = {}, metadata } = await doc.getMetadata().catch(() => ({}));
    const xmp = key => { try { const v = metadata?.get(key); return Array.isArray(v) ? v.join('; ') : v || ''; } catch { return ''; } };
    const meta = {
      title: xmp('dc:title') || info.Title || '',
      author: xmp('dc:creator') || info.Author || '',
      created: xmp('xmp:createdate') || info.CreationDate || '',
      doi: [xmp('prism:doi'), xmp('pdfx:doi'), xmp('dc:identifier'), info.Subject, info.Keywords, info.doi].filter(Boolean).join(' '),
    };
    const pages = [];
    for (let n = 1; n <= Math.min(2, doc.numPages); n++) {
      const page = await doc.getPage(n);
      const { height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      pages.push({ height, lines: toLines(content.items) });
    }
    return { kind: 'PDF', meta, pages, numPages: doc.numPages };
  } finally {
    await task.destroy().catch(() => {});
  }
}

// Text items → lines of the same size at the same height.
function toLines(items) {
  const lines = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    // Sideways text (an arXiv number in the margin) is not part of the page's lines.
    if (Math.abs(it.transform[1]) > 0.01 || Math.abs(it.transform[2]) > 0.01) continue;
    const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10;
    const x = it.transform[4], y = it.transform[5];
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - y) < Math.max(2, size * 0.3) && Math.abs(last.size - size) < 0.6) {
      // A space only where there is a visible gap: a word split across two runs stays whole.
      const gap = x - last.xEnd;
      const space = /\s$/.test(last.text) || /^\s/.test(it.str) ? '' : gap > size * 0.12 ? ' ' : '';
      last.text += space + it.str;
      last.xEnd = x + (it.width || 0);
    } else {
      lines.push({ text: it.str, size, y, xEnd: x + (it.width || 0) });
    }
  }
  for (const l of lines) l.text = l.text.replace(/\s+/g, ' ').trim();
  return lines.filter(l => l.text);
}
