// Citation details from a document file (PDF, Word, PowerPoint).
//
// A file's built-in properties are often wrong: "Author" is usually whoever last
// saved the file ("Cramer", "Administrator"), and "Title" can be a file name
// ("Microsoft Word - draft3.docx"). So a property is used only when the same words
// are printed in the document itself. Otherwise the details come from what is
// printed on the first page: the largest text (the title), a "By …" line, and a
// date. Every value says where it came from, and the reader is asked to check.

import { clean, parseAuthors, doiFromString, properNounHints, ORG_STRONG, DATE_TEXT } from './page.js';
import { parseDate, mlaDate } from '../public/format.js';

const words = s => new Set(clean(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 1));

// How many of the title's words are printed in the text (0–1).
function printedShare(phrase, text) {
  const w = words(phrase);
  if (!w.size) return 0;
  const t = words(text);
  return [...w].filter(x => t.has(x)).length / w.size;
}

const JUNK_TITLE = /^(untitled|title|document\s*\d*|doc\d*|new document|presentation\s*\d*|slide\s*\d*|powerpoint presentation|microsoft (word|powerpoint|excel).*|word document|pdf|print|draft|final|report|summary|abstract|contents|table of contents|introduction|executive summary|cover|front matter|acknowledge?ments|foreword|preface|disclaimer|copyright|about (this report|us)|notes|\d+)$/i;
function usableTitle(t) {
  t = clean(t || '');
  if (t.length < 3 || t.length > 300 || JUNK_TITLE.test(t)) return '';
  if (/\.(docx?|pdf|pptx?|xlsx?|indd|tex|qxp|rtf|odt|pages)\b/i.test(t) || /^microsoft\s/i.test(t)) return '';
  if (/[\\/]/.test(t) && !/\s/.test(t)) return ''; // a file path
  if (/_/.test(t) && !/\s/.test(t)) return ''; // "Annual_Report_FINAL"
  if (!/\p{L}{2}/u.test(t)) return '';
  return t;
}

/* ------------------------------------------------------------------ title */

// The title on a cover page or first page is its largest text.
function titleFromLayout(page) {
  const lines = page.lines.filter(l => l.size && /\p{L}{2}/u.test(l.text));
  if (!lines.length) return '';
  // Body size: the size used by the most characters.
  const bySize = new Map();
  for (const l of lines) bySize.set(l.size, (bySize.get(l.size) || 0) + l.text.length);
  const body = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0][0];
  // A cover page has only a few lines, so its title can be most of its text.
  const cover = lines.reduce((n, l) => n + l.text.length, 0) < 400;
  const candidates = cover ? lines : lines.filter(l => !page.height || l.y > page.height * 0.2); // not the footer
  const sizes = [...new Set(candidates.map(l => l.size))].sort((a, b) => b - a);
  for (const max of sizes) {
    if (!cover && max < body * 1.25) break;
    if (cover && max !== sizes[0]) break; // on a cover, only the largest text
    const i = candidates.findIndex(l => Math.abs(l.size - max) < 0.6);
    const parts = [candidates[i].text];
    let prevY = candidates[i].y;
    for (let k = i + 1; k < candidates.length; k++) {
      const l = candidates[k];
      const gap = prevY - l.y;
      if (Math.abs(l.size - max) < 0.6 && gap > 0 && gap < max * 2.4) { parts.push(l.text); prevY = l.y; } else break;
    }
    const t = usableTitle(parts.join(' ').replace(/\s+/g, ' '));
    if (t && t.split(' ').length <= 40) return t;
  }
  return '';
}

/* ---------------------------------------------------------------- authors */

function bylineAuthors(lines) {
  for (let i = 0; i < lines.length; i++) {
    let m = lines[i].match(/^\s*(?:by|authors?|written by|prepared by)\s*:?\s*(.*)$/i);
    if (!m) continue;
    let names = m[1].trim();
    if (!names && lines[i + 1]) names = lines[i + 1]; // "BY" on a line of its own
    if (!/^\p{Lu}/u.test(names)) continue;
    const found = parseAuthors(names.replace(/\s*[,;]?\s*\b(?:and|&)\s+/g, ', ').replace(/\s*\d+(?:,\d+)*\s*(?=,|$)/g, ''), { person: true });
    if (found.length) return found;
  }
  return [];
}

