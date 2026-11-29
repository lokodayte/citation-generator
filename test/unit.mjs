// Offline unit tests for the formatting rules. Run: npm test
import assert from 'node:assert/strict';
import {
  parseDate, parseName, parseAuthorLine, initials, mlaAuthors, apaAuthors, titleCase,
  sentenceCase, formatMLA, formatAPA, formatCitation, toMarkdown, mlaDate, apaDate, mlaPublisher, breakableUrl, toClipboardHTML,
} from '../public/format.js';
import { extractFromHtml } from '../lib/extract.js';
import { parseAuthors } from '../lib/page.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; } catch (e) { console.error(`✗ ${name}\n  ${e.message}`); process.exitCode = 1; }
};

const P = (given, family) => ({ given, family, suffix: '' });
const people = n => Array.from({ length: n }, (_, i) => P(`Given${i + 1}`, `Family${i + 1}`));

test('dates parse', () => {
  assert.deepEqual(parseDate('2020-03-05T23:00:00-05:00'), { year: 2020, month: 3, day: 5 });
  assert.deepEqual(parseDate('2020/03'), { year: 2020, month: 3 });
  assert.deepEqual(parseDate('March 5, 2020'), { year: 2020, month: 3, day: 5 });
  assert.deepEqual(parseDate('5 Sept. 2020'), { year: 2020, month: 9, day: 5 });
  assert.deepEqual(parseDate('Tue, 05 Mar 2024 10:00:00 GMT'), { year: 2024, month: 3, day: 5 });
  assert.equal(parseDate('yesterday'), null);
});

test('date formats', () => {
  assert.equal(mlaDate({ year: 2020, month: 9, day: 5 }), '5 Sept. 2020');
  assert.equal(mlaDate({ year: 2020, month: 6 }), 'June 2020');
  assert.equal(apaDate({ year: 2020, month: 3, day: 5 }), '2020, March 5');
  assert.equal(apaDate({ year: 2020, month: 3, day: 5 }, true), '2020');
  assert.equal(apaDate(null), 'n.d.');
});

test('names', () => {
  assert.deepEqual(parseName('Ludwig van Beethoven'), { given: 'Ludwig', family: 'van Beethoven', suffix: '' });
  assert.deepEqual(parseName('Martin Luther King Jr.'), { given: 'Martin Luther', family: 'King', suffix: 'Jr.' });
  assert.deepEqual(parseName('Smith, John'), { family: 'Smith', given: 'John', suffix: '' });
  assert.deepEqual(parseName('Reuters'), { name: 'Reuters' });
  assert.deepEqual(parseAuthorLine('{University of California, Berkeley}'), { name: 'University of California, Berkeley' });
  assert.equal(initials('Jean-Paul'), 'J.-P.');
  assert.equal(initials('J.R.R.'), 'J. R. R.');
  assert.equal(initials('Mary Ann'), 'M. A.');
});

test('MLA author rules', () => {
  assert.equal(mlaAuthors(people(1)), 'Family1, Given1');
  assert.equal(mlaAuthors(people(2)), 'Family1, Given1, and Given2 Family2');
  assert.equal(mlaAuthors(people(3)), 'Family1, Given1, et al.');
});

test('APA author rules', () => {
  assert.equal(apaAuthors(people(1)), 'Family1, G.');
  assert.equal(apaAuthors(people(2)), 'Family1, G., & Family2, G.');
  assert.equal(apaAuthors(people(3)), 'Family1, G., Family2, G., & Family3, G.');
  const a21 = apaAuthors(people(21));
  assert.match(a21, /Family19, G\., \. \. \. Family21, G\.$/);
  assert.doesNotMatch(a21, /Family20|&/);
  assert.match(apaAuthors(people(20)), /Family19, G\., & Family20, G\.$/);
});

test('title case (MLA)', () => {
  assert.equal(titleCase('the war of the worlds: a novel for the ages'), 'The War of the Worlds: A Novel for the Ages');
  assert.equal(titleCase('what the iPhone means to NASA'), 'What the iPhone Means to NASA');
  assert.equal(titleCase('a place to stand on'), 'A Place to Stand On');
});

test('sentence case (APA)', () => {
  assert.equal(sentenceCase('The Future Of Work: Why Remote Jobs Are Here To Stay'), 'The future of work: Why remote jobs are here to stay');
  assert.equal(sentenceCase('How NASA Uses The iPhone In Space', []), 'How NASA uses the iPhone in space');
  assert.equal(sentenceCase('Climate Talks In Paris Stall', ['Paris']), 'Climate talks in Paris stall');
  // already sentence case: proper nouns kept
  assert.equal(sentenceCase('Why the European Union is struggling'), 'Why the European Union is struggling');
});

const web = {
  type: 'webpage', authors: [], title: 'Example page', container: 'Example Site', publisher: '',
  date: null, url: 'https://example.com/page', accessed: { year: 2026, month: 10, day: 8 }, includeAccessed: true,
};

test('no author, no date', () => {
  assert.equal(toMarkdown(formatAPA(web)), '*Example page*. (n.d.). Example Site. https://example.com/page');
  assert.equal(toMarkdown(formatMLA(web)), '“Example page.” *Example Site*, example.com/page. Accessed 8 Oct. 2026.');
});

test('APA omits site name when same as author; MLA starts with title', () => {
  const d = { ...web, authors: [{ name: 'World Health Organization' }], container: 'World Health Organization', date: { year: 2024, month: 1, day: 2 } };
  assert.equal(toMarkdown(formatAPA(d)), 'World Health Organization. (2024, January 2). *Example page*. https://example.com/page');
  assert.equal(toMarkdown(formatMLA(d)), '“Example page.” *World Health Organization*, 2 Jan. 2024, example.com/page. Accessed 8 Oct. 2026.');
});

