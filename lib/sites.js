// Sites whose details come from an official data source instead of the page:
//   videos — YouTube and Vimeo oEmbed (the sites' own embed data), TED talk pages;
//   books  — Open Library and Google Books, by ISBN or from their pages and Amazon's;
//   articles — PubMed and PubMed Central (NCBI E-utilities), JSTOR, with CrossRef.
// `tools` comes from extract.js: { fetchJson, fetchHtml, crossref, ExtractError }.
import { clean, parseAuthors } from './page.js';
import { parseDate } from '../public/format.js';

const host = url => url.hostname.replace(/^(www|m|mobile)\./, '').toLowerCase();

/* -------------------------------------------------------------- URL fixes */

// Links whose readable page is elsewhere: a PDF's abstract or landing page.
export function rewriteUrl(url) {
  const h = host(url), p = url.pathname;
  let m;
  if (h === 'arxiv.org' && (m = p.match(/^\/pdf\/(.+?)(?:\.pdf)?$/))) return new URL(`https://arxiv.org/abs/${m[1]}`);
  if (h === 'nber.org' && (m = p.match(/\/working_papers\/(w\d+)\/\1\.pdf$/))) return new URL(`https://www.nber.org/papers/${m[1]}`);
  if (/^(biorxiv|medrxiv)\.org$/.test(h) && /\.full\.pdf$/.test(p)) return new URL(url.href.replace(/\.full\.pdf(\+html)?$/, ''));
  return url;
}

/* ------------------------------------------------------------------ ISBNs */