// A property's author is used only if every name is printed in the document.
function verifiedMetaAuthors(raw, text) {
  if (!raw) return [];
  const parts = clean(raw).split(/\s*(?:;|\band\b|&|,(?=\s*\p{Lu}\p{Ll}+\s+\p{Lu}))\s*/u).map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const tokens = p.split(/\s+/);
    if (tokens.length < 2 || !/\p{Lu}/u.test(p[0])) return [];
    if (!text.toLowerCase().includes(p.toLowerCase())) return [];
    const parsed = ORG_STRONG.test(p) ? [{ name: p }] : parseAuthors(p, { person: true });
    if (parsed.length !== 1) return [];
    out.push(parsed[0]);
  }
  return out;
}

/* ------------------------------------------------------------------ dates */

const DATE_RE = new RegExp(`(${DATE_TEXT}|\\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{4}\\b)`, 'i');
const PUBLISHED_LABEL = /\b(published|publication date|date of publication|released?|release date|issued|for release|date)\b/i;
const NOT_PUBLICATION = /\b(data|as of|reported|deadline|due|accessed|retrieved|received|accepted|submitted|meeting|conference|event|held|from|through|until|between|expires?|effective|copyright|©|printed|revised|updated|modified)\b/i;

function printedDate(lines) {
  // First a date with a "published" label, then a short line that starts with a date.
  for (const l of lines) {
    const m = l.match(DATE_RE);
    if (m && PUBLISHED_LABEL.test(l.slice(0, m.index)) && !NOT_PUBLICATION.test(l.slice(0, m.index))) return { date: parseDate(m[1]), line: l };
  }
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const m = l.match(DATE_RE);
    if (!m || m.index > 0 || l.length > 60) continue;
    const prev = (lines[i - 1] || '').trim();
    if (prev.length > 50 && /[\p{L}\p{N},]$/u.test(prev)) continue; // the end of a sentence wrapped onto this line
    return { date: parseDate(m[1]), line: l };
  }
  return null;
}

// "D:20200121203010+01'00'" or ISO.
export function fileDate(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/) || String(s).match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?/);
  if (!m) return null;
  const d = parseDate({ year: +m[1], month: +m[2] || 0, day: +m[3] || 0 });
  if (!d || d.year < 1993 || Date.UTC(d.year, (d.month || 1) - 1, d.day || 1) > Date.now() + 864e5) return null;
  return d;
}

/* ------------------------------------------------------------------- main */

// doc = { kind: 'PDF' | 'Word document' | …, meta: {title, author, created, doi, styledTitle},
//         pages: [{ lines: [{text, size, y}], height }] }   (first one or two pages)
export function fieldsFromDocument(doc, url) {
  const fields = { type: 'report', url: url.href, authors: [] };
  const sources = {};
  const warnings = [];
  const pageLines = doc.pages.map(p => plainLines(p));
  const allLines = pageLines.flat();
  const text = allLines.join('\n');
  const firstPage = pageLines[0] || [];

  // DOI: from the file's properties or printed on the first pages (CrossRef then takes over).
  fields.doi = doiFromString(doc.meta.doi || '') || doiFromString(text) || undefined;

  // Title
  const metaTitle = usableTitle(doc.meta.title);
  const layoutTitle = doc.meta.styledTitle ? usableTitle(doc.meta.styledTitle) : doc.pages[0] ? titleFromLayout(doc.pages[0]) : '';
  if (metaTitle && printedShare(metaTitle, text) >= 0.8) {
    fields.title = metaTitle;
    sources.title = `the ${doc.kind}’s title property (also printed on page 1)`;
  } else if (layoutTitle) {
    fields.title = layoutTitle.replace(/\s+([:;,.])/g, '$1');
    sources.title = doc.meta.styledTitle ? `the ${doc.kind}’s “Title” paragraph` : 'the largest text on the first page';
  }

  // Authors
  let authors = bylineAuthors(firstPage);
  if (authors.length) sources.authors = `the “By” line on the first page`;
  else {
    authors = verifiedMetaAuthors(doc.meta.author, text);
    if (authors.length) sources.authors = `the ${doc.kind}’s author property (also printed in the document)`;
  }
  fields.authors = authors;

  // Date
  const printed = printedDate(firstPage) || printedDate(pageLines[1] || []);
  if (printed?.date) {
    fields.date = printed.date;
    sources.date = `the date printed on the first page (“${printed.line.slice(0, 50)}”)`;
  } else {
    // MLA and APA use the date printed on the source. The file's own date is not
    // printed, so it is only offered as a clue (often close to the publication date).
    const made = fileDate(doc.meta.created);
    warnings.push(`No publication date is printed on the first pages of this ${doc.kind}, so the date is left empty (MLA then adds your access date; APA writes “n.d.”).` +
      (made ? ` The file itself was made on ${mlaDate(made)}, so it was probably published around then: if the web page that links to it shows a date or a year, type that in “Published.”` : ' If the web page that links to it shows a date or a year, type that in “Published.”'));
  }

  // Many reports print how they want to be cited. Show it, and use it to complete a
  // title whose first part (a series name) is printed on the cover.
  const suggested = suggestedCitation(allLines);
  if (suggested) {
    if (fields.title) {
      const full = fullTitleFrom(suggested, fields.title, firstPage.join(' '));
      if (full) { fields.title = full; sources.title += ', completed from the document’s suggested citation'; }
    }
    warnings.unshift(`This document suggests citing it as: “${suggested}” Compare it with your citation (author, full title, and date).`);
  }

  if (!fields.title) warnings.push(`No title could be read from this ${doc.kind}. Type it from the document’s first page.`);
  if (!authors.length) warnings.push('No author is printed on the first page. If a person or an organization (such as a government agency) wrote it, enter them as the author.');
  warnings.push(`These details were read from the ${doc.kind} itself. Compare the title, author, and date with its first page.`);
  // Proper nouns for APA's sentence case: capitalized words inside the document's
  // sentences (not in its title-case headings), plus the authors' names.
  const body = allLines.filter(l => l.split(' ').length > 8 && !(fields.title || '').includes(l));
  const COMMON = /^(the|a|an|and|or|but|of|in|on|at|for|to|with|by|from|as|this|that|these|those|it|its|we|our|they|their|he|she|his|her|you|your|i|is|are|was|were|be|not|no|all|some|more|most|new|data|report|table|figure|source|note|notes|page|summary)$/i;
  const hints = [...properNounHints(body), ...authors.flatMap(a => [a.family, a.given, a.name].filter(Boolean).join(' ').split(/\s+/))].filter(w => !COMMON.test(w));
  return { fields, sources, warnings, hints };
}