test('MLA publisher omitted when same as site, kept otherwise', () => {
  assert.doesNotMatch(toText(formatMLA({ ...web, publisher: 'Example Site, Inc.' })), /Inc/);
  assert.match(toText(formatMLA({ ...web, publisher: 'Acme Corporation' })), /Example Site, Acme,/);
});

test('journal article', () => {
  const d = {
    type: 'journal', authors: people(2), title: 'A study', container: 'Journal of Things', volume: '12', issue: '3',
    pages: '1093-1105', doi: '10.1234/abc', date: { year: 2021, month: 5 }, url: 'https://x.org', includeAccessed: false,
  };
  assert.equal(toMarkdown(formatAPA(d)), 'Family1, G., & Family2, G. (2021). A study. *Journal of Things, 12*(3), 1093–1105. https://doi.org/10.1234/abc');
  assert.equal(toMarkdown(formatMLA(d)), 'Family1, Given1, and Given2 Family2. “A study.” *Journal of Things*, vol. 12, no. 3, May 2021, pp. 1093-105, https://doi.org/10.1234/abc.');
});

test('question-mark titles take no extra period', () => {
  const d = { ...web, title: 'Is it true?' };
  assert.match(toMarkdown(formatAPA(d)), /^\*Is it true\?\* \(n\.d\.\)/);
  assert.match(toMarkdown(formatMLA(d)), /^“Is it true\?” \*/);
});

test('extracts from HTML (JSON-LD + OG + title suffix)', () => {
  const html = `<html><head><title>Big News Story | Daily Planet</title>
    <meta property="og:site_name" content="Daily Planet">
    <meta property="og:title" content="Big News Story | Daily Planet">
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle",
      "headline":"Big News Story","datePublished":"2025-04-01T09:00:00Z",
      "author":[{"@type":"Person","name":"Lois Lane"},{"@type":"Person","name":"Clark Kent"}],
      "publisher":{"@type":"Organization","name":"Daily Planet"}}</script>
    </head><body><p>Reported in Metropolis today.</p></body></html>`;
  const r = extractFromHtml(html, 'https://planet.example/story?utm_source=x');
  assert.equal(r.fields.type, 'article');
  assert.equal(r.fields.title, 'Big News Story');
  assert.deepEqual(r.fields.authors.map(a => a.family), ['Lane', 'Kent']);
  assert.deepEqual(r.fields.date, { year: 2025, month: 4, day: 1 });
  assert.equal(r.fields.url, 'https://planet.example/story');
  assert.ok(r.hints.includes('Metropolis'));
});

test('missing fields stay empty (nothing invented)', () => {
  const r = extractFromHtml('<html><head></head><body>hi</body></html>', 'https://bare.example/');
  assert.deepEqual(r.fields.authors, []);
  assert.equal(r.fields.title, undefined);
  assert.equal(r.fields.date, undefined);
  assert.equal(r.fields.container, undefined);
});

/* ---- Rules for Writers, 9th ed.: each expected string is the book's own model ---- */

const md = (d, style) => toMarkdown(formatCitation(d, style));
const today = { year: 2016, month: 3, day: 22 };

test('RfW MLA wiki entry (56b item 23): no publisher, no access date when dated', () => {
  const d = { type: 'wiki', authors: [], title: 'House Music', container: 'Wikipedia', publisher: 'Wikimedia Foundation, Inc.',
    date: { year: 2015, month: 11, day: 16 }, url: 'https://en.wikipedia.org/wiki/House_music', accessed: today };
  assert.equal(md(d, 'mla8'), '“House Music.” *Wikipedia*, 16 Nov. 2015, en.wikipedia.org/wiki/House_music.');
});

test('RfW MLA work from a website (item 36): author, site, date, URL', () => {
  const d = { type: 'webpage', authors: [P('Sean', 'Gallagher')], title: 'The Last Nomads of the Tibetan Plateau',
    container: 'Pulitzer Center on Crisis Reporting', publisher: 'Pulitzer Center on Crisis Reporting',
    date: { year: 2012, month: 10, day: 25 }, url: 'http://pulitzercenter.org/reporting/china-glaciers', accessed: today };
  assert.equal(md(d, 'mla8'), 'Gallagher, Sean. “The Last Nomads of the Tibetan Plateau.” *Pulitzer Center on Crisis Reporting*, 25 Oct. 2012, pulitzercenter.org/reporting/china-glaciers.');
});

test('RfW MLA undated web page (item 36): publisher, then access date', () => {
  const d = { type: 'webpage', authors: [], title: 'Social and Historical Context: Vitality',
    container: 'Arapesh Grammar and Digital Language Archive Project', publisher: 'Institute for Advanced Technology in the Humanities',
    date: null, url: 'http://www.arapesh.org/socio_historical_context_vitality.php', accessed: today };
  assert.equal(md(d, 'mla8'), '“Social and Historical Context: Vitality.” *Arapesh Grammar and Digital Language Archive Project*, Institute for Advanced Technology in the Humanities, www.arapesh.org/socio_historical_context_vitality.php. Accessed 22 Mar. 2016.');
});

test('RfW MLA blog post (item 37): includes the blog publisher', () => {
  const d = { type: 'blog', authors: [P('Emily', 'Eakin')], title: 'Cloud Atlas’s Theory of Everything', container: 'NYR Daily',
    publisher: 'NYREV', date: { year: 2012, month: 11, day: 2 }, url: 'http://www.nybooks.com/daily/2012/11/02/ken-wilber-cloud-atlas', accessed: today };
  assert.equal(md(d, 'mla8'), 'Eakin, Emily. “Cloud Atlas’s Theory of Everything.” *NYR Daily*, NYREV, 2 Nov. 2012, www.nybooks.com/daily/2012/11/02/ken-wilber-cloud-atlas.');
});

