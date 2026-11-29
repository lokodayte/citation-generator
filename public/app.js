import {
  STYLES, styleFamily, TYPES, parseDate, dateToInput, todayDate, parseAuthorLine, authorToLine,
  convertTitle, formatCitation, styleNotes, toHTML, toText, toClipboardHTML,
} from './format.js';
import { VERSION } from './version.js';

const $ = sel => document.querySelector(sel);
const form = $('#fields');
const f = name => form.elements[name];

const state = {
  style: 'mla8',
  sources: {},
  warnings: [],
  hints: [],
  rawTitle: '',
  // Titles are kept per style family (MLA title case / APA sentence case).
  titles: { mla: '', apa: '' },
  recased: { mla: false, apa: false }, // casing was changed automatically
  edited: { mla: false, apa: false },  // user has edited this family's title
};

for (const [value, label] of Object.entries(TYPES)) f('type').add(new Option(label, value));

/* ------------------------------------------------------------- lookup */

$('#lookup').addEventListener('submit', async e => {
  e.preventDefault();
  const url = $('#url').value.trim();
  if (url) lookUp(url, fetch(`/api/extract?url=${encodeURIComponent(url)}`));
});

async function lookUp(url, request) {
  const btn = $('#go');
  btn.disabled = true;
  btn.textContent = 'Reading the page…';
  hideError();
  try {
    const res = await request;
    let data;
    try { data = await res.json(); } catch { throw new Error(`The citation service had a problem (HTTP ${res.status}). Try again in a moment.`); }
    // The site was updated after this page was opened: its form may not know the new details.
    if ((data.version && data.version !== VERSION) || (data.fields?.type && !TYPES[data.fields.type])) showOutdated();
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { code: data.code });
    load(data);
  } catch (err) {
    showError(err.message === 'Failed to fetch' ? 'Couldn’t reach the citation service. Check your internet connection and try again.' : err.message, err.code);
    load({ fields: { type: 'webpage', url, authors: [] }, sources: {}, warnings: [], hints: [] });
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate';
  }
}

/* -------------------------------------------- the "Cite this page" button */

// Runs on the article, in the reader's browser: collects the page's metadata and
// the start of its text, and opens this site with them in the URL's #fragment
// (fragments are not sent to any server by the browser).
const collectPage = `(function(){
var d=document,o=[],n=0;
d.querySelectorAll('title,meta,link[rel~=canonical],script[type="application/ld+json"]').forEach(function(e){
if(e.closest('svg'))return;var h=e.outerHTML;if(h.length<120000&&n<400000){o.push(h);n+=h.length}});
var b=d.body.cloneNode(true);
b.querySelectorAll('script,style,svg,img,picture,video,audio,iframe,noscript,form,canvas,link,meta,[hidden]').forEach(function(e){e.remove()});
b.querySelectorAll('*').forEach(function(e){Array.from(e.attributes).forEach(function(a){
if(!/^(class|id|itemprop|rel|href|datetime|pubdate|data-testid|data-component)$/.test(a.name))e.removeAttribute(a.name)})});
var p=encodeURIComponent(JSON.stringify({u:location.href,h:'<html><head>'+o.join('')+'</head><body>'+b.innerHTML.slice(0,150000)+'</body></html>'}));
var a='APP/#page='+p;if(!window.open(a))location.href=a})()`;
$('#bookmarklet').href = 'javascript:' + encodeURI(collectPage.replace(/\n/g, '').replace('APP', location.origin));
$('#bookmarklet').addEventListener('click', e => {
  e.preventDefault();
  $('#button-help').open = true;
  alert('Drag this button onto your bookmarks bar, then click it while you’re on an article.');
});

function readSentPage() {
  if (!location.hash.startsWith('#page=')) return;
  let sent;
  try { sent = JSON.parse(decodeURIComponent(location.hash.slice(6))); } catch { return; }
  history.replaceState(null, '', location.pathname);
  $('#url').value = sent.u;
  lookUp(sent.u, fetch('/api/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: sent.u, html: sent.h }),
  }));
}

$('#manual').addEventListener('click', () => {
  hideError();
  load({ fields: { type: 'webpage', url: $('#url').value.trim(), authors: [] }, sources: {}, warnings: [], hints: [] });
  f('title').focus();
});

