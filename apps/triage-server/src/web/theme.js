// Light/dark theme for every page: remembered per browser (a convenience only), defaults to the system setting.
(function () {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch {}
  const dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.className = dark ? 'theme-dark' : 'theme-light';
  window.setTheme = (t) => {
    document.documentElement.className = 'theme-' + t;
    try { localStorage.setItem('theme', t); } catch {}
    document.querySelectorAll('[data-theme-toggle]').forEach((b) => (b.textContent = t === 'dark' ? 'Light' : 'Dark'));
  };
  addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-toggle]').forEach((b) => {
      b.textContent = document.documentElement.className === 'theme-dark' ? 'Light' : 'Dark';
      b.onclick = () => window.setTheme(document.documentElement.className === 'theme-dark' ? 'light' : 'dark');
    });
  });
})();