test('RfW MLA journal article with DOI (items 12–13): doi: prefix', () => {
  const d = { type: 'journal', authors: [P('Joseph', 'Turner')], title: 'Sir Gawain and the Green Knight and the History of Medieval Rhetoric',
    container: 'Rhetoric Review', volume: '31', issue: '4', pages: '371-388', doi: '10.1080/07350198.2012.711196',
    date: { year: 2012, month: 8, day: 17 }, url: 'https://www.tandfonline.com/doi/x', accessed: today };
  assert.equal(md(d, 'mla8'), 'Turner, Joseph. “Sir Gawain and the Green Knight and the History of Medieval Rhetoric.” *Rhetoric Review*, vol. 31, no. 4, 17 Aug. 2012, pp. 371-88, doi:10.1080/07350198.2012.711196.');
});

test('RfW MLA organization author is kept (item 4); MLA 9 starts with the title', () => {
  const d = { ...web, authors: [{ name: 'World Health Organization' }], container: 'World Health Organization', date: { year: 2024, month: 1, day: 2 } };
  assert.match(md(d, 'mla8'), /^World Health Organization\. “Example page\.”/);
  assert.match(md(d, 'mla9'), /^“Example page\.”/);
});

test('MLA publisher names: U and P for university publishers, drop Inc.', () => {
  assert.equal(mlaPublisher('Princeton University Press'), 'Princeton UP');
  assert.equal(mlaPublisher('University of Sussex'), 'U of Sussex');
  assert.equal(mlaPublisher('Harvard Education Press'), 'Harvard Education Press');
  assert.equal(mlaPublisher('Wiley, Inc.'), 'Wiley');
});

test('MLA title case: last word of a title before a subtitle is capitalized', () => {
  assert.equal(titleCase('what it comes down to: a guide'), 'What It Comes Down To: A Guide');
});

test('RfW APA eight or more authors (61b item 3): first six, ..., last', () => {
  const names = [['S. J.', 'Datta'], ['C.', 'Khumnoon'], ['Z. H.', 'Lee'], ['W. K.', 'Moon'], ['S.', 'Docao'], ['T. H.', 'Nguyen'], ['X.', 'Seventh'], ['K. B.', 'Yoon']];
  const d = { type: 'journal', authors: names.map(([g, f]) => P(g, f)), title: 'CO2 capture from humid flue gases and humid atmosphere using a microporous coppersilicate',
    container: 'Science', volume: '350', pages: '302-306', doi: '10.1126/science.aab1680', date: { year: 2015, month: 10, day: 16 } };
  assert.equal(md(d, 'apa6'), 'Datta, S. J., Khumnoon, C., Lee, Z. H., Moon, W. K., Docao, S., Nguyen, T. H., ... Yoon, K. B. (2015). CO2 capture from humid flue gases and humid atmosphere using a microporous coppersilicate. *Science, 350*, 302–306. https://doi.org/10.1126/science.aab1680');
  assert.match(apaAuthors(people(7), 6), /, & Family7, G\.$/);
});

test('RfW APA newspaper on the web (item 13b): home page URL', () => {
  const d = { type: 'article', authors: [P('K.', 'Roberson')], title: 'Innovation helps address nurse shortage', container: 'Des Moines Register',
    date: { year: 2015, month: 5, day: 3 }, url: 'http://www.desmoinesregister.com/story/news/health/2015/05/03/nurse/26834011/' };
  assert.equal(md(d, 'apa6'), 'Roberson, K. (2015, May 3). Innovation helps address nurse shortage. *Des Moines Register*. Retrieved from http://www.desmoinesregister.com/');
});

test('RfW APA document from a website (item 34): organization author', () => {
  const d = { type: 'webpage', authors: [{ name: 'Centers for Disease Control and Prevention' }], title: 'Concussion in winter sports',
    container: 'Centers for Disease Control and Prevention', date: { year: 2012, month: 12, day: 10 }, url: 'http://www.cdc.gov/Features/HockeyConcussions/index.html' };
  assert.equal(md(d, 'apa6'), 'Centers for Disease Control and Prevention. (2012, December 10). *Concussion in winter sports*. Retrieved from http://www.cdc.gov/Features/HockeyConcussions/index.html');
});

test('RfW APA document from a website (item 34): publisher in retrieval statement', () => {
  const d = { type: 'webpage', authors: [P('M.', 'Badrunnesha'), P('C.', 'Kwauk')], title: 'Improving the quality of girls’ education in madrasa in Bangladesh',
    container: 'Brookings Institution', date: { year: 2015, month: 12 }, url: 'http://www.brookings.edu/research/papers/2015/12/05-bangladesh' };
  assert.equal(md(d, 'apa6'), 'Badrunnesha, M., & Kwauk, C. (2015, December). *Improving the quality of girls’ education in madrasa in Bangladesh*. Retrieved from Brookings Institution website: http://www.brookings.edu/research/papers/2015/12/05-bangladesh');
});

test('RfW APA blog post (item 36): [Blog post] label', () => {
  const d = { type: 'blog', authors: [P('M.', 'Costandi')], title: 'Why brain scans aren’t always what they seem', container: 'Neurophilosophy',
    date: { year: 2015, month: 4, day: 9 }, url: 'http://www.theguardian.com/science/neurophilosophy/2015/apr/09/bold-assumptions-fmri' };
  assert.equal(md(d, 'apa6'), 'Costandi, M. (2015, April 9). Why brain scans aren’t always what they seem [Blog post]. Retrieved from http://www.theguardian.com/science/neurophilosophy/2015/apr/09/bold-assumptions-fmri');
});

