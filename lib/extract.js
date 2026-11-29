// Fetches a URL and hands its HTML to lib/page.js. When the link is a DOI, or the
// page declares one, CrossRef (api.crossref.org) overrides the page's data. When a
// site refuses the request, the latest copy in the Internet Archive is read instead
// (and clearly labelled); readers can also send a page from their own browser with
// the "Cite this page" button, which arrives here through extractFromSubmittedPage.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { parseDate } from '../public/format.js';
import { clean, doiFromString, extractFromHtml, properNounHints } from './page.js';
import { fieldsFromDocument } from './document.js';
import { readOffice } from './office.js';
import { knownSite, rewriteUrl, isbnFromInput, bookByIsbn } from './sites.js';
import { dictionaryProperNouns } from './propernouns.js';

export { extractFromHtml };

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const API_UA = 'CitationGenerator/1.0 (citation tool)';
const TIMEOUT_MS = 12000;
const ARCHIVE_TIMEOUT_MS = 8000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 30 * 1024 * 1024; // a PDF or Word file downloaded whole
const DOCUMENT_TIMEOUT_MS = 25000;
const MAX_RANGE_BYTES = 12 * 1024 * 1024; // parts of a larger PDF read on demand
const MAX_REDIRECTS = 8;
const BLOCKED_CODES = new Set(['blocked', 'paywall', 'rate_limited', 'timeout', 'network', 'empty', 'server_error']);

export class ExtractError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/* ------------------------------------------------------------ entry point */

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

export async function extractCitation(input) {
  return withProperNouns(await findCitation(input));
}

// Adds the title's proper nouns (from the dictionary) to the hints for APA sentence case.
async function withProperNouns(result) {
  const found = await dictionaryProperNouns(result.fields.title);
  result.hints = [...new Set([...(result.hints || []), ...found])];
  return result;
}

async function findCitation(input) {
  // An ISBN on its own: look the book up.
  const isbn = isbnFromInput(input);
  if (isbn) return bookByIsbn(isbn, TOOLS);

  let url = normalizeInput(input);
  // Sites with an official data source (videos, books, PubMed, JSTOR…).
  const special = await knownSite(url, TOOLS);
  if (special) return special;
  url = rewriteUrl(url); // e.g. an arXiv PDF → its abstract page, which carries full metadata
  const doiInUrl = doiFromString(safeDecode(url.pathname + url.search));
  const isDoiLink = /(^|\.)doi\.org$/i.test(url.hostname);

  // DOI links: go straight to CrossRef for clean data.
  if (doiInUrl && isDoiLink) {
    try {
      const cr = await crossref(doiInUrl);
      cr.fields.url = `https://doi.org/${cr.fields.doi}`;
      return cr;
    } catch (e) {
      if (e.code !== 'doi_not_found') throw e;
      // Not a CrossRef DOI (e.g. DataCite) — fall back to the landing page.
    }
  }

  let result;
  try {
    const page = await fetchPage(url);
    if (page.document) return await fromDocument(page, url, doiInUrl);
    result = extractFromHtml(page.html, page.url);
    if (!result.fields.title) throw new ExtractError('empty', 'The site sent back a page with no readable content (it may only work in a normal browser).');
    if (isBotTitle(result.fields.title)) throw new ExtractError('blocked', `The site showed a robot check (“${result.fields.title}”) instead of the page, so its details can’t be read automatically.`);
    // The page doesn't name its website: look on the site's home page.
    if (!result.fields.container && result.fields.type !== 'journal' && url.pathname.length > 1) {
      const site = await siteName(page.url);
      if (site) { result.fields.container = site; result.sources.container = 'the website’s home page'; }
    }
  } catch (e) {
    if (!(e instanceof ExtractError)) throw e;
    // Publisher pages often block automated requests; a DOI in the URL still
    // gets authoritative metadata from CrossRef.
    if (doiInUrl) {
      const cr = await crossref(doiInUrl).catch(() => null);
      if (cr) {
        cr.fields.url = url.href;
        cr.warnings.unshift('The page itself couldn’t be read, so the details come from CrossRef, using the DOI in the link.');
        return cr;
      }
    }
    if (!BLOCKED_CODES.has(e.code)) throw e;
    result = await fromArchive(url);
    if (!result) throw e;
  }

  return addCrossref(result, result.fields.doi || doiInUrl);
}