function validIsbn(d) {
  if (/^\d{9}[\dX]$/.test(d)) {
    const sum = [...d].reduce((s, c, i) => s + (c === 'X' ? 10 : +c) * (10 - i), 0);
    return sum % 11 === 0;
  }
  if (/^97[89]\d{10}$/.test(d)) {
    const sum = [...d].reduce((s, c, i) => s + +c * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0;
  }
  return false;
}

// "9780060935467", "ISBN 978-0-06-093546-7", "0-06-093546-4"
export function isbnFromInput(input) {
  const m = String(input || '').trim().match(/^(?:isbn(?:-1[03])?\s*:?\s*)?([\dX][\d\s-]{8,15}[\dX])$/i);
  if (!m) return null;
  const d = m[1].replace(/[\s-]/g, '').toUpperCase();
  return validIsbn(d) ? d : null;
}

/* ------------------------------------------------------------------ books */

const yearOf = s => { const m = String(s || '').match(/\b(1[5-9]\d{2}|20\d{2})\b/); return m ? { year: +m[1] } : null; };
const personList = names => names.map(n => parseAuthors(n, { person: true })[0] || { name: clean(n) });

const openLibraryIsbn = (isbn, tools) => tools.fetchJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`).then(j => j[`ISBN:${isbn}`] || null).catch(() => null);

// The work record behind an edition (Open Library's search index).
const openLibraryWork = (isbn, tools) => tools.fetchJson(`https://openlibrary.org/search.json?isbn=${isbn}&fields=title,subtitle&limit=1`).then(j => j?.docs?.[0] || null).catch(() => null);
const sameTitle = (a, b) => clean(a || '').toLowerCase() === clean(b || '').toLowerCase();

export async function bookByIsbn(isbn, tools, url) {
  const [edition, work] = await Promise.all([openLibraryIsbn(isbn, tools), openLibraryWork(isbn, tools)]);
  if (!edition) {
    throw new tools.ExtractError('not_found', `No book with ISBN ${isbn} was found in Open Library’s catalog. Check the number, or fill in the details by hand from the book’s title page.`);
  }
  // An edition record sometimes leaves out the subtitle (ISBN 9781594205071 is just “Behave”);
  // the work record with the same title has it. Both MLA and APA give the full title.
  const ol = !edition.subtitle && work?.subtitle && sameTitle(work.title, edition.title) ? { ...edition, subtitle: work.subtitle } : edition;
  return book({ ol, isbn, url });
}

function book({ ol, gb, isbn, url }) {
  const fields = { type: 'book', authors: [], url: url?.href };
  const sources = {};
  const warnings = [];
  const OL = 'Open Library (the Internet Archive’s library catalog)', GB = 'Google Books';
  const title = ol?.title ? [ol.title, ol.subtitle] : gb?.title ? [gb.title, gb.subtitle] : null;
  if (title) {
    // Catalog titles can end in a space or a cataloger's " :" or " /" before the subtitle.
    fields.title = title.filter(Boolean).map(t => clean(t).replace(/\s*[:;/]$/, '')).join(': ');
    sources.title = ol?.title ? OL : GB;
  }
  const names = ol?.authors?.length ? ol.authors.map(a => a.name) : gb?.authors || [];
  if (names.length) { fields.authors = personList(names); sources.authors = ol?.authors?.length ? OL : GB; }
  const publisher = ol?.publishers?.[0]?.name || gb?.publisher;
  if (publisher) { fields.publisher = clean(publisher); sources.publisher = ol?.publishers?.length ? OL : GB; }
  const olYear = yearOf(ol?.publish_date), gbYear = yearOf(gb?.publishedDate);
  if (olYear || gbYear) { fields.date = olYear || gbYear; sources.date = olYear ? OL : GB; }
  if (olYear && gbYear && olYear.year !== gbYear.year) {
    warnings.push(`Open Library gives ${olYear.year} and Google Books gives ${gbYear.year} as the year. Use the year on the copyright page of the edition you read.`);
  }
  if (isbn) warnings.push(`Book details for ISBN ${isbn} come from library catalog records. Check them against the book’s title page, and use the year on its copyright page.`);
  else warnings.push('Book details come from a library catalog record. Check them against the title page of the edition you read, and use the year on its copyright page.');
  // Proper nouns for APA's sentence case: the authors' names (the title alone can't tell).
  return { fields, sources, warnings, hints: nameHints(fields.authors) };
}

const nameHints = authors => (authors || []).flatMap(a => [a.family, a.given, a.name].filter(Boolean).join(' ').split(/\s+/)).filter(w => /^\p{Lu}/u.test(w));

// A Google Books page: its "About this edition" table (title, author, publisher and
// year, ISBN). Open Library adds the city of publication when it has the same ISBN.
async function googleBook(url, tools) {
  const html = await tools.fetchRawHtml(url).catch(() => null);
  if (!html) return null;
  const row = label => {
    const m = html.match(new RegExp(`<td class="metadata_label">\\s*(?:<[^>]+>\\s*)*${label}\\s*(?:<[^>]+>\\s*)*</td>\\s*<td class="metadata_value">([\\s\\S]*?)</td>`));
    return m ? clean(m[1].replace(/<[^>]+>/g, ' ')) : '';
  };
  const title = row('Title'), authors = row('Authors?'), pub = row('Publisher'), isbns = row('ISBN');
  if (!title) return null;
  const isbn = (isbns.match(/97[89]\d{10}|\d{9}[\dX]/g) || []).find(validIsbn);
  const pm = pub.match(/^(.*?),\s*(?:\w+\.? \d{1,2}, )?(\d{4})$/);
  const gb = { title, authors: authors ? authors.split(/,\s*(?=\p{Lu})/u) : [], publisher: pm ? pm[1] : pub, publishedDate: pm ? pm[2] : '' };
  const ol = isbn ? await openLibraryIsbn(isbn, tools) : null;
  const result = book({ gb, ol: ol ? { publish_places: ol.publish_places } : null, isbn, url });
  for (const k of Object.keys(result.sources)) if (result.sources[k] === 'Google Books') result.sources[k] = 'Google Books (the “About this edition” details)';
  return result;
}

async function openLibrary(path, tools, url) {
  const m = path.match(/^\/(works|books)\/(OL\d+[WM])/);
  if (!m) return null;
  const rec = await tools.fetchJson(`https://openlibrary.org/${m[1]}/${m[2]}.json`).catch(() => null);
  if (!rec) return null;
  const isbn = [...(rec.isbn_13 || []), ...(rec.isbn_10 || [])].find(i => validIsbn(i));
  if (isbn) return bookByIsbn(isbn, tools, url);
  const authorKeys = (rec.authors || []).map(a => a.author?.key || a.key).filter(Boolean).slice(0, 10);
  const names = (await Promise.all(authorKeys.map(k => tools.fetchJson(`https://openlibrary.org${k}.json`).then(a => a.name).catch(() => null)))).filter(Boolean);
  const result = book({
    ol: { title: rec.title, subtitle: rec.subtitle, authors: names.map(name => ({ name })), publishers: (rec.publishers || []).map(name => ({ name })), publish_places: (rec.publish_places || []).map(name => ({ name })), publish_date: rec.publish_date },
    url,
  });
  if (m[1] === 'works') result.warnings.unshift('This Open Library page covers every edition of the book. Add the publisher and year of the edition you read (from its title and copyright pages).');
  return result;
}

/* ----------------------------------------------------------------- videos */

function youtubeId(url) {
  const h = host(url);
  if (h === 'youtu.be') return url.pathname.slice(1).split('/')[0] || null;
  if (h === 'youtube.com' || h === 'music.youtube.com') {
    if (url.searchParams.get('v')) return url.searchParams.get('v');
    const m = url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/);
    return m ? m[1] : null;
  }
  return null;
}