test('RfW APA wiki entry (item 19b): In Wiki, retrieval date', () => {
  const d = { type: 'wiki', authors: [], title: 'Actor-network theory (ANT)', container: 'STS wiki', date: { year: 2011, month: 2, day: 22 },
    url: 'http://www.stswiki.org/index.php?title=Actor-network_theory', accessed: { year: 2015, month: 12, day: 10 } };
  assert.equal(md(d, 'apa6'), 'Actor-network theory (ANT). (2011, February 22). In *STS wiki*. Retrieved December 10, 2015, from http://www.stswiki.org/index.php?title=Actor-network_theory');
});

/* ---- reading authors, dates and titles from pages ---- */

const names = raw => parseAuthors(raw).map(a => a.name != null ? `{${a.name}}` : [a.family, a.given].join(', '));

test('author strings: bylines, credentials, affiliations', () => {
  assert.deepEqual(names('By Jane Doe and John Smith'), ['Doe, Jane', 'Smith, John']);
  assert.deepEqual(names('Jane Doe, John Smith, and Al Roe'), ['Doe, Jane', 'Smith, John', 'Roe, Al']);
  assert.deepEqual(names('Adam Zewe | MIT News'), ['Zewe, Adam']);
  assert.deepEqual(names('Michelle Golden, PhD'), ['Golden, Michelle']);
  assert.deepEqual(names('Robert N. Johansen Ph.D.'), ['Johansen, Robert N.']);
  assert.deepEqual(names('Dr. Jane Doe'), ['Doe, Jane']);
  assert.deepEqual(names('Jane Doe, CNN'), ['Doe, Jane']);
  assert.deepEqual(names('Jane Doe, Staff Writer'), ['Doe, Jane']);
  assert.deepEqual(names('Jane Doe for The Times'), ['Doe, Jane']);
  assert.deepEqual(names('Doe, Jane'), ['Doe, Jane']);
  assert.deepEqual(names('JANE DOE'), ['Doe, Jane']);
  assert.deepEqual(names('Stevie Bonifield Stevie Bonifield'), ['Bonifield, Stevie']);
  assert.deepEqual(names('Yo-Yo Ma'), ['Ma, Yo-Yo']);
  assert.deepEqual(names('Mayo Clinic Staff'), ['{Mayo Clinic Staff}']);
  assert.deepEqual(names('The Writing Lab & The OWL at Purdue'), ['{The Writing Lab & The OWL at Purdue}']);
  assert.deepEqual(names('Johnson and Johnson Institute'), ['{Johnson and Johnson Institute}']);
});

test('author strings: things that are not authors', () => {
  for (const junk of ['admin', 'harvardgazette', 'https://facebook.com/someone', '@handle', 'Reviewed by Davia Sills', 'Edited by Jo Roe', 'Staff']) {
    assert.deepEqual(parseAuthors(junk), [], junk);
  }
});

const page = (head, body) => `<html><head>${head}</head><body>${body}</body></html>`;
const ld = o => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

test('byline and date are read from the visible page when there is no data', () => {
  const r = extractFromHtml(page('<title>WordPress 7.2 Beta 4 – WordPress News</title><meta property="og:site_name" content="WordPress News">',
    '<h1>WordPress 7.2 Beta 4</h1><p>November 3, 2026 By David Baumwald in Development</p>'), 'https://wordpress.org/news/2026/11/beta/');
  assert.deepEqual(r.fields.authors.map(a => a.family), ['Baumwald']);
  assert.deepEqual(r.fields.date, { year: 2026, month: 11, day: 3 });
  assert.equal(r.fields.title, 'WordPress 7.2 Beta 4');
});

test('names directly under the headline', () => {
  const r = extractFromHtml(page('<title>Post</title>', '<h1>Post title here</h1><div>Marina Elmore and Nicole Justus</div><div>5 minute read</div>'), 'https://blog.example.com/post-title-here');
  assert.deepEqual(r.fields.authors.map(a => a.family), ['Elmore', 'Justus']);
});

test('a date shown under the headline is found', () => {
  const r = extractFromHtml(page('<title>Depression</title>', '<h1>Depression</h1><div>11 September 2026</div><p>Key facts</p>'), 'https://who.example/news/fact-sheets/depression');
  assert.deepEqual(r.fields.date, { year: 2026, month: 9, day: 11 });
});

test('a summary stored as "headline" does not replace the real title', () => {
  const r = extractFromHtml(page(`<title>The Self-Concept: A Construct | PT</title><meta property="og:title" content="The Self-Concept: A Construct">${ld({ '@type': 'Article', headline: 'Every child develops an artifact shaped by many social influences around them.' })}`,
    '<h1>The Self-Concept: A Construct</h1>'), 'https://pt.example/blog/x/self-concept');
  assert.equal(r.fields.title, 'The Self-Concept: A Construct');
});

test('a site logo in an h1 is not the title', () => {
  const r = extractFromHtml(page('<title>Normal Americans punished MAGA</title><meta property="og:title" content="Normal Americans punished MAGA"><meta property="og:site_name" content="Noahpinion">',
    '<h1>Noahpinion</h1><article><h1>Normal Americans punished MAGA</h1></article>'), 'https://www.noahpinion.blog/p/normal');
  assert.equal(r.fields.title, 'Normal Americans punished MAGA');
});

test('JSON-LD for a related story is not used for this page', () => {
  const r = extractFromHtml(page(`<title>Real story</title>${ld({ '@type': 'NewsArticle', headline: 'Another story altogether', url: 'https://n.example/other', author: { '@type': 'Person', name: 'Wrong Person' }, datePublished: '2001-01-01' })}${ld({ '@type': 'NewsArticle', headline: 'Real story', url: 'https://n.example/real', author: { '@type': 'Person', name: 'Right Person' }, datePublished: '2026-02-03' })}`,
    '<h1>Real story</h1>'), 'https://n.example/real');
  assert.deepEqual(r.fields.authors.map(a => a.family), ['Person']);
  assert.equal(r.fields.authors[0].given, 'Right');
  assert.deepEqual(r.fields.date, { year: 2026, month: 2, day: 3 });
});

