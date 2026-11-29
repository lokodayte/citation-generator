// Proper nouns in a title, for APA's sentence case: words the American English
// dictionary lists only with a capital letter (Armenians, Monday, Paris, English).
import { readFileSync } from 'node:fs';

let speller = null;
async function load() {
  if (!speller) {
    const nspell = (await import('../public/vendor/nspell.js')).default;
    const read = f => readFileSync(new URL(`../public/vendor/${f}`, import.meta.url), 'utf8');
    speller = nspell(read('en_US.aff'), read('en_US.dic'));
  }
  return speller;
}

export async function dictionaryProperNouns(title) {
  if (!title) return [];
  let sp;
  try { sp = await load(); } catch { return []; }
  const out = [];
  for (const raw of title.split(/[\s\-–—/]+/)) {
    const w = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').replace(/['’]s$/, '');
    if (w.length < 2 || !/^\p{Lu}\p{Ll}+$/u.test(w)) continue;
    if (sp.correct(w) && !sp.correct(w.toLowerCase())) out.push(w);
  }
  return out;
}