const SUGGESTED = /^(?:suggested|recommended|preferred)\s+citation\b\s*:?\s*|^(?:please\s+)?cite\s+(?:this\s+\w+\s+)?as\s*:\s*/i;
const AFTER_CITATION = /^(isbn|issn|doi\b|©|copyright|cover (photo|image)|photo|printed|for (more|further)|all rights|disclaimer|design|layout|acknowledge?ments)/i;

function suggestedCitation(lines) {
  const i = lines.findIndex(l => SUGGESTED.test(l));
  if (i < 0) return '';
  let text = lines[i].replace(SUGGESTED, '');
  for (let k = i + 1; k < lines.length && text.length < 400; k++) {
    if (AFTER_CITATION.test(lines[k]) || lines[k].length < 4) break;
    text += ' ' + lines[k];
    if (/[.”"]$/.test(lines[k]) && text.length > 40) break;
  }
  text = text.replace(/\s+([,.;:])/g, '$1').replace(/\s+/g, ' ').trim();
  return text.length >= 20 ? text : '';
}

// "The State of the World’s Children 2023: For every child, vaccination" contains the
// cover's largest text ("For Every Child, Vaccination"): if the part before it is also
// printed on the cover, it belongs to the title.
function fullTitleFrom(citation, title, cover) {
  const norm = s => s.toLowerCase().replace(/[‘’']/g, "'").replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1');
  const c = norm(citation), t = norm(title).replace(/[.?!]$/, '');
  const at = c.indexOf(t);
  if (at < 2 || c.slice(at - 2, at) !== ': ') return '';
  const before = citation.replace(/\s+([,.;:])/g, '$1').slice(0, at - 2);
  const prefix = before.split(/,\s+/).pop().replace(/^[“"]/, '').trim();
  if (prefix.length < 3 || !norm(cover).replace(/\s/g, '').includes(norm(prefix).replace(/\s/g, ''))) return '';
  return `${prefix}: ${title}`;
}

// Lines in reading order, with text at the same height joined ("BY" + names).
function plainLines(page) {
  const out = [];
  let last = null;
  for (const l of page.lines) {
    if (last && l.y != null && Math.abs(l.y - last.y) < 2) { last.text += ' ' + l.text; continue; }
    last = { y: l.y, text: l.text };
    out.push(last);
  }
  return out.map(l => l.text.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
