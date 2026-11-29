// Reads Word (.docx) and PowerPoint (.pptx) files: their properties
// (docProps/core.xml) and the text at the start of the document. These files are
// ZIP archives of XML, so only a small ZIP reader is needed.
import { inflateRawSync } from 'node:zlib';

function unzip(buf, wanted) {
  // End of central directory record: the last 22+ bytes of the file.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a ZIP file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (wanted.test(name) && local + 30 <= buf.length) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      try {
        files[name] = (method === 8 ? inflateRawSync(raw) : raw).toString('utf8');
      } catch { /* a damaged entry: skip it */ }
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const xmlText = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
const tag = (xml, name) => { const m = xml?.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? xmlText(m[1]) : ''; };

// Paragraphs of a Word document or slide: [{ text, style }].
function paragraphs(xml) {
  const out = [];
  for (const m of (xml || '').matchAll(/<(w|a):p\b[^>]*>([\s\S]*?)<\/\1:p>/g)) {
    const text = [...m[2].matchAll(/<(?:w|a):t\b[^>]*>([^<]*)<\/(?:w|a):t>/g)].map(t => t[1]).join('');
    const style = m[2].match(/<w:pStyle w:val="([^"]+)"/)?.[1] || '';
    if (text.trim()) out.push({ text: xmlText(text), style });
  }
  return out;
}

export function readOffice(buf, kind) {
  const files = unzip(buf, /^(docProps\/core\.xml|word\/document\.xml|ppt\/slides\/slide[12]\.xml)$/);
  const core = files['docProps/core.xml'] || '';
  const paras = kind === 'Word document'
    ? paragraphs(files['word/document.xml']).slice(0, 80)
    : [...paragraphs(files['ppt/slides/slide1.xml']), ...paragraphs(files['ppt/slides/slide2.xml'])];
  // Word marks its title paragraph with the "Title" style; a first slide's first text is its title.
  const styled = kind === 'Word document' ? paras.find(p => /^title$/i.test(p.style))?.text : paras[0]?.text;
  return {
    kind,
    meta: {
      title: tag(core, 'dc:title'),
      author: tag(core, 'dc:creator'),
      created: tag(core, 'dcterms:created'),
      doi: '',
      styledTitle: styled || '',
    },
    pages: [{ height: 0, lines: paras.map(p => ({ text: p.text, size: null, y: null })) }],
  };
}