test('byline beats the publisher named as author; comments and sidebars are ignored', () => {
  const r = extractFromHtml(page(`<title>Story</title><meta property="og:site_name" content="Daily Planet">${ld({ '@type': 'NewsArticle', headline: 'Story', author: { '@type': 'Organization', name: 'Daily Planet' } })}`,
    '<aside class="sidebar"><a class="author" href="/author/x">Wrong Person</a></aside><h1>Story</h1><div class="byline">By <a href="/author/lois">Lois Lane</a></div><div class="comments"><span class="author">Some Commenter</span></div>'), 'https://planet.example/news/story');
  assert.deepEqual(r.fields.authors.map(a => a.family), ['Lane']);
});

test('disagreement between hidden data and byline is flagged', () => {
  const r = extractFromHtml(page(`<title>Story</title>${ld({ '@type': 'NewsArticle', headline: 'Story', author: { '@type': 'Person', name: 'Web Editor' } })}`,
    '<h1>Story</h1><div class="byline">By Lois Lane</div>'), 'https://planet.example/news/story');
  assert.match(r.warnings.join(' '), /Check the author.*Web Editor.*Lois Lane/);
});

test('a UTC timestamp one day off uses the date printed on the page', () => {
  const r = extractFromHtml(page(`<title>Story</title>${ld({ '@type': 'NewsArticle', headline: 'Story', datePublished: '2026-03-06T02:00:00Z' })}`,
    '<h1>Story</h1><p>March 5, 2026</p>'), 'https://planet.example/news/story');
  assert.deepEqual(r.fields.date, { year: 2026, month: 3, day: 5 });
  assert.equal(r.warnings.length, 0);
});

test('a title ending that matches the address is the site name, not the JSON-LD publisher', () => {
  const r = extractFromHtml(page(`<title>Citation - Wikipedia</title>${ld({ '@type': 'Article', name: 'Citation', publisher: { '@type': 'Organization', name: 'Wikimedia Foundation, Inc.' } })}`,
    '<h1>Citation</h1><p>A citation is a reference to a source.</p>'), 'https://en.wikipedia.org/wiki/Citation');
  assert.equal(r.fields.container, 'Wikipedia');
  assert.equal(r.fields.publisher, 'Wikimedia Foundation, Inc.');
});

test('dates in a list of news or event links are not the page’s date', () => {
  const r = extractFromHtml(page('<title>About</title>', '<h1>About Python</h1><p>Python is a programming language.</p>' +
    '<ul><li><time datetime="2026-11-05T14:05:46+00:00">2026-11-05</time> <a href="/a">News one</a></li>' +
    '<li><time datetime="2026-11-04T13:59:48+00:00">2026-11-04</time> <a href="/b">News two</a></li></ul>'), 'https://www.python.example/about/');
  assert.ok(!r.fields.date, JSON.stringify(r.fields.date));
});

test('a real date disagreement is flagged, not silently chosen', () => {
  const r = extractFromHtml(page(`<title>Story</title>${ld({ '@type': 'NewsArticle', headline: 'Story', datePublished: '2020-03-06' })}`,
    '<h1>Story</h1><p>June 1, 2026</p>'), 'https://planet.example/news/story');
  assert.match(r.warnings.join(' '), /Check the date/);
});

test('date in the URL is the last resort; future dates are rejected', () => {
  const a = extractFromHtml(page('<title>Story</title>', '<h1>Story</h1>'), 'https://planet.example/2024/02/16/story/');
  assert.deepEqual(a.fields.date, { year: 2024, month: 2, day: 16 });
  const b = extractFromHtml(page(`<title>Story</title>${ld({ '@type': 'Article', headline: 'Story', datePublished: '2999-01-01' })}`, '<h1>Story</h1>'), 'https://planet.example/news/story');
  assert.equal(b.fields.date, undefined);
});

test('the printed headline wins over differently worded hidden data', () => {
  const r = extractFromHtml(page(`<title>Could SpaceX spark a launch crisis?</title><meta property="og:title" content="Could SpaceX spark a launch crisis?">${ld({ '@type': 'Article', headline: 'Could SpaceX spark a launch crisis?' })}`,
    '<h1>As SpaceX sunsets Falcon 9, a launch crunch is looming</h1>'), 'https://sa.example/article/spacex');
  assert.equal(r.fields.title, 'As SpaceX sunsets Falcon 9, a launch crunch is looming');
});

test('hidden data keeps punctuation a styled headline lost', () => {
  const r = extractFromHtml(page('<title>x</title><meta property="og:title" content="Insomnia - Symptoms and causes">', '<h1>Insomnia <span>Symptoms and causes</span></h1>'), 'https://m.example/conditions/insomnia/symptoms');
  assert.equal(r.fields.title, 'Insomnia - Symptoms and causes');
});

test('people linked inside the article are not the author', () => {
  const body = '<h1>A proof</h1><p>September 18, 2026</p>' + '<p>text</p>'.repeat(80) + '<p>As <a href="/people/john-conway">John Conway</a> showed.</p>';
  const r = extractFromHtml(page('<title>A proof</title>', body), 'https://blog.example/a-proof/');
  assert.deepEqual(r.fields.authors, []);
});

test('interface text is not a person', () => {
  const r = extractFromHtml(page('<title>About flu</title>', '<h1>About flu</h1><div class="byline">For Everyone</div>'), 'https://cdc.example/flu/about/index.html');
  assert.deepEqual(r.fields.authors, []);
});

