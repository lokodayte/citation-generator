// Light or dark. The page is light unless the reader picks dark here; the choice is
// remembered in this browser (the inline script in index.html applies it before the page draws).
const root = document.documentElement;
const button = document.getElementById('theme-toggle');
const meta = document.querySelector('meta[name="theme-color"]');

function apply(dark) {
  // Switch every color at once instead of fading buttons one by one.
  root.classList.add('no-anim');
  if (dark) root.dataset.theme = 'dark'; else delete root.dataset.theme;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('no-anim')));
  button.setAttribute('aria-pressed', String(dark));
  button.title = dark ? 'Light mode' : 'Dark mode';
  button.setAttribute('aria-label', button.title);
  if (meta) meta.content = dark ? '#1d201c' : '#ece6da';
}

apply(root.dataset.theme === 'dark');
button.addEventListener('click', () => {
  const dark = root.dataset.theme !== 'dark';
  apply(dark);
  try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* storage unavailable */ }
});