// The reader's own browser sent the page (the "Cite this page" button).
export async function extractFromSubmittedPage(input, html) {
  const url = normalizeInput(input);
  if (typeof html !== 'string' || !html) throw new ExtractError('bad_page', 'No page content was received.');
  const result = extractFromHtml(html, url);
  return withProperNouns(await addCrossref(result, result.fields.doi || doiFromString(safeDecode(url.pathname + url.search))));
}

async function addCrossref(result, doi) {
  if (!doi) return result;
  try {
    mergeCrossref(result, await crossref(doi));
  } catch (e) {
    result.fields.doi = doi;
    result.warnings.push(`Found DOI ${doi}, but the CrossRef lookup failed (${e.message}); using the page’s own details.`);
  }
  return result;
}

// A PDF, Word, or PowerPoint file.
async function fromDocument(page, url, doiInUrl) {
  const doc = page.document;
  const result = fieldsFromDocument(doc, page.url);
  result.fields.url = url.href;
  // A DOI in the link or printed in the file: CrossRef has the publisher's record.
  const doi = doiInUrl || result.fields.doi;
  if (doi) {
    const cr = await crossref(doi).catch(() => null);
    if (cr) {
      cr.fields.url = url.href;
      cr.warnings.unshift(`This is a ${doc.kind}; its details come from CrossRef, using the DOI ${doiInUrl ? 'in the link' : 'printed in the document'}.`);
      return cr;
    }
  }
  delete result.fields.doi;
  // The publisher: the organization whose website the file is on.
  const site = await siteName(page.url);
  if (site) {
    result.fields.publisher = site;
    result.sources.publisher = 'the name of the website the file is on (its home page)';
  }
  if (site) result.hints.push(...site.split(/\s+/));
  return result;
}