test('"by" mid-sentence is not a byline', () => {
  const r = extractFromHtml(page('<title>A proof</title>', '<h1>A proof</h1><p>I obtained a proof of this conjecture posed by John Conway 50 years ago.</p>'), 'https://blog.example/a-proof/');
  assert.deepEqual(r.fields.authors, []);
  const v = extractFromHtml(page('<title>A game</title>', '<h1>A game</h1><p>The next game is set for May.</p><p>by Jay Peters</p>'), 'https://n.example/games/a-game');
  assert.deepEqual(v.fields.authors.map(a => a.family), ['Peters']);
});

test('a byline stops at the date or job title printed after it', () => {
  const read = text => extractFromHtml(page('<title>Story</title>', `<h1>Story</h1><p>${text}</p>`), 'https://n.example/news/story').fields.authors.map(a => [a.family, a.given].join(', '));
  assert.deepEqual(read('By Jane Doe March 5, 2026'), ['Doe, Jane']);
  assert.deepEqual(read('By Steve Henson Staff Writer Follow Nov. 4, 2026'), ['Henson, Steve']);
  assert.deepEqual(read('By Heather Digby Parton Columnist Published November 4, 2026'), ['Parton, Heather Digby']);
  assert.deepEqual(read('By Adam Davidson Published Nov 4, 2026'), ['Davidson, Adam']);
  assert.deepEqual(read('By Jane Doe and John Smith Updated May 2, 2026'), ['Doe, Jane', 'Smith, John']);
  assert.deepEqual(read('By Mary May'), ['May, Mary']);
});

test('a found date means no access date, in MLA 8 and MLA 9', () => {
  const dated = { ...web, date: { year: 2026, month: 2, day: 24 }, includeAccessed: false };
  assert.doesNotMatch(md(dated, 'mla8'), /Accessed/);
  assert.doesNotMatch(md(dated, 'mla9'), /Accessed/);
  assert.match(md({ ...web, date: null, includeAccessed: false }, 'mla8'), /Accessed 8 Oct\. 2026\.$/);
  assert.match(md({ ...web, date: null, includeAccessed: false }, 'mla9'), /Accessed 8 Oct\. 2026\.$/);
  assert.match(md({ ...dated, includeAccessed: true }, 'mla9'), /Accessed/); // only if asked
  assert.doesNotMatch(md({ ...dated, includeAccessed: true }, 'mla8'), /Accessed/);
});

test('URLs get break points only where the book allows, and stay clean', () => {
  const b = breakableUrl('www.unesco.org/en/why-it');
  assert.equal(b, 'www​.unesco​.org/​en/​why​-it');
  assert.equal(b.replace(/​/g, ''), 'www.unesco.org/en/why-it');
  assert.equal(breakableUrl('https://x.org').replace(/​/g, '|'), 'https://|x|.org');
  const d = { ...web, url: 'https://www.unesco.org/en/why-it', date: { year: 2026, month: 2, day: 24 } };
  const segs = formatCitation(d, 'mla8');
  const html = toClipboardHTML(segs);
  assert.match(html, /href="https:\/\/www\.unesco\.org\/en\/why-it"/);
  assert.match(html, /www​\.unesco/);
  assert.doesNotMatch(segs.map(x => x.text).join(''), /​/); // plain text stays clean
  assert.match(html, /margin-left:36pt;text-indent:-36pt/);
});

test('a publisher similar to the site name is omitted (56b)', () => {
  const d = { ...web, container: 'The National WWII Museum', publisher: 'The National World War II Museum', date: { year: 2024, month: 5, day: 7 }, url: 'https://x.org/holocaust' };
  assert.equal(md(d, 'mla8'), '“Example page.” *The National WWII Museum*, 7 May 2024, x.org/holocaust.');
  assert.match(md({ ...d, publisher: 'Fordham University' }, 'mla8'), /Fordham U,/);
});

test('a website login in the hidden data is not an author', () => {
  const r = extractFromHtml(page(`<title>The Holocaust</title>${ld({ '@type': 'Article', headline: 'The Holocaust', author: 'Michal' })}`, '<h1>The Holocaust</h1><p>The Holocaust was a genocide.</p>'), 'https://m.example/war/articles/holocaust');
  assert.deepEqual(r.fields.authors, []);
  assert.match(r.warnings.join(' '), /“Michal”.*left out/);
  const kept = extractFromHtml(page(`<title>Story</title>${ld({ '@type': 'Article', headline: 'Story', author: 'Reuters' })}`, '<h1>Story</h1><p>LONDON (Reuters) - Something.</p>'), 'https://m.example/news/story');
  assert.deepEqual(kept.fields.authors, [{ name: 'Reuters' }]);
});

test('only an update date printed on the page counts', () => {
  const hidden = extractFromHtml(page(`<title>Einstein</title>${ld({ '@type': 'Article', headline: 'Einstein', datePublished: '1998-07-20', dateModified: '2026-11-04' })}`, '<h1>Einstein</h1><p>Text.</p>'), 'https://b.example/biography/einstein');
  assert.deepEqual(hidden.fields.date, { year: 1998, month: 7, day: 20 });
  assert.equal(hidden.fields.updated, undefined);
  const shown = extractFromHtml(page(`<title>World War II</title>${ld({ '@type': 'Article', headline: 'World War II', datePublished: '2009-10-29', dateModified: '2026-07-15' })}`, '<h1>World War II</h1><p>Published: October 29, 2009</p><p>Last Updated: July 15, 2026</p>'), 'https://h.example/articles/ww2');
  assert.deepEqual(shown.fields.date, { year: 2009, month: 10, day: 29 });
  assert.deepEqual(shown.fields.updated, { year: 2026, month: 7, day: 15 });
});

