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
  let pendingSpace = false;
  for (const it of items) {
    if (!it.str) continue;
    if (!it.str.trim()) { pendingSpace = true; continue; }
    // Sideways text (an arXiv number in the margin) is not part of the page's lines.
    if (Math.abs(it.transform[1]) > 0.01 || Math.abs(it.transform[2]) > 0.01) continue;
    const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10;
    const x = it.transform[4], y = it.transform[5];
    const last = lines[lines.length - 1];
    const piece = { str: it.str, x, xEnd: x + (it.width || 0), space: pendingSpace };
    pendingSpace = false;
    if (last && Math.abs(last.y - y) < Math.max(2, size * 0.3) && Math.abs(last.size - size) < 0.6) last.pieces.push(piece);
    else lines.push({ size, y, pieces: [piece] });
  }
  return lines.map(l => ({ text: joinPieces(l.pieces, l.size), size: l.size, y: l.y })).filter(l => l.text);
}

// Joins the runs of one line. A space goes where the PDF has one or where there is a
// visible gap, so a word split across two runs stays whole. In letter-spaced headings
// ("T H E  S T A T E  O F") every letter is its own run: only the wider gaps between
// words become spaces.
function joinPieces(pieces, size) {
  const gaps = pieces.slice(1).map((p, i) => p.x - pieces[i].xEnd);
  const single = pieces.filter(p => p.str.trim().length === 1).length;
  let threshold = size * 0.12;
  if (pieces.length >= 6 && single / pieces.length >= 0.7) {
    const sorted = [...gaps].sort((a, b) => a - b);
    threshold = Math.max(threshold, sorted[Math.floor(sorted.length / 2)] * 1.6);
  }
  let text = pieces[0].str;
  pieces.slice(1).forEach((p, i) => {
    const explicit = p.space || /\s$/.test(pieces[i].str) || /^\s/.test(p.str);
    const wide = gaps[i] > threshold;
    text += (wide || (explicit && !(single / pieces.length >= 0.7 && pieces.length >= 6)) ? ' ' : '') + p.str;
  });
  return text.replace(/\s+/g, ' ').trim();
}