// The name of a website, read from its home page: its declared site name, or else the
// home page's own title ("Azerbaijan.az", "Pew Research Center | Numbers, Facts…").
async function siteName(url) {
  try {
    // A page under /en/ (or /fr/, /ru/…) has a home page in that language.
    const lang = url.pathname.match(/^\/([a-z]{2}(?:-[a-z]{2})?)\//i)?.[1];
    const home = await fetchPage(new URL(lang ? `/${lang}/` : '/', url), { timeout: 6000 });
    if (home.document) return '';
    const r = extractFromHtml(home.html, home.url);
    if (isBotTitle(r.fields.title || '')) return '';
    if (r.fields.container || r.fields.publisher) return r.fields.container || r.fields.publisher;
    const title = clean(home.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').split(/\s+[|–—:-]\s+/)[0].trim();
    return title && title.length <= 60 && !isBotTitle(title) && !/^(home|homepage|welcome|index|main page)$/i.test(title) ? title : '';
  } catch {
    return '';
  }
}

// Titles of robot-check and error pages that some sites send instead of the page.
export function isBotTitle(title) {
  const t = title.trim();
  return /^(error|forbidden|403 forbidden|404|404 not found|not found|page not found|too many requests|blocked|you have been blocked|site maintenance|please wait|captcha|security check)$/i.test(t) ||
    /^(just a moment|attention required|access denied|access to this page has been denied|are you (a robot|human)|robot check|human verification|verify to continue|verify you are human|verification required|security verification|client challenge|one more step|checking (your browser|if the site connection is secure)|please enable (cookies|javascript)|cookies must be enabled|enable (javascript|cookies)|javascript is (required|disabled)|request (blocked|rejected|unsuccessful)|pardon our interruption|bot verification)/i.test(t);
}

// What known-site handlers may use (lib/sites.js).
const TOOLS = {
  fetchJson: async (href, { headers = {}, timeout = TIMEOUT_MS } = {}) => {
    const res = await fetch(href, { headers: { 'User-Agent': API_UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new ExtractError(res.status === 404 ? 'not_found' : 'http_error', `HTTP ${res.status} from ${new URL(href).hostname}`, res.status);
    return res.json();
  },
  fetchHtml: async url => {
    const page = await fetchPage(url);
    if (page.document) return null;
    const r = extractFromHtml(page.html, page.url);
    return isBotTitle(r.fields.title || '') ? null : r;
  },
  fetchRawHtml: async url => {
    const page = await fetchPage(url);
    return page.document ? null : page.html;
  },
  crossref: doi => crossref(doi),
  ExtractError,
};

// The latest copy saved by the Internet Archive's Wayback Machine, if any.
async function fromArchive(url) {
  try {
    const lookupUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(url.href)}&output=json&limit=-1&filter=statuscode:200&fl=timestamp,original`;
    const res = await fetch(lookupUrl, { headers: { 'User-Agent': API_UA }, signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS) });
    if (!res.ok) return null;
    const rows = await res.json();
    const [timestamp, original] = rows[rows.length - 1] || [];
    if (!/^\d{14}$/.test(timestamp || '')) return null;
    // "id_" asks for the page exactly as saved, without the archive's toolbar.
    const page = await fetchPage(new URL(`https://web.archive.org/web/${timestamp}id_/${original}`));
    if (page.document) return await fromDocument(page, url, null).catch(() => null);
    const result = extractFromHtml(page.html, url);
    if (!result.fields.title || isBotTitle(result.fields.title)) return null;
    const saved = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`;
    result.warnings.unshift(`This site refuses automated requests, so the details were read from the Internet Archive’s copy saved on ${saved}. Compare them with the article, or use the “Cite this page” button for the live page.`);
    result.sources = Object.fromEntries(Object.entries(result.sources).map(([k, v]) => [k, `${v}, archived copy`]));
    return result;
  } catch {
    return null;
  }
}

export function normalizeInput(input) {
  let s = String(input || '').trim();
  if (!s) throw new ExtractError('bad_url', 'Please paste a URL.');
  const bareDoi = s.match(/^(?:doi:\s*)?(10\.\d{4,9}\/\S+)$/i);
  if (bareDoi) s = `https://doi.org/${bareDoi[1]}`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let url;
  try { url = new URL(s); } catch { throw new ExtractError('bad_url', 'That doesn’t look like a valid URL.'); }
  if (!/^https?:$/.test(url.protocol)) throw new ExtractError('bad_url', 'Only http(s) links can be cited.');
  // Tracking tags added by search engines, chat tools, and social sites aren't part of the address.
  for (const k of [...url.searchParams.keys()]) {
    if (/^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src|_hsenc|_hsmi|mkt_tok|si)$/i.test(k)) url.searchParams.delete(k);
  }
  return url;
}

/* --------------------------------------------------------------- fetching */

// The app is public, so refuse to fetch internal/private network addresses.
function isPrivateIp(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateIp(v6.slice(7));
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
}

async function assertPublicHost(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const blocked = () => new ExtractError('bad_url', 'That address points to a private or local network, which can’t be fetched.');
  if (/^localhost$|\.(localhost|local|internal|lan|home)$/i.test(host)) throw blocked();
  if (isIP(host)) { if (isPrivateIp(host)) throw blocked(); return; }
  let addrs;
  try { addrs = await lookup(host, { all: true }); } catch {
    throw new ExtractError('dns', `Couldn’t find the server “${host}”. Check the URL for typos.`);
  }
  if (addrs.some(a => isPrivateIp(a.address))) throw blocked();
}

async function fetchPage(url, { timeout = TIMEOUT_MS } = {}) {
  let res;
  // The server must answer within `timeout`; a document file then gets longer to download.
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), timeout);
  const signal = ctrl.signal;
  const allowMore = ms => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), ms); };
  const cookies = new Map();
  try {
    // Follow redirects by hand so every hop passes the private-address check.
    // Some sites set a cookie and redirect back; without it they'd loop forever.
    for (let hop = 0; ; hop++) {
      await assertPublicHost(url);
      const headers = {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf;q=0.8,*/*;q=0.7',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      res = await fetch(url, { redirect: 'manual', signal, headers });
      for (const c of res.headers.getSetCookie?.() || []) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
      const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
      if (!next) break;
      if (hop >= MAX_REDIRECTS) throw new ExtractError('http_error', 'The page redirects too many times.');
      url = new URL(next, url);
      if (!/^https?:$/.test(url.protocol)) throw new ExtractError('bad_url', 'The page redirects to a non-web address.');
    }
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      throw new ExtractError('timeout', `The site didn’t respond within ${timeout / 1000} seconds.`);
    }
    const cause = e.cause?.code || '';
    if (cause === 'ENOTFOUND' || cause === 'EAI_AGAIN') {
      throw new ExtractError('dns', `Couldn’t find the server “${url.hostname}”. Check the URL for typos.`);
    }
    throw new ExtractError('network', `Couldn’t connect to ${url.hostname} (${cause || e.message}).`);
  }

  if (!res.ok) throw statusError(res.status);

  const type = (res.headers.get('content-type') || '').toLowerCase();
  const path = url.pathname.toLowerCase();
  const isPdf = /pdf/.test(type) || (/\.pdf$/.test(path) && !/html/.test(type));
  const office = /wordprocessingml|\.docx$/.test(type + ' ' + path) ? 'Word document'
    : /presentationml|\.pptx$/.test(type + ' ' + path) ? 'PowerPoint file' : '';

  if (isPdf || office) allowMore(DOCUMENT_TIMEOUT_MS);
  try {
    if (isPdf) return { url, document: await readPdfResponse(res, url, signal) };
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError' || /timeout|aborted/i.test(e?.message || '')) {
      throw new ExtractError('timeout', `The PDF took longer than ${DOCUMENT_TIMEOUT_MS / 1000} seconds to download. Try again, or fill in the details by hand.`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (office) {
    const buf = await readLimited(res, MAX_FILE_BYTES);
    if (buf.subarray(0, 2).toString('latin1') !== 'PK') throw new ExtractError('not_html', `This link was supposed to be a ${office}, but the file couldn’t be opened.`);
    return { url, document: readOffice(buf, office) };
  }
  if (/^(image|audio|video)\//.test(type) || /\.(jpe?g|png|gif|webp|svg|tiff?|mp3|wav|m4a|mp4|mov|webm)$/.test(path)) {
    const what = type.startsWith('image') || /\.(jpe?g|png|gif|webp|svg|tiff?)$/.test(path) ? 'an image file' : type.startsWith('audio') ? 'an audio file' : 'a video file';
    res.body?.cancel().catch(() => {});
    throw new ExtractError('not_document', `This link is ${what}, which has no title, creator, or date inside it to read. Paste the link of the page where it appears (for example the museum, news, or Wikimedia Commons page), or fill in the details by hand.`);
  }
  if (/\.(docx?|pptx?|xlsx?)$/.test(path) || /msword|ms-powerpoint|ms-excel|spreadsheetml/.test(type)) {
    res.body?.cancel().catch(() => {});
    throw new ExtractError('not_document', 'This is an older Office file or a spreadsheet, which this site can’t read. Fill in the details by hand from the document.');
  }
  if (type && !/html|xml|text\/plain/.test(type)) {
    res.body?.cancel().catch(() => {});
    throw new ExtractError('not_html', `This link returns ${type.split(';')[0]}, not a web page or document this site can read. Fill in the details by hand.`);
  }

  const raw = await readLimited(res);
  // Some servers label PDFs as plain files or web pages.
  if (raw.subarray(0, 5).toString('latin1') === '%PDF-') {
    const { readPdf } = await import('./pdf.js');
    return { url, document: await readPdf({ data: new Uint8Array(raw) }) };
  }
  const html = decodeBody(raw, type);
  if (html.trim().length < 200) {
    throw new ExtractError('empty', 'The site sent back an empty page instead of the article (this usually means it blocks automated requests).');
  }
  if (isBotWall(html)) {
    throw new ExtractError('blocked', 'The site answered with a bot check / CAPTCHA page instead of the article, so its metadata can’t be read automatically.');
  }
  return { html, url };
}

function statusError(status) {
  const msg = {
    401: 'The page requires a login (HTTP 401).',
    402: 'The page is behind a paywall (HTTP 402).',
    403: 'The site refused access (HTTP 403). It may block automated requests, or the page may be behind a paywall or login.',
    404: 'Page not found (HTTP 404). Check that the URL is correct.',
    410: 'This page has been removed (HTTP 410).',
    429: 'The site is rate-limiting requests (HTTP 429). Try again in a minute.',
    451: 'The page is unavailable for legal reasons (HTTP 451).',
  }[status];
  const code = { 401: 'blocked', 402: 'paywall', 403: 'blocked', 404: 'not_found', 410: 'not_found', 429: 'rate_limited', 451: 'blocked' }[status];
  if (msg) return new ExtractError(code, msg, status);
  if (status >= 500) return new ExtractError('server_error', `The site had a server error (HTTP ${status}). Try again later.`, status);
  return new ExtractError('http_error', `The site returned HTTP ${status}.`, status);
}

async function readLimited(res, limit = MAX_BYTES, { strict = false } = {}) {
  const chunks = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
    if (total >= limit) {
      await reader.cancel();
      if (strict) throw new ExtractError('too_large', 'This file is too large to read here.');
      break;
    }
  }
  return Buffer.concat(chunks);
}

// A PDF: small ones are downloaded whole; for large ones on servers that allow it,
// PDF.js asks for only the byte ranges it needs (the index and the first pages).
async function readPdfResponse(res, url, signal) {
  const { readPdf } = await import('./pdf.js');
  const length = Number(res.headers.get('content-length')) || 0;
  const ranges = /bytes/i.test(res.headers.get('accept-ranges') || '');
  try {
    if (length > MAX_FILE_BYTES || (length > MAX_BYTES && ranges)) {
      if (!ranges) throw new ExtractError('too_large', `This PDF is ${Math.round(length / 1048576)} MB, too large to download here. Fill in the details by hand from its first page.`);
      res.body?.cancel().catch(() => {});
      let fetched = 0;
      return await readPdf({
        length,
        fetchRange: async (begin, end) => {
          if ((fetched += end - begin) > MAX_RANGE_BYTES) throw new Error('read limit');
          const r = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': BROWSER_UA, Range: `bytes=${begin}-${end - 1}` } });
          if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
          return new Uint8Array(await r.arrayBuffer());
        },
      });
    }
    const data = await readLimited(res, MAX_FILE_BYTES, { strict: true });
    if (data.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) {
      throw new ExtractError('not_html', 'This link was supposed to be a PDF, but the server sent something else (it may require a login).');
    }
    return await readPdf({ data: new Uint8Array(data) });
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    if (signal.aborted) throw e;
    throw new ExtractError('bad_pdf', `This PDF couldn’t be read (${e.message}). It may be damaged, password-protected, or a scan without text. Fill in the details by hand from its first page.`);
  }
}

function decodeBody(buf, contentType) {
  let charset = contentType.match(/charset=["']?([\w-]+)/i)?.[1];
  if (!charset) {
    const sniff = buf.subarray(0, 4096).toString('latin1');
    charset = sniff.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  }
  try { return new TextDecoder(charset || 'utf-8').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}

function isBotWall(html) {
  if (html.length > 150000) return false;
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  return /just a moment|attention required|are you a (robot|human)|robot or human|robot check|security check|access denied|verify you are human|verify to continue|human verification|client challenge|cookies must be enabled|pardon our interruption|request blocked|one more step/i.test(title) ||
    /_Incapsula_Resource|captcha-delivery\.com|cf-chl-|px-captcha|enable javascript and cookies to continue/i.test(html);
}

/* --------------------------------------------------------------- CrossRef */

async function crossref(doi) {
  let res;
  try {
    res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      headers: { 'User-Agent': API_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new ExtractError('crossref_error', `couldn’t reach CrossRef: ${e.cause?.code || e.message}`);
  }
  if (res.status === 404) throw new ExtractError('doi_not_found', `DOI ${doi} isn’t registered with CrossRef`);
  if (!res.ok) throw new ExtractError('crossref_error', `CrossRef returned HTTP ${res.status}`);
  const w = (await res.json()).message;

  const fields = {};
  const warnings = [];
  let title = clean(w.title?.[0]);
  const subtitle = clean(w.subtitle?.[0]);
  if (subtitle && !title.toLowerCase().includes(subtitle.toLowerCase())) title += `: ${subtitle}`;
  if (title) fields.title = title;
  fields.authors = (w.author || [])
    .map(a => (a.family ? { family: clean(a.family), given: clean(a.given || ''), suffix: clean(a.suffix || '') } : a.name ? { name: clean(a.name) } : null))
    .filter(Boolean);
  const dp = w.issued?.['date-parts']?.[0];
  if (dp?.[0]) fields.date = parseDate({ year: dp[0], month: dp[1], day: dp[2] });
  const container = clean(w['container-title']?.[0]);
  if (container) fields.container = container;
  if (w.publisher) fields.publisher = clean(w.publisher);
  if (w.volume) fields.volume = clean(w.volume);
  if (w.issue) fields.issue = clean(w.issue);
  if (w.page) fields.pages = clean(w.page);
  if (w['article-number']) fields.articleNumber = clean(w['article-number']);
  fields.doi = w.DOI || doi;
  fields.type = { 'journal-article': 'journal', book: 'book', monograph: 'book', 'edited-book': 'book', 'reference-book': 'book', report: 'report', 'report-series': 'report' }[w.type] || 'webpage';
  if (fields.type === 'book' || fields.type === 'report') {
    delete fields.container;
    if (fields.type === 'book') fields.location = clean(w['publisher-location'] || '') || undefined;
  } else if (w.type !== 'journal-article') {
    warnings.push(`CrossRef lists this as “${w.type}”. This app formats journal articles, web pages, news/blog articles and wiki entries — check the result against the style guide.`);
  }

  const sources = {};
  for (const k of Object.keys(fields)) if (k !== 'type') sources[k] = 'CrossRef';
  const hints = properNounHints([clean(w.abstract || '')]);
  for (const a of fields.authors) for (const part of [a.family, a.given, a.name]) if (part) hints.push(...part.split(/\s+/));
  return { fields, sources, warnings, hints };
}

function mergeCrossref(result, cr) {
  // Journal articles: CrossRef is the authoritative record. Anything else with a
  // DOI (a magazine piece, a preprint): the page knows itself better, so CrossRef
  // only fills gaps.
  const isJournal = cr.fields.type === 'journal';
  for (const [k, v] of Object.entries(cr.fields)) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (k === 'type' && !isJournal) continue;
    const present = result.fields[k];
    if (!isJournal && present && (!Array.isArray(present) || present.length)) continue;
    result.fields[k] = v;
    if (cr.sources[k]) result.sources[k] = cr.sources[k];
  }
  if (isJournal) { delete result.fields.updated; delete result.sources.updated; }
  result.warnings.push(...(isJournal || !result.fields.title ? cr.warnings : []));
  result.hints = [...new Set([...result.hints, ...cr.hints])];
}
