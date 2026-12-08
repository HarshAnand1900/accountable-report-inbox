// Light/dark theme for every page: light by default (Harsh, Dec 8), dark only when the visitor picks it (remembered per browser).
(function () {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch {}
  const dark = saved === 'dark';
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