async function youtube(id, tools) {
  const watch = `https://www.youtube.com/watch?v=${id}`;
  const [o, page] = await Promise.all([
    tools.fetchJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`).catch(() => null),
    tools.fetchHtml(new URL(watch)).catch(() => null),
  ]);
  if (!o && !page) return null;
  const fields = { type: 'video', authors: [], container: 'YouTube', url: watch };
  const sources = { container: 'the video’s address' };
  fields.title = clean(o?.title || page?.fields.title || '');
  sources.title = o?.title ? 'YouTube’s embed data' : 'the video page';
  if (o?.author_name) { fields.uploader = clean(o.author_name); sources.uploader = 'YouTube’s embed data (the channel)'; }
  if (page?.fields.date) { fields.date = page.fields.date; sources.date = 'the video page (its upload date)'; }
  const warnings = [];
  if (!fields.date) warnings.push('The upload date couldn’t be read. Copy it from below the video.');
  warnings.push('MLA copies the video’s title exactly as YouTube shows it, starts with the title, and names the channel after “uploaded by”; if a person clearly made the video, you may put them in Authors. APA uses the channel as the author.');
  return { fields, sources, warnings, hints: nameHints([{ name: fields.uploader || '' }]) };
}

async function vimeo(url, tools) {
  const o = await tools.fetchJson(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url.href)}`).catch(() => null);
  if (!o?.title) return null;
  const fields = { type: 'video', authors: [], container: 'Vimeo', url: url.href, title: clean(o.title) };
  const sources = { title: 'Vimeo’s embed data', container: 'the video’s address' };
  if (o.author_name) { fields.uploader = clean(o.author_name); sources.uploader = 'Vimeo’s embed data (the account)'; }
  const d = parseDate(String(o.upload_date || '').slice(0, 10));
  if (d) { fields.date = d; sources.date = 'Vimeo’s embed data (upload date)'; }
  return { fields, sources, warnings: d ? [] : ['The upload date couldn’t be read. Copy it from the video page.'], hints: nameHints([{ name: fields.uploader || '' }]) };
}

// A talk on TED's own site: the speaker is the author, TED Conferences the publisher (APA 7).
async function ted(url, tools) {
  const page = await tools.fetchHtml(url).catch(() => null);
  if (!page?.fields.title) return null;
  const fields = { ...page.fields, type: 'video', container: 'TED', publisher: 'TED Conferences', uploader: undefined };
  const sources = { ...page.sources, container: 'the video’s address', publisher: 'APA’s TED Talk reference format' };
  const warnings = [...page.warnings];
  if (!fields.date) warnings.push('The date of the talk couldn’t be read. Use the month and year shown on the talk’s page.');
  return { fields, sources, warnings, hints: page.hints };
}

/* --------------------------------------------------------------- articles */

async function pubmed(pmid, tools, url) {
  const j = await tools.fetchJson(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${pmid}&retmode=json`).catch(() => null);
  const r = j?.result?.[pmid];
  if (!r) return null;
  const doi = (r.articleids || []).find(a => a.idtype === 'doi')?.value;
  if (doi) {
    const cr = await tools.crossref(doi).catch(() => null);
    if (cr) { cr.warnings.unshift('Details come from CrossRef, using the DOI that PubMed lists for this article.'); return cr; }
  }
  // No DOI: PubMed's own record (it gives initials, not first names).
  const fields = {
    type: 'journal', title: clean(r.title).replace(/\.$/, ''), container: clean(r.fulljournalname || r.source),
    authors: (r.authors || []).filter(a => a.authtype === 'Author').map(a => { const [family, ini = ''] = a.name.split(/ (?=[A-Z]+$)/); return { family, given: ini.split('').map(c => c + '.').join(' ') }; }),
    date: parseDate(r.sortpubdate?.slice(0, 10).replace(/\//g, '-')) || yearOf(r.pubdate),
    volume: r.volume || undefined, issue: r.issue || undefined, pages: r.pages || undefined, url: url.href,
  };
  const sources = Object.fromEntries(Object.keys(fields).filter(k => k !== 'type').map(k => [k, 'PubMed']));
  return { fields, sources, warnings: ['Details come from PubMed, which gives authors’ initials only. MLA uses full first names: check them on the article.'], hints: [] };
}

async function pmc(pmcid, tools, url) {
  const j = await tools.fetchJson(`https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/v1.0/?ids=${pmcid}&format=json&tool=citation-generator`).catch(() => null);
  const rec = j?.records?.[0];
  if (rec?.doi) {
    const cr = await tools.crossref(rec.doi).catch(() => null);
    if (cr) { cr.warnings.unshift('Details come from CrossRef, using the DOI that PubMed Central lists for this article.'); return cr; }
  }
  return rec?.pmid ? pubmed(rec.pmid, tools, url) : null;
}

/* ------------------------------------------------------------------- main */

const SOCIAL = { 'x.com': 'X (Twitter)', 'twitter.com': 'X (Twitter)', 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'tiktok.com': 'TikTok', 'threads.net': 'Threads', 'threads.com': 'Threads', 'linkedin.com': 'LinkedIn', 'reddit.com': 'Reddit', 'old.reddit.com': 'Reddit' };

export async function knownSite(url, tools) {
  const h = host(url), p = url.pathname;
  let m;

  // Social networks refuse requests from other websites (X answers "not found").
  if (SOCIAL[h] && p.length > 1) {
    throw new tools.ExtractError('social', `${SOCIAL[h]} doesn’t let other websites read its posts, so this one can’t be filled in automatically. Fill in the details below by hand: the account’s name as the author, the post’s text (or its first words) as the title, the date it was posted, and ${SOCIAL[h].replace(/ \(.*\)/, '')} as the website name.`);
  }

  const yt = youtubeId(url);
  if (yt) return youtube(yt, tools);
  if (h === 'vimeo.com' && /^\/\d+/.test(p)) return vimeo(url, tools);
  if (h === 'ted.com' && /^\/talks\/[\w-]+/.test(p)) return ted(url, tools);

  if (/^books\.google\./.test(h) || h === 'google.com' && p.startsWith('/books')) {
    const id = url.searchParams.get('id') || p.match(/\/books\/edition\/[^/]*\/([\w-]{8,})/)?.[1];
    if (id) return googleBook(new URL(`https://books.google.com/books?id=${encodeURIComponent(id)}`), tools);
  }
  if (/(^|\.)amazon\.[a-z.]+$/.test(h) && (m = p.match(/\/(?:dp|gp\/product|exec\/obidos\/ASIN|product)\/([\dX]{10})(?:[/?]|$)/i)) && validIsbn(m[1].toUpperCase())) {
    return bookByIsbn(m[1].toUpperCase(), tools, url);
  }
  if (h === 'openlibrary.org') {
    if ((m = p.match(/^\/isbn\/([\dX]{10,13})/i)) && validIsbn(m[1].toUpperCase())) return bookByIsbn(m[1].toUpperCase(), tools, url);
    return openLibrary(p, tools, url);
  }

  if (h === 'pubmed.ncbi.nlm.nih.gov' && (m = p.match(/^\/(\d+)\/?$/))) return pubmed(m[1], tools, url);
  if (h === 'ncbi.nlm.nih.gov' && (m = p.match(/^\/pubmed\/(\d+)/))) return pubmed(m[1], tools, url);
  if ((m = url.href.match(/\b(PMC\d+)\b/)) && /(^|\.)ncbi\.nlm\.nih\.gov$|europepmc\.org$/.test(h)) return pmc(m[1], tools, url);

  if (h === 'jstor.org' && (m = p.match(/^\/stable\/(?:pdf\/)?(\d+)(?:\.pdf)?\/?$/))) {
    const cr = await tools.crossref(`10.2307/${m[1]}`).catch(() => null);
    if (cr) { cr.fields.url = `https://www.jstor.org/stable/${m[1]}`; return cr; }
  }
  return null;
}