test('quoted words inside an MLA title take single quotation marks (RfW 56b)', () => {
  const d = { ...web, title: 'A "True Likeness": The Renaissance City Portrait', date: { year: 2012 } };
  assert.match(md(d, 'mla8'), /^“A ‘True Likeness’: The Renaissance City Portrait\.” \*/);
  assert.match(md({ ...d, title: 'On “Love”' }, 'mla8'), /^“On ‘Love\.’” \*/);
  assert.match(md({ ...d, title: 'The Students’' }, 'mla8'), /^“The Students’\.” \*/); // an apostrophe, not a quotation
  assert.match(md(d, 'apa6'), /A "True Likeness": The Renaissance/); // APA titles have no outer quotation marks
});

test('home pages are flagged', () => {
  const r = extractFromHtml(page('<title>Example</title>', '<h1>Example</h1>'), 'https://planet.example/');
  assert.match(r.warnings.join(' '), /home or section page/);
});

test('RfW MLA web source uses the update date; news keeps publication date; APA keeps posting date', () => {
  const base = { authors: [], title: 'Page', container: 'Site', date: { year: 2020, month: 1, day: 2 }, updated: { year: 2024, month: 5, day: 6 }, url: 'https://x.org/p', accessed: today };
  assert.match(md({ ...base, type: 'webpage' }, 'mla8'), /6 May 2024, x\.org\/p\.$/);
  assert.match(md({ ...base, type: 'blog' }, 'mla8'), /6 May 2024/);
  assert.match(md({ ...base, type: 'article' }, 'mla8'), /2 Jan\. 2020/);
  assert.match(md({ ...base, type: 'webpage' }, 'apa6'), /\(2020, January 2\)/);
});

/* ------------- reports, books, videos: the official examples, reproduced exactly */

const cite = (d, style) => toMarkdown(formatCitation(d, style));

test('MLA report with authors (MLA Style Center, “How do I cite a company’s report?”)', () => {
  const d = { type: 'report', authors: [P('Catherine', 'Powell'), P('Ann Mei', 'Chang')], title: 'Women in Tech as a Driver for Growth in Emerging Economies',
    publisher: 'Council on Foreign Relations Press', date: { year: 2016, month: 7 }, url: 'https://www.cfr.org/technology-and-science/women-tech-driver-growth-emerging-economies/p38097' };
  const want = 'Powell, Catherine, and Ann Mei Chang. *Women in Tech as a Driver for Growth in Emerging Economies*. Council on Foreign Relations Press, July 2016, www.cfr.org/technology-and-science/women-tech-driver-growth-emerging-economies/p38097.';
  assert.equal(cite(d, 'mla9'), want);
  assert.equal(cite(d, 'mla8'), want);
});
test('MLA 9 report by an organization that published it starts with the title', () => {
  const d = { type: 'report', authors: [{ name: 'National Endowment for the Arts' }], title: 'Reading at Risk: A Survey of Literary Reading in America',
    publisher: 'National Endowment for the Arts', date: { year: 2004, month: 6 } };
  assert.equal(cite(d, 'mla9'), '*Reading at Risk: A Survey of Literary Reading in America*. National Endowment for the Arts, June 2004.');
});
test('MLA YouTube video (MLA Style Center examples)', () => {
  const v = { type: 'video', authors: [], title: 'Capybara Eat Huge Pumpkin', container: 'YouTube', uploader: 'Alex Smith', date: { year: 2021, month: 1, day: 12 }, url: 'https://www.youtube.com/watch?v=8YNwxZnABzA' };
  assert.equal(cite(v, 'mla9'), '“Capybara Eat Huge Pumpkin.” *YouTube*, uploaded by Alex Smith, 12 Jan. 2021, www.youtube.com/watch?v=8YNwxZnABzA.');
  const w = { type: 'video', authors: [], title: '2016 MLA-Prize-Winning Publications', container: 'YouTube', uploader: 'ModernLanguageAssoc', date: { year: 2017, month: 1, day: 18 }, url: 'https://www.youtube.com/watch?v=zKROuhFF9dU' };
  assert.equal(cite(w, 'mla8'), '“2016 MLA-Prize-Winning Publications.” *YouTube*, uploaded by ModernLanguageAssoc, 18 Jan. 2017, www.youtube.com/watch?v=zKROuhFF9dU.');
});
test('APA 7 YouTube video and TED Talk (APA Style reference examples)', () => {
  const v = { type: 'video', authors: [], title: 'Soft robotic gripper for jellyfish', container: 'YouTube', uploader: 'Harvard University', date: { year: 2019, month: 8, day: 28 }, url: 'https://www.youtube.com/watch?v=guRoWTYfxMs' };
  assert.equal(cite(v, 'apa7'), 'Harvard University. (2019, August 28). *Soft robotic gripper for jellyfish* [Video]. YouTube. https://www.youtube.com/watch?v=guRoWTYfxMs');
  assert.equal(cite(v, 'apa6'), 'Harvard University. (2019, August 28). *Soft robotic gripper for jellyfish* [Video file]. Retrieved from https://www.youtube.com/watch?v=guRoWTYfxMs');
  const t = { type: 'video', authors: [P('Amy', 'Cuddy')], title: 'Your body language may shape who you are', container: 'TED', publisher: 'TED Conferences', date: { year: 2012, month: 6 }, url: 'https://www.ted.com/talks/amy_cuddy_your_body_language_may_shape_who_you_are' };
  assert.equal(cite(t, 'apa7'), 'Cuddy, A. (2012, June). *Your body language may shape who you are* [Video]. TED Conferences. https://www.ted.com/talks/amy_cuddy_your_body_language_may_shape_who_you_are');
});
test('APA 7 report with authors (APA Style reference examples)', () => {
  const d = { type: 'report', authors: [P('P.', 'Baral'), P('M.', 'Larsen'), P('M.', 'Archer')], title: 'Does money grow on trees? Restoration financing in Southeast Asia',
    publisher: 'Atlantic Council', date: { year: 2019 }, url: 'https://www.atlanticcouncil.org/in-depth-research-reports/report/does-money-grow-on-trees-restoring-financing-in-southeast-asia/' };
  assert.equal(cite(d, 'apa7'), 'Baral, P., Larsen, M., & Archer, M. (2019). *Does money grow on trees? Restoration financing in Southeast Asia*. Atlantic Council. https://www.atlanticcouncil.org/in-depth-research-reports/report/does-money-grow-on-trees-restoring-financing-in-southeast-asia/');
  assert.equal(cite(d, 'apa6'), 'Baral, P., Larsen, M., & Archer, M. (2019). *Does money grow on trees? Restoration financing in Southeast Asia*. Retrieved from Atlantic Council website: https://www.atlanticcouncil.org/in-depth-research-reports/report/does-money-grow-on-trees-restoring-financing-in-southeast-asia/');
});
test('APA report by the organization that published it: publisher left out', () => {
  const d = { type: 'report', authors: [{ name: 'World Health Organization' }], title: 'Mental health policy, plans and programmes', publisher: 'World Health Organization', date: { year: 2005 }, url: 'https://www.who.int/x.pdf' };
  assert.equal(cite(d, 'apa7'), 'World Health Organization. (2005). *Mental health policy, plans and programmes*. https://www.who.int/x.pdf');
});
test('books (APA Style book examples; MLA template)', () => {
  const b = { type: 'book', authors: [P('Robert M.', 'Sapolsky')], title: 'Behave: The biology of humans at our best and worst', publisher: 'Penguin Books', date: { year: 2017, month: 5, day: 2 }, url: 'https://openlibrary.org/isbn/9781594205071' };
  assert.equal(cite(b, 'apa7'), 'Sapolsky, R. M. (2017). *Behave: The biology of humans at our best and worst*. Penguin Books.');
  assert.equal(cite({ ...b, location: 'New York, NY' }, 'apa6'), 'Sapolsky, R. M. (2017). *Behave: The biology of humans at our best and worst*. New York, NY: Penguin Books.');
  const m = { ...b, title: 'Behave: The Biology of Humans at Our Best and Worst' };
  assert.equal(cite(m, 'mla9'), 'Sapolsky, Robert M. *Behave: The Biology of Humans at Our Best and Worst*. Penguin Books, 2017.');
  assert.equal(cite(m, 'mla8'), 'Sapolsky, Robert M. *Behave: The Biology of Humans at Our Best and Worst*. Penguin Books, 2017.');
});