const BLOCKED = new Set(['blocked', 'paywall', 'rate_limited', 'timeout', 'network', 'empty', 'server_error']);

function showError(msg, code) {
  const el = $('#error');
  el.innerHTML = '';
  const strong = document.createElement('strong');
  strong.textContent = 'Couldn’t read that page.';
  el.append(strong, msg);
  if (BLOCKED.has(code)) {
    el.append(' Open the article yourself and use the “Cite this page” button, or fill in the details below.');
    $('#button-help').open = true;
  } else {
    el.append(' You can still fill in the citation by hand below.');
  }
  el.hidden = false;
}
function hideError() { $('#error').hidden = true; }

function showOutdated() {
  const el = $('#outdated');
  el.hidden = false;
  el.scrollIntoView({ block: 'nearest' });
}
$('#reload').addEventListener('click', () => location.reload());

function load({ fields, sources, warnings, hints }) {
  state.sources = sources || {};
  state.warnings = warnings || [];
  state.hints = hints || [];
  state.rawTitle = fields.title || '';
  for (const fam of ['mla', 'apa']) {
    // MLA copies a video's title exactly as the site shows it (MLA Style Center).
    const t = fields.type === 'video' && fam === 'mla' ? { text: state.rawTitle, changed: false } : convertTitle(state.rawTitle, fam, state.hints);
    state.titles[fam] = t.text;
    state.recased[fam] = t.changed;
    state.edited[fam] = false;
  }
  f('type').value = fields.type || 'webpage';
  f('authors').value = (fields.authors || []).map(authorToLine).join('\n');
  f('container').value = fields.container || '';
  f('publisher').value = fields.publisher || '';
  f('uploader').value = fields.uploader || '';
  f('location').value = fields.location || '';
  f('date').value = dateToInput(parseDate(fields.date));
  f('updated').value = dateToInput(parseDate(fields.updated));
  f('volume').value = fields.volume || '';
  f('issue').value = fields.issue || '';
  f('pages').value = fields.pages || '';
  f('doi').value = fields.doi || '';
  f('url').value = fields.url || '';
  f('permalink').value = fields.permalink || '';
  if (!f('accessed').value) f('accessed').value = dateToInput(todayDate());
  state.articleNumber = fields.articleNumber || '';
  f('title').value = state.titles[styleFamily(state.style)];

  for (const el of document.querySelectorAll('[data-src]')) {
    const key = el.dataset.src;
    const src = state.sources[key];
    const has = key === 'authors' ? (fields.authors || []).length : fields[key];
    el.textContent = src ? `from ${src}` : has ? '' : 'not found';
    el.title = el.textContent;
    el.classList.toggle('missing', !src && !has);
  }
  $('#result').hidden = false;
  render();
}

/* ------------------------------------------------------------- render */

function readForm() {
  const doi = f('doi').value.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '');
  return {
    type: f('type').value,
    authors: f('authors').value.split('\n').map(parseAuthorLine).filter(Boolean),
    title: state.titles[styleFamily(state.style)].trim(),
    container: f('container').value.trim(),
    publisher: f('publisher').value.trim(),
    uploader: f('uploader').value.trim(),
    location: f('location').value.trim(),
    date: parseDate(f('date').value),
    updated: parseDate(f('updated').value),
    volume: f('volume').value.trim(),
    issue: f('issue').value.trim(),
    pages: f('pages').value.trim(),
    articleNumber: state.articleNumber,
    doi,
    url: f('url').value.trim(),
    permalink: f('permalink').value.trim(),
    accessed: parseDate(f('accessed').value),
    includeAccessed: f('includeAccessed').checked,
    includeRetrieved: f('includeRetrieved').checked,
  };
}

