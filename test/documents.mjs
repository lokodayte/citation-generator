// Offline tests for reading PDFs and Word files, ISBNs, and known sites.
// The test files are built here, so no network is needed. Run: npm test
import assert from 'node:assert/strict';
import { readPdf } from '../lib/pdf.js';
import { readOffice } from '../lib/office.js';
import { fieldsFromDocument } from '../lib/document.js';
import { isbnFromInput, rewriteUrl, knownSite } from '../lib/sites.js';
import { isBotTitle, ExtractError } from '../lib/extract.js';

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failures.push(`✗ ${name}\n    ${e.message}`); }
}

// A one-page PDF with Helvetica text: lines = [{ text, size, y }], info = document properties.
function makePdf(lines, info = {}) {
  // WinAnsiEncoding: the curly apostrophe is byte 0x92.
  const pdfStr = s => `(${s.replace(/[\\()]/g, c => '\\' + c).replace(/’/g, '\x92')})`;
  const stream = lines.map(l => `BT /F1 ${l.size} Tf 72 ${l.y} Td ${pdfStr(l.text)} Tj ET`).join('\n');
  const infoDict = Object.entries(info).map(([k, v]) => `/${k} ${pdfStr(v)}`).join(' ');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< ${infoDict} >>`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

// A ZIP file (stored, not compressed) — enough for a .docx.
function makeZip(files) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8'), nm = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc(data), 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc(data), 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(h, nm, data); centrals.push(c, nm);
    offset += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const body = (y0, n = 6) => Array.from({ length: n }, (_, i) => ({ text: 'Most teens in the United States use YouTube, TikTok, and Instagram every day, a new survey finds.', size: 10, y: y0 - i * 14 }));
const url = new URL('https://www.example.org/files/report.pdf');
const read = async (lines, info) => fieldsFromDocument(await readPdf({ data: makePdf(lines, info) }), url);

await test('PDF: title from the largest text, authors from the By line, date from FOR RELEASE', async () => {
  const r = await read([
    { text: 'FOR RELEASE DECEMBER 11, 2023', size: 8, y: 720 },
    { text: 'Teens, Social Media and', size: 40, y: 650 },
    { text: 'Technology 2023', size: 40, y: 604 },
    { text: 'BY Monica Anderson, Michelle Faverio and Jeffrey Gottfried', size: 11, y: 560 },
    ...body(500),
  ], { Author: 'Cramer' });
  assert.equal(r.fields.title, 'Teens, Social Media and Technology 2023');
  assert.deepEqual(r.fields.authors.map(a => `${a.given} ${a.family}`), ['Monica Anderson', 'Michelle Faverio', 'Jeffrey Gottfried']);
  assert.deepEqual(r.fields.date, { year: 2023, month: 12, day: 11 });
  assert.equal(r.fields.type, 'report');
});

await test('PDF: a title property is used only when it is printed in the document', async () => {
  const printed = await read([{ text: 'Report on the', size: 24, y: 650 }, { text: 'Condition of Education 2022', size: 24, y: 620 }, ...body(500)], { Title: 'Report on the Condition of Education 2022' });
  assert.equal(printed.fields.title, 'Report on the Condition of Education 2022');
  assert.match(printed.sources.title, /title property/);
  const junk = await read([{ text: 'Water Quality in Rural Schools', size: 22, y: 650 }, ...body(500)], { Title: 'Microsoft Word - draft3.docx', Author: 'Administrator' });
  assert.equal(junk.fields.title, 'Water Quality in Rural Schools');
  assert.deepEqual(junk.fields.authors, []);
});

await test('PDF: an author property is used only when the name is printed', async () => {
  const r = await read([{ text: 'Water Quality in Rural Schools', size: 22, y: 650 }, { text: 'Prepared for the county board by Dana Whitfield', size: 10, y: 600 }, ...body(500)], { Author: 'Dana Whitfield' });
  assert.deepEqual(r.fields.authors, [{ family: 'Whitfield', given: 'Dana', suffix: '' }]);
  const r2 = await read([{ text: 'Water Quality in Rural Schools', size: 22, y: 650 }, ...body(500)], { Author: 'Dana Whitfield' });
  assert.deepEqual(r2.fields.authors, []);
});

await test('PDF: no printed date → no date, and the file’s creation date offered in a note; a date inside a sentence is not used', async () => {
  const r = await read([
    { text: 'Water Quality in Rural Schools', size: 22, y: 650 },
    { text: 'The district tested every school and found the first problems, which were reported on 7', size: 10, y: 600 },
    { text: 'January 2020.', size: 10, y: 586 },
    ...body(560),
  ], { CreationDate: "D:20200121203010+01'00'" });
  assert.equal(r.fields.date, undefined);
  assert.match(r.warnings.join(' '), /made on 21 Jan\. 2020/);
});

await test('PDF: a DOI printed on the first page is found', async () => {
  const r = await read([{ text: 'A Study of Things', size: 20, y: 650 }, { text: 'https://doi.org/10.1371/journal.pone.0230416', size: 8, y: 600 }, ...body(500)]);
  assert.equal(r.fields.doi, '10.1371/journal.pone.0230416');
});

await test('Word document: the Title paragraph and a printed author', async () => {
  const core = '<?xml version="1.0"?><cp:coreProperties xmlns:cp="x" xmlns:dc="y" xmlns:dcterms="z"><dc:title>draft</dc:title><dc:creator>Jordan Lee</dc:creator><dcterms:created>2024-03-05T10:00:00Z</dcterms:created></cp:coreProperties>';
  const doc = '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Community Gardens and Food Access</w:t></w:r></w:p><w:p><w:r><w:t>By Jordan Lee</w:t></w:r></w:p><w:p><w:r><w:t>Community gardens give neighborhoods fresh food and a place to meet.</w:t></w:r></w:p></w:body></w:document>';
  const r = fieldsFromDocument(readOffice(makeZip({ 'docProps/core.xml': core, 'word/document.xml': doc }), 'Word document'), new URL('https://example.org/a.docx'));
  assert.equal(r.fields.title, 'Community Gardens and Food Access');
  assert.deepEqual(r.fields.authors, [{ family: 'Lee', given: 'Jordan', suffix: '' }]);
  assert.equal(r.fields.date, undefined);
  assert.match(r.warnings.join(' '), /made on 5 Mar\. 2024/);
});

await test('PDF: a short cover page with only large text (the Freedom House report)', async () => {
  const r = await read([
    { text: 'Why Are There', size: 45, y: 642 }, { text: 'No Armenians In', size: 45, y: 594 },
    { text: 'Nagorno-Karabakh?', size: 45, y: 546 }, { text: 'Fact-Finding Report Summary', size: 22, y: 491 },
  ], { CreationDate: "D:20240625175443+04'00'" });
  assert.equal(r.fields.title, 'Why Are There No Armenians In Nagorno-Karabakh?');
});

await test('PDF: a cover title low on the page, completed from the suggested citation', async () => {
  const r = await read([
    { text: 'THE STATE OF THE WORLD’S CHILDREN 2023', size: 12, y: 204 },
    { text: 'For Every Child,', size: 52, y: 148 }, { text: 'Vaccination', size: 52, y: 86 },
  ]);
  assert.equal(r.fields.title, 'For Every Child, Vaccination');
  const doc = await readPdf({ data: makePdf([
    { text: 'THE STATE OF THE WORLD’S CHILDREN 2023', size: 12, y: 204 },
    { text: 'For Every Child,', size: 52, y: 148 }, { text: 'Vaccination', size: 52, y: 86 },
  ]) });
  doc.pages.push({ height: 842, lines: [
    { text: 'Suggested citation: United Nations Children’s Fund, The State of the World’s', size: 10, y: 600 },
    { text: 'Children 2023: For every child, vaccination, UNICEF Innocenti, Florence, April 2023.', size: 10, y: 588 },
    { text: 'ISBN: 978-92-806-5442-4', size: 10, y: 576 },
    { text: 'April 2023', size: 10, y: 560 },
  ] });
  const full = fieldsFromDocument(doc, url);
  assert.equal(full.fields.title, 'The State of the World’s Children 2023: For Every Child, Vaccination');
  assert.deepEqual(full.fields.date, { year: 2023, month: 4 });
  assert.match(full.warnings[0], /suggests citing it as: “United Nations Children’s Fund/);
});

await test('ISBNs: hyphens and labels accepted, bad check digits refused', () => {
  assert.equal(isbnFromInput('978-0-06-093546-7'), '9780060935467');
  assert.equal(isbnFromInput('ISBN 0-06-093546-4'), '0060935464');
  assert.equal(isbnFromInput('9780060935468'), null);
  assert.equal(isbnFromInput('https://example.org'), null);
});

await test('links whose readable page is elsewhere', () => {
  assert.equal(rewriteUrl(new URL('https://arxiv.org/pdf/1706.03762')).href, 'https://arxiv.org/abs/1706.03762');
  assert.equal(rewriteUrl(new URL('https://www.nber.org/system/files/working_papers/w29012/w29012.pdf')).href, 'https://www.nber.org/papers/w29012');
  assert.equal(rewriteUrl(new URL('https://www.example.org/a.pdf')).href, 'https://www.example.org/a.pdf');
});

await test('robot-check page titles are recognized, real titles are not', () => {
  for (const t of ['Cookies must be enabled', 'Verify to continue', 'Human Verification', 'Client Challenge', 'Just a moment...', 'Robot Check', 'Error']) assert.ok(isBotTitle(t), t);
  for (const t of ['Error Analysis in Physics Labs', 'Blocked Arteries and Diet', 'Not Found in Translation']) assert.ok(!isBotTitle(t), t);
});

await test('proper nouns in titles come from the dictionary (for APA sentence case)', async () => {
  const { dictionaryProperNouns } = await import('../lib/propernouns.js');
  const { convertTitle } = await import('../public/format.js');
  const t = 'Why Are There No Armenians In Nagorno-Karabakh?';
  assert.equal(convertTitle(t, 'apa', await dictionaryProperNouns(t)).text, 'Why are there no Armenians in Nagorno-Karabakh?');
  assert.deepEqual(await dictionaryProperNouns('A Monday in Paris with English Teachers'), ['Monday', 'Paris', 'English']);
});

await test('tracking tags are removed from links', async () => {
  const { normalizeInput } = await import('../lib/extract.js');
  assert.equal(normalizeInput('https://freedomhouse.org/sites/default/files/2024-06/DDF_FH-REPORT_06.2024.pdf?utm_source=chatgpt.com').href,
    'https://freedomhouse.org/sites/default/files/2024-06/DDF_FH-REPORT_06.2024.pdf');
  assert.equal(normalizeInput('https://example.org/a?id=7&utm_medium=x&fbclid=abc').href, 'https://example.org/a?id=7');
});

await test('social media links get a clear explanation', async () => {
  const tools = { ExtractError };
  await assert.rejects(knownSite(new URL('https://x.com/NASA/status/1858592325542428818'), tools), e => e.code === 'social' && /X \(Twitter\)/.test(e.message));
});

console.log(`${passed} document tests passed, ${failures.length} failed`);
if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