test('MLA title case: “as” and two-word prepositions are lowercase (Chicago 8.159; MLA Style Center)', () => {
  assert.equal(titleCase('We consider passage of cargo through the road as important progress'), 'We Consider Passage of Cargo through the Road as Important Progress');
  assert.equal(titleCase('The world according to Garp'), 'The World according to Garp');
  assert.equal(titleCase('As I lay dying'), 'As I Lay Dying');
  assert.equal(titleCase('Getting out of debt'), 'Getting Out of Debt');
});

test('a date printed on its own line below an article (no <h1>) is found', () => {
  const html = page('<title>Foreign Ministry: We consider passage of cargo as important progress</title>',
    '<header><a href="/">AZERBAIJAN</a></header><div class="news-view"><div class="news-view-title">Foreign Ministry: We consider passage of cargo as important progress</div>' +
    '<div class="news-view-body"><p>“As it is known, today, the truck was provided with passage,” said the spokesperson for the Ministry of Foreign Affairs.</p></div><div>\n\t\t\t2023-09-12\t\t</div></div>');
  const r = extractFromHtml(html, 'https://azerbaijan.example/en/news/12267');
  assert.deepEqual(r.fields.date, { year: 2023, month: 9, day: 12 });
  assert.match(r.sources.date, /(printed|shown) on the page/);
});

test('a date inside a sentence or an example is not the page’s date', () => {
  const html = page('<title>MLA Citations: Overview</title>',
    '<h1>MLA Citations: Overview</h1><p>Give the date you accessed the page, for example <span>14 Dec. 1999</span>, at the end of the entry.</p><p>More text about citations follows here.</p>');
  assert.equal(extractFromHtml(html, 'https://owl.example.edu/mla/overview.html').fields.date, undefined);
  const dmy = page('<title>Report</title>', '<h1>Annual report on regional water use</h1><p>Text of the report goes here.</p><div class="date">12.09.2023</div>');
  assert.deepEqual(extractFromHtml(dmy, 'https://gov.example/en/report').fields.date, { year: 2023, month: 9, day: 12 });
  const byline = page('<title>Type 1 Diabetes</title>', '<h1>Type 1 Diabetes</h1><div class="reviewer-info"><span class="authors">Written by <a href="/bio/x">Stephanie Booth</a></span><span class="reviewer-txt">Medically Reviewed by <a href="/bio/y">Michael Dansinger, MD</a><span class="revDate"> on May 25, 2026</span></span></div><p>Type 1 diabetes is a chronic condition.</p>');
  assert.deepEqual(extractFromHtml(byline, 'https://health.example/diabetes/type-1').fields.date, { year: 2026, month: 5, day: 25 });
  const firstSentence = page('<title>WHO declares a pandemic</title>', '<h1>WHO declares a pandemic</h1><p>On March 11, 2020, the World Health Organization declared COVID-19 a pandemic, after weeks of debate among experts.</p>');
  assert.equal(extractFromHtml(firstSentence, 'https://history.example/who-pandemic').fields.date, undefined);
  const ambiguous = page('<title>Report</title>', '<h1>Annual report on regional water use</h1><p>Text of the report goes here.</p><div>03/04/2023</div>');
  assert.equal(extractFromHtml(ambiguous, 'https://gov.example/en/report').fields.date, undefined);
});

function toText(segs) { return segs.map(s => s.text).join(''); }

console.log(`${passed} tests passed${process.exitCode ? ', some FAILED' : ''}`);