function render() {
  const d = readForm();
  const style = state.style;
  const fam = styleFamily(style);

  // Show only the fields that matter for this style and source type.
  for (const el of form.querySelectorAll('[data-show]')) {
    el.hidden = !el.dataset.show.split(';').some(rule => {
      const [s, types] = rule.split(':');
      return (s === '*' || s === style || s === fam) && (types === '*' || types.split(',').includes(d.type));
    });
  }
  $('#container-label').textContent = { journal: 'Journal name', article: 'Newspaper / magazine name', blog: 'Blog name', wiki: 'Wiki name', webpage: 'Website name', video: 'Video site (YouTube, Vimeo, TED…)' }[d.type] || 'Website name';
  $('#date-label').textContent = d.type === 'book' ? 'Year published' : d.type === 'video' ? 'Uploaded' : 'Published';
  $('#publisher-help').textContent = d.type === 'book' ? 'From the title page (MLA drops words like “Inc.”).'
    : d.type === 'report' ? 'The organization that published it.'
    : d.type === 'video' ? 'APA: only for a TED Talk on TED’s site (TED Conferences).'
    : 'MLA omits it when it matches the website name.';
  $('#title-label').textContent = fam === 'apa' ? 'Title (sentence case)' : 'Title (title case)';
  $('#out-label').textContent = `${STYLES[style].name} — ${fam === 'apa' ? 'reference list entry' : 'Works Cited entry'}`;
  $('#accessed-label').textContent = fam === 'apa' ? 'Retrieved' : 'Accessed (used only if there’s no date)';

  const dateRaw = f('date').value.trim();
  $('#date-help').textContent = dateRaw && !d.date ? 'Couldn’t read this date — use YYYY-MM-DD, YYYY-MM or YYYY.' : '';
  $('#date-help').className = 'help' + (dateRaw && !d.date ? ' bad' : '');
  const accRaw = f('accessed').value.trim();
  const updRaw = f('updated').value.trim();
  $('#updated-help').textContent = updRaw && !d.updated ? 'Couldn’t read this date.' : '';
  $('#updated-help').className = 'help' + (updRaw && !d.updated ? ' bad' : '');
  const open = $('#open-page');
  open.hidden = !/^https?:\/\//i.test(d.url);
  if (!open.hidden) open.href = d.url;
  $('#accessed-help').textContent = accRaw && !d.accessed ? 'Couldn’t read this date.' : '';
  $('#accessed-help').className = 'help' + (accRaw && !d.accessed ? ' bad' : '');

  const titleHelp = state.recased[fam] && !state.edited[fam]
    ? (fam === 'apa'
      ? 'Converted to sentence case automatically — make sure proper nouns are still capitalized.'
      : 'Converted to title case automatically — check it.')
    : '';
  $('#title-help').textContent = titleHelp;

  const segs = formatCitation(d, style);
  $('#citation').innerHTML = toHTML(segs);
  $('#copied').textContent = '';

  const notes = [...state.warnings, ...styleNotes(d, style)];
  if (titleHelp) notes.push(`Title: ${titleHelp}`);
  $('#notes').replaceChildren(...notes.map(n => Object.assign(document.createElement('li'), { textContent: n })));
}

form.addEventListener('input', e => {
  if (e.target.name === 'title') {
    const fam = styleFamily(state.style);
    state.titles[fam] = e.target.value;
    state.edited[fam] = true;
  }
  render();
});
form.addEventListener('submit', e => e.preventDefault());

for (const radio of document.querySelectorAll('input[name=style]')) {
  radio.addEventListener('change', () => {
    state.style = radio.value;
    f('title').value = state.titles[styleFamily(state.style)];
    if (!$('#result').hidden) render();
  });
}

/* --------------------------------------------------------------- copy */

$('#copy').addEventListener('click', async () => {
  const segs = formatCitation(readForm(), state.style);
  const html = toClipboardHTML(segs);
  const text = toText(segs);
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })]);
  } catch {
    // Older browsers: copy a hidden, styled copy of the entry instead.
    const box = document.createElement('div');
    box.innerHTML = html;
    box.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(box);
    const range = document.createRange();
    range.selectNodeContents(box);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('copy');
    sel.removeAllRanges();
    box.remove();
  }
  $('#copied').textContent = 'Copied ✓ — pastes with hanging indent and double spacing';
});

// Remember the style choice between visits.
try {
  const saved = localStorage.getItem('citation-style');
  if (STYLES[saved]) {
    document.querySelector(`input[name=style][value=${saved}]`).checked = true;
    state.style = saved;
  }
  for (const r of document.querySelectorAll('input[name=style]')) {
    r.addEventListener('change', () => { try { localStorage.setItem('citation-style', r.value); } catch {} });
  }
} catch { /* storage unavailable */ }

readSentPage();
