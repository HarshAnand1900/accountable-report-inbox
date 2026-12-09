// Maintainer app for the Accountable Report Inbox. Plain JS, no build step.
// Report text comes from untrusted agents: every value is inserted as a text node (h() below), never as HTML.
'use strict';

// ---- tiny DOM helper -----------------------------------------------------------------------------------------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  kids.forEach(add);
  return el;
}
// Fixed icon markup written here, never data.
const ICON = {
  queue: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 13h4l2 3h4l2-3h4"/></svg>',
  owner: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c1.8.7 3 2.5 3.5 5.2"/></svg>',
  activity: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>',
  settings: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>',
  how: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2z"/><path d="M12 6v14"/></svg>',
  refund: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.5-5.8"/><path d="M4 4v5h5"/><path d="M12 8v4l3 2"/></svg>',
  check: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>',
  warn: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17h.01"/></svg>',
  status: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.5 2.5L16 9.5"/></svg>',
  judge: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3l14 9-14 9z"/></svg>',
  shield: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>',
  github: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.08-2.7-1.08-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.23 1.87.87 2.33.67.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.03 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.66 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0z"/></svg>',
};
const icon = (name) => { const t = document.createElement('template'); t.innerHTML = ICON[name]; return t.content.firstChild; };
const contour = () => {
  const t = document.createElement('template');
  t.innerHTML = '<svg class="contour" viewBox="0 0 1200 220" preserveAspectRatio="none" fill="none" stroke="rgba(255,255,255,.3)" stroke-width="1.1" aria-hidden="true"><path d="M-20 20 C 200 -10, 360 70, 600 30 S 1000 -10, 1220 25"/><path d="M-20 55 C 220 25, 380 105, 620 65 S 1020 25, 1220 60"/><path d="M-20 90 C 240 60, 400 140, 640 100 S 1040 60, 1220 95"/><path d="M-20 125 C 260 95, 420 175, 660 135 S 1060 95, 1220 130"/><path d="M-20 160 C 240 135, 440 210, 680 170 S 1040 130, 1220 165"/><path d="M-20 195 C 220 175, 460 245, 700 205 S 1020 165, 1220 200"/></svg>';
  return t.content.firstChild;
};
// Only a real GitHub pull request link gets a GitHub label and button; any other agent-given link is shown as plain text.
const isPr = (ref) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(ref || '');
const refLine = (ref) => (isPr(ref) ? ext('Pull request', ref) : h('span', { class: 'mono muted', style: 'font-size:11px;word-break:break-all' }, 'Unverified link (not opened): ' + ref));
const ext = (label, href, extra = {}) => (href ? h('a', { class: 'ext', href, target: '_blank', rel: 'noopener', ...extra }, label) : null);
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
// Fees are in 6-decimal units of CCD or of the project's euro token (reports say which).
const ccd = (micro, cur = 'CCD') => `${+(micro / 1e6).toFixed(6)} ${cur || 'CCD'}`;
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const tierCls = { Proven: 'ok', Trusted: 'lav', New: 'neu', Blocked: 'bad' };
const decisionCls = { valid: 'ok', junk: 'bad', duplicate: 'neu', expired: 'warn' };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

// ---- state ---------------------------------------------------------------------------------------------------
const S = {
  me: null,          // GitHub login: { login, projects: [{id, repo}], installUrl } | null
  loginOn: false,    // the server offers "Log in with GitHub"
  token: '',         // maintainer token fallback (this tab only)
  projects: [],
  project: null,
  reports: [], stats: null, loaded: false, offline: false, authError: '',
  filter: 'open', kind: 'all', q: '',
  decisionState: {}, // report id -> 'sending' | {done} | {failed: msg} | 'conflict' | 'incomplete'
  confirmJunk: null,
  projOpen: false, userOpen: false,
};
try { S.token = sessionStorage.getItem('token') || ''; } catch {}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) } });
  } catch {
    S.offline = true;
    throw Object.assign(new Error('network'), { offline: true });
  }
  S.offline = false;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || res.statusText), { status: res.status, body });
  return body;
}
let toastTimer;
function toast(text) {
  $('#overlay').querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, h('span', { class: 'dot', style: 'background:#A6F07C;color:#141413' }, icon('check')), text);
  $('#overlay').append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2600);
}
const $ = (sel) => document.querySelector(sel);
// replaceChildren() would print null as text; drop empty slots first.
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const copy = (text, btn, label) => {
  navigator.clipboard?.writeText(text).then(() => { btn.textContent = 'Copied ✓'; setTimeout(() => (btn.textContent = label), 1500); }, () => prompt('Copy:', text));
};

// ---- routing: #queue, #report/ID, #owner/ACCOUNT, #activity, #settings, #how ----------------------------------
function route() {
  const [screen, arg] = location.hash.replace(/^#/, '').split('/');
  return { screen: screen || 'queue', arg: arg ? decodeURIComponent(arg) : null };
}
const go = (hash) => { location.hash = hash; };
addEventListener('hashchange', render);

// ---- loading -------------------------------------------------------------------------------------------------
async function init() {
  try {
    const res = await fetch('/auth/me');
    S.loginOn = res.status !== 404;
    if (res.ok) S.me = await res.json();
  } catch { S.offline = true; }
  if (S.me) S.projects = S.me.projects;
  let saved = null;
  try { saved = sessionStorage.getItem('project'); } catch {}
  S.project = S.projects.find((p) => p.id === saved)?.id || S.projects[0]?.id || (S.token ? saved || 'demo' : null);
  await load();
}
async function load() {
  S.authError = '';
  if (!S.project) { S.loaded = true; return render(); }
  try {
    const [q, stats] = await Promise.all([api(`/projects/${encodeURIComponent(S.project)}/reports`), api(`/projects/${encodeURIComponent(S.project)}/stats`)]);
    S.reports = q.reports;
    S.stats = stats;
    S.loadedAt = Date.now();
  } catch (e) {
    if (e.status === 401) S.authError = S.me ? 'Your login has ended (the server restarted). Log in again.' : S.token ? 'That token does not open this project.' : '';
    if (e.status === 401 && !S.me) S.token = '';
    if (e.status === 404) S.authError = `Project "${S.project}" was not found on this server.`;
    S.reports = [];
  }
  S.loaded = true;
  render();
}
const signedIn = () => !!S.me || !!S.token;
const canSeeQueue = () => signedIn() && S.project && !S.authError;

// ---- sidebar -------------------------------------------------------------------------------------------------
function renderSidebar(screen) {
  const p = S.projects.find((x) => x.id === S.project);
  const projLabel = p ? p.repo : S.project || 'No project';
  const box = $('#projectBox');
  put(box, 
    h('button', { type: 'button', 'aria-expanded': String(S.projOpen), onclick: () => { S.projOpen = !S.projOpen; render(); },
      style: 'width:100%;display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;border:0;background:var(--okSoft);box-shadow:inset 0 0 0 1px var(--navOnLine);color:var(--ink);cursor:pointer;text-align:left' },
      h('span', { style: 'flex:1;min-width:0' }, h('span', { class: 'muted', style: 'display:block;font-size:10px;letter-spacing:.1em' }, 'PROJECT'),
        h('span', { style: 'display:block;font-size:15px;font-weight:500;overflow-wrap:anywhere' }, projLabel)), '▾'),
    S.projOpen ? h('div', { class: 'menu', role: 'menu', style: 'top:calc(100% + 6px)' },
      S.projects.map((x) => h('button', { type: 'button', role: 'menuitem', class: 'nav-item' + (x.id === S.project ? ' nav-on' : ''), style: 'min-height:40px',
        onclick: () => { S.project = x.id; S.projOpen = false; try { sessionStorage.setItem('project', x.id); } catch {} S.loaded = false; S.decisionState = {}; go('queue'); load(); } }, h('span', { style: 'flex:1' }, x.repo))),
      S.me?.installUrl ? h('a', { class: 'nav-item', style: 'min-height:40px', href: S.me.installUrl, target: '_blank', rel: 'noopener' }, '+ Add a repository') : null,
      S.me ? h('a', { class: 'nav-item', style: 'min-height:40px', href: '/auth/github' }, 'Refresh my repositories') : null,
      !S.me ? h('div', { class: 'muted', style: 'font-size:12px;line-height:1.5;padding:8px 14px' }, 'Signed in with a maintainer token for this project.') : null) : null,
  );

  const open = S.reports.filter((r) => r.status === 'IN_QUEUE').length;
  const items = [['queue', 'Report queue', 'queue', open], ['explore', 'Explore', 'owner'], ['activity', 'Activity log', 'activity'], ['settings', 'Project settings', 'settings'], ['how', 'How it works', 'how'], ['/judges', 'Try it live (judges)', 'judge'], ['/status', 'Live status', 'status']];
  put($('#nav'), ...items.map(([id, label, ic, badge]) => {
    const on = screen === id || (id === 'queue' && screen === 'report') || (id === 'explore' && screen === 'owner');
    return h('a', { class: 'nav-item' + (on ? ' nav-on' : ''), href: id[0] === '/' ? id : '#' + id, 'aria-current': on ? 'page' : null },
      h('span', { class: 'nav-ico' }, icon(ic)), h('span', { style: 'flex:1' }, label),
      badge ? h('span', { style: 'min-width:22px;height:22px;padding:0 6px;box-sizing:border-box;border-radius:7px;background:var(--badge);color:var(--bg);font-size:12px;font-weight:600;display:grid;place-items:center' }, badge) : null);
  }));

  put($('#tools'), ...(S.token && !S.me ? [
    h('div', { class: 'eyebrow', style: 'margin-bottom:4px' }, 'Operator'),
    h('button', { type: 'button', class: 'nav-item', onclick: runExpire }, h('span', { class: 'nav-ico' }, icon('refund')), h('span', { style: 'flex:1' }, 'Run auto-refund')),
  ] : []));

  const who = S.me ? '@' + S.me.login : S.token ? 'Token session' : 'Not signed in';
  put($('#account'), 
    S.userOpen ? h('div', { class: 'menu', role: 'menu', style: 'bottom:calc(100% + 6px)' },
      h('div', { class: 'muted', style: 'font-size:12px;line-height:1.5;padding:8px 14px' }, S.me ? 'Logged in with GitHub. Your session ends after 8 hours or a server restart.' : 'The maintainer token is kept for this tab only. It never goes in the URL.'),
      signedIn() ? h('button', { type: 'button', role: 'menuitem', class: 'nav-item', style: 'min-height:40px;color:var(--bad)', onclick: signOut }, 'Sign out')
        : h('a', { class: 'nav-item', style: 'min-height:40px', href: '/auth/github' }, 'Log in with GitHub')) : null,
    h('button', { type: 'button', 'aria-expanded': String(S.userOpen), onclick: () => { S.userOpen = !S.userOpen; render(); },
      style: 'width:100%;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:14px;border:0;background:var(--surface2);color:var(--ink);cursor:pointer;text-align:left' },
      h('span', { style: 'width:30px;height:30px;border-radius:50%;background:#A6F07C;color:#141413;display:grid;place-items:center;font-size:12px;font-weight:600' }, (S.me?.login || 'M')[0].toUpperCase()),
      h('span', { style: 'flex:1;font-size:14px;font-weight:500' }, who), '▴'),
  );
  const crumbs = { queue: 'Report queue', report: 'Review report', owner: 'Owner record', explore: 'Explore', activity: 'Activity log', settings: 'Project settings', how: 'How it works' };
  put($('#crumb'), h('span', null, 'Workspace'), h('span', { 'aria-hidden': 'true' }, '/'), h('span', null, projLabel), h('span', { 'aria-hidden': 'true' }, '/'), h('span', { style: 'color:var(--ink)' }, crumbs[screen] || ''));
}
function signOut() {
  S.userOpen = false;
  if (S.me) return void fetch('/auth/logout', { method: 'POST' }).finally(() => location.reload());
  S.token = '';
  try { sessionStorage.removeItem('token'); } catch {}
  S.reports = [];
  render();
}
async function runExpire() {
  try { const r = await api('/admin/expire', { method: 'POST' }); toast(`Auto-refunded ${r.expired.length} report(s)`); load(); }
  catch (e) { toast(e.message); }
}

// ---- screens: sign-in, offline, no projects ------------------------------------------------------------------
function renderSignIn() {
  let tokenIn;
  return h('div', { style: 'display:flex;justify-content:center;padding-top:32px' },
    h('section', { class: 'card', style: 'width:100%;max-width:480px;padding:32px;display:flex;flex-direction:column;gap:16px', 'aria-label': 'Sign in' },
      h('h1', { class: 'serif', style: 'margin:0;font-size:40px;line-height:1' }, 'Open your inbox'),
      h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, 'Maintainers log in with GitHub. You see every repository you admin or maintain that has the app installed. No sign-up, no password.'),
      S.authError ? h('div', { role: 'alert', class: 'bad', style: 'border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.5' }, S.authError) : null,
      S.loginOn ? h('a', { class: 'pill pill-dark', href: '/auth/github' }, icon('github'), 'Log in with GitHub') : null,
      h('details', { open: !S.loginOn || null },
        h('summary', { class: 'muted', style: 'cursor:pointer;font-size:13px' }, 'Use a maintainer token instead'),
        h('div', { style: 'display:flex;flex-direction:column;gap:10px;margin-top:12px' },
          h('label', { class: 'label' }, 'Project ID', h('input', { class: 'input mono', id: 'projIn', value: S.project || 'demo' })),
          h('label', { class: 'label' }, 'Maintainer token', (tokenIn = h('input', { class: 'input mono', type: 'password', autocomplete: 'off' }))),
          h('button', { class: 'pill pill-line', type: 'button', onclick: () => {
            S.token = tokenIn.value.trim(); S.project = $('#projIn').value.trim();
            try { sessionStorage.setItem('token', S.token); sessionStorage.setItem('project', S.project); } catch {}
            load();
          } }, 'Unlock'))),
      h('a', { class: 'ownbtn', style: 'font:500 13px Inter,sans-serif', href: '#explore' }, 'Explore public agents and repositories without signing in ↗'),
      h('a', { class: 'ownbtn', style: 'font:500 13px Inter,sans-serif', href: '/judges' }, 'Judging? Run the full flow live, no wallet needed ↗'),
    ));
}
function renderOffline() {
  return h('section', { class: 'card', role: 'alert', style: 'max-width:640px;padding:32px;display:flex;flex-direction:column;gap:14px' },
    h('h1', { class: 'serif', style: 'margin:0;font-size:40px;line-height:1.05' }, "Can't reach the triage server"),
    h('p', { class: 'body', style: 'margin:0;font-size:14px;line-height:1.55' }, 'Decisions are saved on the server first, so nothing you decided is lost. Check that the server is running, then retry.'),
    h('div', null, h('button', { class: 'pill pill-dark', type: 'button', onclick: () => location.reload() }, 'Retry')));
}
function renderNoProjects() {
  return h('div', { style: 'display:flex;justify-content:center;padding-top:32px' },
    h('section', { class: 'card', style: 'width:100%;max-width:560px;padding:32px;display:flex;flex-direction:column;gap:16px' },
      h('h1', { class: 'serif', style: 'margin:0;font-size:40px;line-height:1.05' }, `Welcome, @${S.me.login}`),
      h('p', { class: 'muted', style: 'margin:0;font-size:15px;line-height:1.55' }, 'No repositories yet. Install the GitHub App on a repository you admin or maintain. It becomes a project with its own queue and submission address.'),
      h('ol', { class: 'body', style: 'margin:0;padding-left:20px;font-size:14px;line-height:1.8' }, h('li', null, 'Install the app on your repository.'), h('li', null, 'Come back and refresh.'), h('li', null, 'Paste the inbox line into SECURITY.md.')),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        S.me.installUrl ? h('a', { class: 'pill pill-dark', href: S.me.installUrl, target: '_blank', rel: 'noopener' }, icon('github'), 'Install the GitHub App') : null,
        h('a', { class: 'pill pill-line', href: '/auth/github' }, 'Refresh my repositories'))));
}

// ---- queue ---------------------------------------------------------------------------------------------------
function statusChip(r) {
  if (r.status === 'IN_QUEUE') return h('span', { class: 'chip warn' }, 'Open');
  if (r.status !== 'ANCHORED') return h('span', { class: 'chip lav' }, 'Sending');
  return h('span', { class: 'chip ' + decisionCls[r.decision] }, cap(r.decision));
}
function renderQueue() {
  const st = S.stats || {};
  const fees = st.fees || { New: 100, Trusted: 50, Proven: 0 };
  const open = S.reports.filter((r) => r.status === 'IN_QUEUE');
  const q = S.q.toLowerCase();
  const rows = S.reports.filter((r) =>
    (S.filter === 'all' || (S.filter === 'open') === (r.status === 'IN_QUEUE')) &&
    (S.kind === 'all' || r.kind === S.kind) &&
    (!q || `${r.title} #${r.id} agent #${r.agent_id} ${r.owner_account}`.toLowerCase().includes(q)));
  const txCount = S.reports.reduce((n, r) => n + !!r.payment_tx + !!r.payout_tx + !!r.anchor_tx, 0);
  const oldest = open.length ? Math.min(...open.map((r) => r.created_at)) : null;
  const seg = (list, cur, set) => h('div', { class: 'seg', role: 'group' }, list.map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(cur === v), onclick: () => { set(v); render(); } }, l)));
  const stat = (label, n, bar, note, dark) => h('div', { class: 'float stat', style: dark ? 'background:#141413;color:#fff' : '' },
    h('div', { class: dark ? '' : 'muted', style: 'font-size:13px' + (dark ? ';color:#C9C9C2' : '') }, label), h('div', { class: 'stat-n' }, n),
    h('div', { class: 'stat-bar', style: 'background:' + bar }), h('div', { class: dark ? '' : 'muted', style: 'font-size:12px;margin-top:8px' + (dark ? ';color:#C9C9C2' : '') }, note));
  return h('div', { style: 'display:flex;flex-direction:column;gap:24px' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:end;gap:20px;flex-wrap:wrap' },
      h('div', null, h('h1', { class: 'serif h1' }, 'Report queue'), h('p', { class: 'muted sub' }, 'A quieter inbox. A more accountable agent.')),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
        S.loadedAt ? h('span', { class: 'muted', style: 'font-size:12px' }, 'Updated ' + new Date(S.loadedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : null,
        h('button', { class: 'pill pill-line', type: 'button', disabled: S.refreshing || null, onclick: async () => {
          S.refreshing = true; render();
          const before = S.reports.filter((r) => r.status === 'IN_QUEUE').length;
          await load();
          S.refreshing = false; render();
          const now = S.reports.filter((r) => r.status === 'IN_QUEUE').length;
          toast(now > before ? `${now - before} new report${now - before > 1 ? 's' : ''}` : 'Up to date');
        } }, S.refreshing ? 'Refreshing…' : 'Refresh'),
        h('a', { class: 'pill pill-line', href: '#activity' }, 'Activity log'),
        open.length ? h('a', { class: 'pill pill-dark', href: '#report/' + open[0].id }, 'Review next ', h('span', { 'aria-hidden': 'true' }, '→')) : null)),
    h('section', { class: 'band', 'aria-label': 'Project stats' }, contour(),
      h('div', { style: 'padding:24px;display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:16px' },
        stat('Open reports', st.open ?? 0, '#A6F07C', 'Awaiting your decision', true),
        stat('Valid', st.valid ?? 0, '#AEB6FF', 'Fee refunded'),
        stat('Junk', st.junk ?? 0, '#F79A3B', 'Fee to public good'),
        stat('Duplicate', st.duplicate ?? 0, '#8DD9F0', 'Fee refunded'),
        stat('Expired', st.expired ?? 0, 'var(--line)', 'Auto-refunded'),
        stat('Public junk rate', st.junkRate == null ? '—' : Math.round(st.junkRate * 100) + '%', 'var(--neuBg)', 'Shown on your public stats. Junk given to blocked spammers is left out'))),
    h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px' },
      h('div', { class: 'card', style: 'padding:18px 20px' }, h('div', { style: 'font-size:14px;font-weight:600' }, open.length ? `Next up: ${open[0].title}` : 'Nothing waiting'),
        h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, open.length ? `${open[0].ownerTier} owner · ${ccd(open[0].fee_micro, open[0].currency)} refundable` : 'New reports appear here, best owners first.')),
      h('div', { class: 'card', style: 'padding:18px 20px' }, h('div', { style: 'font-size:14px;font-weight:600' }, oldest ? `Oldest open: ${ago(oldest)}` : 'No deadline running'),
        h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, 'Undecided reports auto-refund after 30 days. Never marked junk.')),
      h('div', { class: 'card', style: 'padding:18px 20px' }, h('div', { style: 'font-size:14px;font-weight:600' }, `${txCount} on-chain transactions`),
        h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, `Fees here: New ${fees.New} · Trusted ${fees.Trusted} · Proven ${fees.Proven} ${st.currency || 'CCD'}. `, h('a', { href: '#settings' }, 'Change')))),
    h('section', { class: 'card', style: 'overflow:hidden', 'aria-label': 'Reports' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 24px' },
        h('div', { style: 'display:flex;align-items:center;gap:16px;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Reports'),
          seg([['open', 'Open'], ['decided', 'Decided'], ['all', 'All']], S.filter, (v) => (S.filter = v)),
          seg([['all', 'All kinds'], ['security', 'Security'], ['bug', 'Bug']], S.kind, (v) => (S.kind = v))),
        h('label', { style: 'display:flex;align-items:center;gap:8px;height:40px;padding:0 14px;border-radius:999px;box-shadow:inset 0 0 0 1px var(--lineStrong);min-width:220px' },
          h('span', { class: 'sr' }, 'Search reports or agents'),
          h('input', { type: 'search', class: 'field', placeholder: 'Search title, agent or #id', value: S.q, oninput: (e) => { S.q = e.target.value; const pos = e.target.selectionStart; render(); const f = document.querySelector('input[type=search]'); f.focus(); f.setSelectionRange(pos, pos); } }))),
      h('div', { style: 'overflow-x:auto' }, h('div', { style: 'min-width:1120px' },
        h('div', { class: 'row th', style: 'background:var(--surface3);padding-top:12px;padding-bottom:12px' }, ['Report', 'Agent / owner', 'Fee', 'Status', 'Age', 'Your decision', 'On-chain proof'].map((t) => h('div', null, t))),
        rows.map((r) => h('div', { class: 'row', style: r.status === 'IN_QUEUE' ? 'background:var(--okSoft)' : '' },
          h('div', null,
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' }, h('span', { class: 'mono muted', style: 'font-size:12px' }, '#' + r.id), h('span', { class: 'chip neu' }, cap(r.kind)),
              r.severity ? h('span', { class: 'chip ' + (/high|critical/.test(r.severity) ? 'warn' : 'neu') }, cap(r.severity)) : null),
            h('a', { class: 'linkbtn', style: 'display:block;margin-top:8px;text-decoration:none', href: '#report/' + r.id }, r.title),
            r.ref ? h('div', { style: 'font-size:12px;margin-top:4px' }, refLine(r.ref)) : null),
          h('div', null, h('div', { style: 'font-size:14px;font-weight:500' }, 'Agent #' + r.agent_id),
            h('a', { class: 'ownbtn', style: 'display:inline-block;margin-top:4px', href: '#owner/' + r.owner_account }, short(r.owner_account) + ' ↗'),
            h('div', { style: 'display:flex;gap:6px;align-items:center;margin-top:8px;flex-wrap:wrap' }, h('span', { class: 'chip ' + tierCls[r.ownerTier] }, r.ownerTier),
              r.ownerIdentity?.verified ? h('span', { class: 'chip ok', title: 'Concordium ID proof: ' + r.ownerIdentity.proves }, 'ID ✓') : null,
              r.ownerCredential?.issued ? h('span', { class: 'chip lav', title: 'Holds a Verified Reporter credential (Concordium Web3 ID)' }, 'Credential') : null,
              r.badgeNow?.checked && !r.badgeNow.valid ? h('span', { class: 'chip bad', title: (r.badgeNow.issues || []).join('; ') }, 'Badge revoked') : null,
              h('span', { class: 'muted', style: 'font-size:12px' }, `${r.ownerRecord.validCount} valid · ${r.ownerRecord.junkCount} junk`))),
          h('div', null, h('div', { class: 'mono', style: 'font-size:14px' }, ccd(r.fee_micro, r.currency)), h('div', { class: 'muted', style: 'font-size:12px;margin-top:4px' }, r.fee_micro ? 'Refundable' : 'Proven: free')),
          h('div', null, statusChip(r)),
          h('div', null, h('div', { style: 'font-size:13px' }, ago(r.created_at))),
          h('div', null, r.status === 'IN_QUEUE'
            ? [h('a', { class: 'pill pill-dark pill-sm', href: '#report/' + r.id }, 'Review & decide'), h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Only you decide')]
            : h('div', { style: 'font-size:14px;font-weight:500' }, cap(r.decision || ''), r.status !== 'ANCHORED' ? h('div', { class: 'muted', style: 'font-size:12px' }, 'Finishing on-chain') : null)),
          h('div', { style: 'font-size:13px;display:flex;flex-direction:column;gap:6px' }, ext('Payment', r.links.payment),
            h('div', { style: 'display:flex;gap:12px' }, ext(r.decision === 'junk' ? 'Keep' : 'Refund', r.links.payout), ext('Anchor', r.links.anchor)),
            r.status === 'IN_QUEUE' ? h('span', { class: 'muted', style: 'font-size:12px' }, 'Payout and anchor after decision') : null))),
        !rows.length ? h('div', { style: 'padding:48px 24px;text-align:center;border-top:1px solid var(--line2)' },
          h('div', { class: 'serif', style: 'font-size:32px' }, !S.reports.length ? 'No reports yet' : S.filter === 'open' && !open.length ? 'All caught up' : 'Nothing matches'),
          h('p', { class: 'muted', style: 'margin:8px 0 16px;font-size:14px' }, !S.reports.length ? 'Share your inbox address in SECURITY.md so agents can find it.' : S.filter === 'open' && !open.length ? 'No open reports right now.' : 'Try another filter.'),
          S.reports.length ? h('button', { class: 'pill pill-line pill-sm', type: 'button', onclick: () => { S.filter = 'all'; S.kind = 'all'; S.q = ''; render(); } }, 'Show all reports')
            : h('a', { class: 'pill pill-line pill-sm', href: '#settings' }, 'Get the SECURITY.md line')) : null)),
      h('div', { class: 'muted', style: 'display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:14px 24px;border-top:1px solid var(--line2);font-size:12px' },
        h('span', null, `${rows.length} of ${S.reports.length} reports · Open first, then Proven → Blocked, oldest first`), h('span', null, 'Report text is plain text only'))));
}

// ---- review --------------------------------------------------------------------------------------------------
// Signs with the Concordium Browser Wallet, loaded only when a maintainer signs a decision.
async function wallet(account) {
  if (!window.concordiumHelpers) await new Promise((ok, no) => document.head.append(Object.assign(document.createElement('script'),
    { src: 'https://unpkg.com/@concordium/browser-wallet-api-helpers@3.3.0/lib/concordiumHelpers.min.js', onload: ok, onerror: () => no(new Error('could not load the Concordium Wallet helper')) })));
  const wallet = await concordiumHelpers.detectConcordiumProvider();
  if (!(await wallet.requestAccounts()).includes(account)) throw new Error(`connect your maintainer account ${account.slice(0, 8)}… in the wallet`);
  return wallet;
}
const walletSign = async (account, message) => (await wallet(account)).signMessage(account, message);
// Escrow reports: the decision is the maintainer's own transaction on the escrow contract, which pays the refund or the
// fund itself. The wallet shows the report number and decision before the maintainer approves.
async function walletDecideEscrow(r, decision) {
  const info = (S.escrowInfo ??= await api('/escrow'));
  const account = r.escrow.maintainer;
  const at = r.escrow.contract ?? info.contract; // the contract this report's fee is in (older reports: the first contract)
  return (await wallet(account)).sendTransaction(account, 2 /* contract update */,
    { amount: { microCcdAmount: 0n }, address: { index: BigInt(at.index), subindex: BigInt(at.subindex) }, receiveName: info.receiveName, maxContractExecutionEnergy: 30000n },
    { report: r.id, decision: { [cap(decision)]: [] } }, { type: 'parameter', value: info.decideSchema });
}
const signsDecisions = () => S.stats?.maintainerId?.verified && (S.stats.requireSigned || !S.noSign);

async function decide(r, decision) {
  S.confirmJunk = null;
  const body = decision ? { decision } : undefined;
  if (decision === 'duplicate') {
    const n = Number(prompt(`Report #${r.id} repeats which earlier report in this project (already decided valid)? Its number:`, '')?.replace('#', '').trim());
    if (!Number.isSafeInteger(n) || n <= 0 || n >= r.id) return toast('Duplicate needs the number of an earlier report');
    body.duplicateOf = n;
  }
  if (decision && r.escrow) {
    const stop = (msg) => { S.decisionState[r.id] = { failed: msg }; render(); };
    if (!r.escrow.deposit) return stop('The fee is still moving into the escrow contract. Try again in a minute.');
    if (!r.escrow.maintainer) return stop('No maintainer account is registered for this project in the escrow contract yet.');
    // The decide tx is kept until the inbox has it: a retry hands in the same tx instead of sending a second decide,
    // which would only fail on chain (already settled) and leave the report stuck in the queue.
    const key = `ari-decide-${r.id}`;
    const kept = JSON.parse(localStorage.getItem(key) || 'null');
    if (kept?.decision === decision) body.escrowTx = kept.tx;
    else if (r.escrow.settled) {
      const tx = prompt(`The escrow contract already settled report #${r.id} as ${r.escrow.settled}. Paste that decide transaction's hash (your Concordium Wallet's history):`, '')?.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(tx || '')) return stop('Needs the 64-character hash of the earlier decide transaction.');
      body.escrowTx = tx;
      body.decision = decision = r.escrow.settled;
    } else {
      toast('Approve the decision transaction in your Concordium Wallet');
      try { body.escrowTx = await walletDecideEscrow(r, decision); } catch (e) {
        return stop(`Not sent: ${e?.message || 'no Concordium Wallet found, or the transaction was cancelled'}. Nothing moved; try again.`);
      }
      localStorage.setItem(key, JSON.stringify({ decision, tx: body.escrowTx }));
    }
  } else if (decision && signsDecisions() && r.decisionMessages) {
    toast('Sign the decision in your Concordium Wallet');
    try { body.signature = await walletSign(S.stats.maintainerId.account, r.decisionMessages[decision] + (body.duplicateOf ? `\nduplicate of: ${body.duplicateOf}` : '')); } catch (e) {
      S.decisionState[r.id] = { failed: `Not sent: ${e?.message || 'no Concordium Wallet found, or signing was cancelled'}. Try again, or untick "Sign with my wallet" to decide unsigned.` };
      return render();
    }
  }
  S.decisionState[r.id] = 'sending';
  render();
  try {
    const res = await api(`/reports/${r.id}/decision`, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
    S.decisionState[r.id] = res.complete ? 'done' : 'incomplete';
    if (res.complete) toast(`Report #${r.id} decided and anchored`);
    localStorage.removeItem(`ari-decide-${r.id}`); // the inbox has the decide tx now
  } catch (e) {
    if (e.status === 400 || (e.status === 409 && /already decided/i.test(e.message || ''))) localStorage.removeItem(`ari-decide-${r.id}`); // that tx is no use: let the next try start fresh
    S.decisionState[r.id] = e.status === 409 && /already decided/i.test(e.message || '') ? 'conflict' : e.status === 401 ? { failed: 'Your login has ended. Log in again, then retry. The decision is saved if it got through.' }
      : { failed: body?.escrowTx && e.status !== 400 ? `${e.message} Your decide transaction ${body.escrowTx.slice(0, 10)}… is kept: clicking the same decision again hands it in, without a new wallet transaction.` : e.message };
  }
  await load();
}
function renderReview(id) {
  const i = S.reports.findIndex((r) => String(r.id) === id);
  const r = S.reports[i];
  if (!r) return h('div', { class: 'card', style: 'padding:32px' }, h('p', null, 'This report is not in the current project.'), h('a', { class: 'pill pill-line', href: '#queue' }, 'Back to queue'));
  const ds = S.decisionState[r.id];
  const fee = ccd(r.fee_micro, r.currency);
  const prev = S.reports[i - 1], next = S.reports[i + 1];
  const words = r.description.trim().split(/\s+/).length;
  const steps = [
    ['Submitted and paid', r.payment_tx ? `Fee ${fee} over x402` : 'Free (Proven tier)', r.links.payment, true],
    ...(r.escrow ? [['Fee held by the escrow contract', r.escrow.deposit ? 'Only the maintainer’s decision releases it' : 'Moving in…', r.escrow.deposit, !!r.escrow.deposit]] : []),
    ['Decision', r.decision ? cap(r.decision) + ' · saved' : 'Waiting for you', null, !!r.decision],
    [r.decision === 'junk' ? 'Fee kept for public good' : 'Fee refunded', r.payout_tx ? 'Transfer on Concordium' : r.fee_micro ? 'After the decision' : 'No fee to return', r.links.payout, !!r.payout_tx || (r.decision && !r.fee_micro)],
    ['Decision anchored', r.anchor_tx ? 'RegisterData on Concordium' : 'After the payout', r.links.anchor, r.status === 'ANCHORED'],
    ...(r.dispute_tx ? [['Disputed by the owner', 'On chain, from the owner’s account; counted on your public stats', r.links.dispute, true]] : []),
  ];
  const decided = r.status !== 'IN_QUEUE';
  const checks = 3 + !!r.ownerIdentity?.verified;
  return h('div', { style: 'display:flex;flex-direction:column;gap:24px' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap' },
      h('a', { class: 'pill pill-line pill-sm', href: '#queue' }, '← Back to queue'),
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: 'muted', style: 'font-size:13px' }, `${i + 1} of ${S.reports.length}`),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous report', disabled: !prev || null, onclick: () => go('report/' + prev.id) }, '‹'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next report', disabled: !next || null, onclick: () => go('report/' + next.id) }, '›'))),
    h('div', { style: 'display:flex;flex-wrap:wrap;gap:24px;align-items:start' },
      h('div', { style: 'flex:999 1 540px;min-width:0;display:flex;flex-direction:column;gap:24px' },
        h('article', { class: 'card', style: 'padding:32px' },
          h('div', { style: 'display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center' },
            h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' }, h('span', { class: 'mono muted', style: 'font-size:12px' }, 'REPORT #' + r.id), h('span', { class: 'chip neu' }, cap(r.kind)),
              r.severity ? h('span', { class: 'chip ' + (/high|critical/.test(r.severity) ? 'warn' : 'neu') }, cap(r.severity) + ' severity') : null),
            statusChip(r)),
          h('h1', { class: 'serif', style: 'margin:16px 0 0;font-size:44px;line-height:1.05;overflow-wrap:anywhere' }, r.title),
          h('div', { class: 'muted', style: 'font-size:13px;margin-top:12px' }, `Agent #${r.agent_id} · ${new Date(r.created_at).toLocaleString()}`),
          // PRs live on GitHub: read the diff, discuss and merge there. The decision here only settles the fee and the record.
          isPr(r.ref) ? h('div', { style: 'margin-top:20px;border-radius:14px;padding:16px;background:var(--surface2);display:flex;gap:14px;align-items:center;justify-content:space-between;flex-wrap:wrap' },
            h('div', { style: 'font-size:14px;line-height:1.5;flex:1 1 260px' }, h('b', { style: 'font-weight:600' }, 'This report vouches for a pull request.'), h('br'),
              h('span', { class: 'muted', style: 'font-size:13px' }, 'Read the code, comment and merge on GitHub. Your decision here sets the fee and the agent\'s record, and is posted to the PR.')),
            h('a', { class: 'pill pill-dark', href: r.ref, target: '_blank', rel: 'noopener' }, 'Open on GitHub ', h('span', { 'aria-hidden': 'true' }, '↗'))) : null,
          h('div', { class: 'untrusted' }, 'AGENT-SUBMITTED TEXT · UNTRUSTED · SHOWN AS PLAIN TEXT'),
          h('div', { class: 'body report-text' }, r.description),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:20px;align-items:center' },
            h('button', { type: 'button', class: 'copy', onclick: (e) => copy(r.description, e.target, 'Copy text') }, 'Copy text'),
            h('span', { class: 'muted', style: 'font-size:12px' }, `${words} words · copied as plain text`))),

        !decided && ds !== 'sending' ? h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:16px;box-shadow:0 0 0 2px var(--okLine)', 'aria-label': 'Your decision' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Your decision'), h('span', { class: 'chip ok' }, 'Human review only')),
          h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px' },
            h('button', { class: 'pill pill-dark pill-choice', type: 'button', onclick: () => decide(r, 'valid') }, h('span', null, 'Mark valid'), h('small', null, `Refund ${fee} · owner +1 valid`)),
            h('button', { class: 'pill pill-junk pill-choice', type: 'button', onclick: () => { S.confirmJunk = r.id; render(); } }, h('span', null, 'Mark as junk'), h('small', null, `${fee} to public good · +1 junk`)),
            h('button', { class: 'pill pill-line pill-choice', type: 'button', onclick: () => decide(r, 'duplicate') }, h('span', null, 'Duplicate'), h('small', null, `Refund ${fee} · no points`))),
          ds?.failed ? h('p', { role: 'alert', style: 'margin:0;font-size:13px;color:var(--bad)' }, ds.failed) : null,
          r.escrow ? h('p', { style: 'margin:0;font-size:13px;line-height:1.55' }, h('b', { style: 'font-weight:600' }, 'This fee is in the escrow contract. '),
            `Your decision is a transaction from the project's maintainer account ${(r.escrow.maintainer || '').slice(0, 8)}… in your Concordium Wallet (a little gas). The contract then pays the refund or the public-good fund itself. Nobody else can release it, not even this inbox's operator.`)
          : S.stats?.maintainerId?.verified ? h('label', { style: 'display:flex;gap:8px;align-items:center;font-size:13px' },
            h('input', { type: 'checkbox', checked: signsDecisions(), disabled: S.stats.requireSigned || null, onchange: (e) => { S.noSign = !e.target.checked; render(); } }),
            `Sign with my wallet (maintainer ID account ${S.stats.maintainerId.account.slice(0, 8)}…): the signature's hash goes into the on-chain anchor${S.stats.requireSigned ? '. Required for this project' : ''}`)
            : h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, h('a', { href: '#settings' }, 'Prove your maintainer ID'), ' to sign decisions with your Concordium Wallet.'),
          h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'Every decision is anchored on Concordium and shown on the owner\'s public record.' +
            (isPr(r.ref) ? ' Valid means "not slop", not "merged": merging stays your call on GitHub.' : ''))) : null,

        ds === 'conflict' ? h('section', { class: 'card', role: 'alert', style: 'padding:28px;display:flex;flex-direction:column;gap:14px;box-shadow:0 0 0 2px var(--badLine)' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('h2', { style: 'margin:0;font-size:20px;font-weight:500' }, 'Already decided differently'), h('span', { class: 'chip bad mono' }, '409')),
          h('p', { class: 'body', style: 'margin:0;font-size:14px;line-height:1.55' }, 'This report was decided in another session before yours went through. Your choice was not saved and nothing was paid.')) : null,

        ds === 'sending' ? h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:16px', 'aria-label': 'Sending on-chain' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('h2', { style: 'margin:0;font-size:20px;font-weight:500', role: 'status' }, 'Sending on-chain…'), h('span', { class: 'spin', 'aria-hidden': 'true' })),
          h('p', { class: 'body', style: 'margin:0;font-size:14px;line-height:1.55' }, 'This can take up to a minute: a payout, then an anchor. Your decision is saved first, so you can leave this page.')) : null,

        decided && r.status !== 'ANCHORED' && ds !== 'sending' ? h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:16px;box-shadow:0 0 0 2px var(--warnBg)', 'aria-label': 'Recovery' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:20px;font-weight:500' }, 'Decision saved. Not finished on-chain yet.'), h('span', { class: 'chip warn mono' }, r.status)),
          h('p', { class: 'body', style: 'margin:0;font-size:14px;line-height:1.55' }, ds?.failed ? 'Server said: ' + ds.failed : 'A transaction is still on its way or needs another try.'),
          h('div', { style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' }, h('button', { class: 'pill pill-dark', type: 'button', onclick: () => decide(r) }, 'Retry safely'),
            h('span', { class: 'muted', style: 'font-size:13px' }, 'Retry finishes the saved decision. It never pays twice.'))) : null,

        r.status === 'ANCHORED' ? h('section', { class: 'slab', style: 'padding:32px', 'aria-label': 'Decision anchored' },
          h('div', { style: 'display:flex;gap:16px;align-items:start' }, h('span', { class: 'dot', style: 'width:44px;height:44px;border-radius:13px;background:#A6F07C;color:#141413' }, icon('check')),
            h('div', { style: 'flex:1' }, h('h2', { class: 'serif', style: 'margin:0;font-size:38px;line-height:1' }, 'Decision anchored'),
              h('p', { style: 'margin:8px 0 0;font-size:15px;color:#C9C9C2' }, `Report #${r.id} · ${cap(r.decision)} · ${r.fee_micro ? (r.decision === 'junk' ? fee + ' to public good' : fee + ' refunded') : 'no fee'}` +
                (r.decision_signer ? ` · signed by maintainer ${r.decision_signer.slice(0, 8)}…` : '')))),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:24px' }, [['Payment', r.links.payment], [r.decision === 'junk' ? 'Keep' : 'Refund', r.links.payout], ['Anchor', r.links.anchor]]
            .filter(([, u]) => u).map(([l, u]) => h('a', { class: 'pill pill-ghost pill-sm', href: u, target: '_blank', rel: 'noopener' }, h('span', { class: 'ext' }, l)))),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:24px' },
            next ? h('a', { class: 'pill pill-white', href: '#report/' + next.id }, 'Next report →') : null,
            h('a', { class: 'pill pill-ghost', href: '#owner/' + r.owner_account }, 'View owner record'))) : null,

        h('section', { class: 'card', style: 'padding:28px', 'aria-label': 'Timeline' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Timeline'), h('span', { class: 'muted', style: 'font-size:12px' }, 'CCDExplorer · Testnet')),
          h('ol', { style: 'list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column;gap:14px' },
            steps.map(([label, sub, link, done]) => h('li', { style: 'display:flex;gap:14px;align-items:center' },
              h('span', { class: 'dot ' + (done ? 'ok' : ''), style: done ? '' : 'box-shadow:inset 0 0 0 1.5px var(--lineStrong)' }, done ? icon('check') : null),
              h('div', { style: 'flex:1' }, h('div', { style: 'font-size:14px;font-weight:500' + (done ? '' : ';color:var(--muted)') }, label), h('div', { class: 'muted', style: 'font-size:12px' }, sub)),
              ext('View', link, { style: 'font-size:12px' })))))),

      h('aside', { style: 'flex:1 1 340px;min-width:0;display:flex;flex-direction:column;gap:24px' },
        h('section', { class: 'band', style: 'padding:22px', 'aria-label': 'Why trust this submission' },
          h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
            h('h2', { class: 'serif', style: 'margin:0;font-size:30px;line-height:1.05;color:#fff' }, 'Why trust this submission?'),
            h('span', { class: 'chip', style: 'align-self:start;background:rgba(255,255,255,.92);color:#1C6B33' }, `${checks} accountability checks passed`),
            r.badgeNow?.checked && !r.badgeNow.valid ? h('div', { class: 'float', role: 'alert', style: 'padding:16px;background:var(--badSoft)' }, h('div', { style: 'font-size:14px;font-weight:600;color:var(--bad)' }, 'Badge no longer valid'),
              h('div', { class: 'body', style: 'font-size:12px;margin-top:4px' }, 'The agent was badged when it submitted, but the registry no longer confirms it' + (r.badgeNow.issues?.length ? ': ' + r.badgeNow.issues.join('; ') : '') + '. Your decision and the refund rules are unchanged.')) : null,
            h('div', { class: 'float check' }, h('span', { class: 'dot ok' }, icon('check')), h('div', { style: 'min-width:0;flex:1' },
              h('div', { style: 'font-size:14px;font-weight:600' }, 'Verified by Concordium'), h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, 'Badge was valid and owned by the signer when submitted'),
              h('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap' }, h('span', { class: 'mono muted', style: 'font-size:11px;word-break:break-all' }, r.badge),
                h('button', { type: 'button', class: 'copy', onclick: (e) => copy(r.badge, e.target, 'Copy') }, 'Copy')))),
            r.ownerIdentity?.verified ? h('div', { class: 'float check' }, h('span', { class: 'dot ok' }, icon('check')), h('div', null,
              h('div', { style: 'font-size:14px;font-weight:600' }, 'Verified human owner · Concordium ID'),
              h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, 'Zero-knowledge proof: ' + r.ownerIdentity.proves + ' · checked ' + new Date(r.ownerIdentity.verifiedAt).toLocaleDateString()))) : null,
            h('div', { class: 'float check' }, h('span', { class: 'dot lav' }, icon('check')), h('div', null, h('div', { style: 'font-size:14px;font-weight:600' }, 'Signature verified'),
              h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, r.signed_via === 'cis8-agent-key' ? "Agent's own key, linked to the owner with CIS-8" : r.signed_via === 'account' ? "Owner account's on-chain keys" : 'Owner signature (before signing method was recorded)'))),
            h('div', { class: 'float check' }, h('span', { class: 'dot warn' }, icon('check')), h('div', null, h('div', { style: 'font-size:14px;font-weight:600' }, r.fee_micro ? 'Fee paid · ' + fee : 'No fee · Proven tier'),
              h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, 'Refundable x402 payment · gas sponsored'), ext('View payment', r.links.payment, { style: 'font-size:12px;display:inline-block;margin-top:6px' }))),
            h('div', { class: 'float', style: 'padding:16px' },
              h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('div', { style: 'font-size:14px;font-weight:600' }, 'Owner track record'), h('span', { class: 'chip ' + tierCls[r.ownerTier] }, r.ownerTier)),
              h('div', { style: 'display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:12px;text-align:center' },
                [[r.ownerRecord.validCount, 'valid', 'background:var(--okSoft)'], [r.ownerRecord.junkCount, 'junk', ''], [r.ownerRecord.duplicateCount, 'duplicate', '']].map(([n, l, bg]) =>
                  h('div', { class: bg ? '' : 'soft', style: 'border-radius:10px;padding:8px 4px;' + bg }, h('div', { style: 'font-size:18px;font-weight:500' + (l === 'junk' ? ';color:var(--bad)' : '') }, n), h('div', { class: 'muted', style: 'font-size:11px' }, l)))),
              h('a', { class: 'ownbtn', style: 'font:500 13px Inter,system-ui,sans-serif;display:inline-block;margin-top:12px', href: '#owner/' + r.owner_account }, 'View public owner record ↗')))),
        h('section', { class: 'card', style: 'padding:22px', 'aria-label': 'Metadata' },
          h('h2', { style: 'margin:0 0 8px;font-size:16px;font-weight:600' }, 'Submission metadata'),
          h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Signing method'), h('span', null, r.signed_via === 'cis8-agent-key' ? 'CIS-8 agent key' : r.signed_via === 'account' ? 'Account key' : '—')),
          h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Policy'), h('span', null, 'v' + r.policy_version)),
          h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Fee'), h('span', { class: 'mono' }, ccd(r.fee_micro, r.currency))),
          h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Owner'), h('span', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: 'mono' }, short(r.owner_account)), h('button', { type: 'button', class: 'copy', onclick: (e) => copy(r.owner_account, e.target, 'Copy') }, 'Copy'))),
          r.ref ? h('div', { class: 'kv' }, h('span', { class: 'muted' }, isPr(r.ref) ? 'Vouches for' : 'Link'), refLine(r.ref)) : null,
          h('div', { class: 'kv', style: 'flex-direction:column;gap:6px' }, h('span', { class: 'muted' }, 'Content hash (SHA-256)'),
            h('span', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: 'mono', style: 'font-size:11px;word-break:break-all;flex:1' }, r.content_hash), h('button', { type: 'button', class: 'copy', onclick: (e) => copy(r.content_hash, e.target, 'Copy') }, 'Copy')))),
        h('section', { class: 'card', style: 'padding:22px' },
          h('h2', { class: 'serif', style: 'margin:0;font-size:26px;line-height:1.1' }, 'Identity is not a verdict.'),
          h('p', { class: 'muted', style: 'font-size:14px;line-height:1.55;margin:10px 0 0' }, 'These checks prove who is accountable, not that the report is right. There is no AI suggestion here on purpose. The call is yours.')))));
}
function renderJunkConfirm() {
  const r = S.reports.find((x) => x.id === S.confirmJunk);
  if (!r) return null;
  const close = () => { S.confirmJunk = null; render(); };
  return h('div', { class: 'modal-bg', onclick: (e) => e.target === e.currentTarget && close() },
    h('div', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'junk-title', class: 'float', style: 'width:100%;max-width:440px;padding:28px;display:flex;flex-direction:column;gap:16px' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('span', { class: 'dot bad', style: 'width:40px;height:40px;border-radius:12px' }, icon('warn')), h('span', { class: 'chip bad mono' }, 'CONFIRMATION')),
      h('h2', { id: 'junk-title', style: 'margin:0;font-size:22px;font-weight:500' }, `Mark report #${r.id} as junk?`),
      h('p', { class: 'body', style: 'margin:0;font-size:14px;line-height:1.55' }, 'This decision cannot be changed once saved.'),
      h('div', { style: 'border-radius:14px;padding:16px;background:var(--badSoft)' }, h('div', { style: 'font-size:14px;font-weight:600;color:var(--bad)' }, `${ccd(r.fee_micro, r.currency)} → public-good account`),
        h('div', { class: 'body', style: 'font-size:13px;line-height:1.5;margin-top:6px' }, 'The owner gets +1 junk on their public record. Three bad decisions can block the owner.')),
      h('div', { style: 'display:flex;gap:8px' }, h('button', { class: 'pill pill-line', type: 'button', style: 'flex:1', onclick: close }, 'Cancel'),
        h('button', { class: 'pill pill-red', type: 'button', style: 'flex:2', onclick: () => decide(r, 'junk') }, 'Confirm junk'))));
}

// ---- explore: every owner and repository on this inbox (public, no sign-in) ----------------------------------
let directory = null;
let exploreTab = 'owners';
let exploreQ = '';
function renderExplore(lookup) {
  if (!directory) {
    fetch('/directory').then((r) => r.json()).then((d) => { directory = d; render(); }, () => { directory = { error: true, owners: [], projects: [] }; render(); });
    return h('div', { class: 'muted', style: 'display:flex;gap:10px;align-items:center' }, h('span', { class: 'spin' }), 'Loading the public record…');
  }
  const d = directory;
  const q = exploreQ.toLowerCase();
  const owners = d.owners.filter((o) => !q || `${o.account} ${o.agents.map((a) => '#' + a).join(' ')} ${o.tier}`.toLowerCase().includes(q));
  const projects = d.projects.filter((p) => !q || `${p.name} ${p.id}`.toLowerCase().includes(q));
  const agents = new Set(d.owners.flatMap((o) => o.agents)).size;
  const decided = d.projects.reduce((n, p) => n + p.valid + p.junk + p.duplicate, 0);
  const stat = (label, n, bar, note) => h('div', { class: 'float stat' }, h('div', { class: 'muted', style: 'font-size:13px' }, label), h('div', { class: 'stat-n' }, n), h('div', { class: 'stat-bar', style: 'background:' + bar }), h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, note));
  const ownerCard = (o) => h('a', { class: 'card', href: '#owner/' + o.account, style: 'padding:20px;display:flex;flex-direction:column;gap:14px;text-decoration:none;color:var(--ink)' },
    h('div', { style: 'display:flex;gap:14px;align-items:center' },
      h('span', { class: o.tier === 'Blocked' ? 'bad' : o.idVerified ? 'ok' : 'neu', style: 'width:44px;height:44px;border-radius:13px;display:grid;place-items:center;flex:none' }, icon('shield')),
      h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'mono', style: 'font-size:14px;font-weight:500' }, short(o.account)),
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px' }, h('span', { class: 'chip ' + tierCls[o.tier] }, o.tier),
          o.idVerified ? h('span', { class: 'chip ok', title: 'Proved a verified human with Concordium ID' }, 'ID ✓') : null,
          o.credential ? h('span', { class: 'chip lav', title: 'Holds a Verified Reporter credential in their wallet' }, 'Credential') : null)),
      h('span', { class: 'mono', style: 'font-size:13px;text-align:right' }, o.nextFeeCcd == null ? 'blocked' : o.nextFeeCcd + ' CCD', h('div', { class: 'muted', style: 'font-size:11px;font-family:Inter,sans-serif' }, 'next fee'))),
    h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, o.agents.map((a) => h('span', { class: 'chip lav mono' }, 'Agent #' + a))),
    h('div', { style: 'display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;text-align:center' },
      [[o.validCount, 'valid', 'background:var(--okSoft)'], [o.junkCount, 'junk', ''], [o.duplicateCount, 'duplicate', '']].map(([n, l, bg]) =>
        h('div', { class: bg ? '' : 'soft', style: 'border-radius:10px;padding:8px 4px;' + bg }, h('div', { style: 'font-size:18px;font-weight:500' + (l === 'junk' && n ? ';color:var(--bad)' : '') }, n), h('div', { class: 'muted', style: 'font-size:11px' }, l)))),
    h('div', { class: 'muted', style: 'display:flex;justify-content:space-between;font-size:12px' }, h('span', { title: 'Counts above are decisions in trusted projects only' }, `${o.reports} report${o.reports === 1 ? '' : 's'}` +
      (o.reports > o.validCount + o.junkCount + o.duplicateCount ? ` (${o.reports - o.validCount - o.junkCount - o.duplicateCount} open or in untrusted projects, not counted)` : '') + ` · active ${ago(o.lastActivity)}`), h('span', { style: 'color:var(--link)' }, 'View record →')));
  const repoRow = (p) => h('div', { style: 'display:grid;grid-template-columns:2fr .6fr .6fr .6fr .6fr 1.2fr 1.3fr;gap:16px;padding:16px 24px;border-top:1px solid var(--line2);align-items:center;font-size:14px' },
    h('div', { style: 'min-width:0' }, p.repo ? h('a', { href: 'https://github.com/' + p.repo, target: '_blank', rel: 'noopener', class: 'ext', style: 'font-weight:500;overflow-wrap:anywhere' }, p.repo) : h('span', { style: 'font-weight:500' }, p.name),
      h('div', { style: 'display:flex;gap:6px;margin-top:6px;flex-wrap:wrap' }, h('span', { class: 'mono muted', style: 'font-size:11px' }, p.id),
        p.trusted ? h('span', { class: 'chip ok', title: 'Its decisions count toward reputation everywhere' }, 'Trusted') : h('span', { class: 'chip neu', title: 'Its decisions count only inside this project' }, 'Not yet trusted'),
        p.maintainerId?.verified ? h('span', { class: 'chip ok', title: 'A maintainer proved a verified human (Concordium ID)' }, 'Maintainer ID ✓') : null,
        p.requireSigned ? h('span', { class: 'chip lav', title: 'Every decision must be signed by the maintainer ID account' }, 'Signed decisions') : null)),
    h('div', null, p.open), h('div', null, p.valid), h('div', { style: p.junk ? 'color:var(--bad)' : '' }, p.junk, p.disputed ? h('div', { class: 'muted', style: 'font-size:11px', title: 'Owners who disputed a Junk from this project on chain' }, `${p.disputed} disputed`) : null), h('div', null, p.duplicate),
    h('div', null, p.junkRate == null ? h('span', { class: 'muted' }, '—') : [h('div', null, Math.round(p.junkRate * 100) + '%'), h('div', { style: 'height:6px;border-radius:4px;background:var(--neuBg);margin-top:6px' }, h('div', { style: `width:${Math.round(p.junkRate * 100)}%;height:6px;border-radius:4px;background:#F79A3B` }))]),
    h('div', null, h('div', { class: 'mono', style: 'font-size:12px' }, `${p.fees.New} / ${p.fees.Trusted} / ${p.fees.Proven} ${p.currency || 'CCD'}`),
      h('button', { type: 'button', class: 'copy', style: 'margin-top:6px', onclick: (e) => copy(`${location.origin}/projects/${encodeURIComponent(p.id)}/reports`, e.target, 'Copy submit URL') }, 'Copy submit URL')));
  return h('div', { style: 'display:flex;flex-direction:column;gap:24px' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:end;gap:20px;flex-wrap:wrap' },
      h('div', null, h('h1', { class: 'serif h1' }, 'The public record'),
        h('p', { class: 'muted sub', style: 'max-width:620px' }, 'Every agent owner and repository that has used this inbox. Anyone can check it, no sign-in. Report content never appears here.')), lookup),
    h('section', { class: 'band', 'aria-label': 'Totals' }, contour(),
      h('div', { style: 'padding:24px;display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:16px' },
        stat('Agent owners', d.owners.length, '#A6F07C', `${d.owners.filter((o) => o.idVerified).length} proved a verified human`),
        stat('Agents', agents, '#AEB6FF', 'Badged when they submitted'),
        stat('Repositories', d.projects.length, '#8DD9F0', `${d.projects.filter((p) => p.trusted).length} trusted`),
        stat('Decisions', decided, '#F79A3B', 'Anchored on Concordium once finished'))),
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap' },
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, [['owners', `Agents & owners (${d.owners.length})`], ['repos', `Repositories (${d.projects.length})`]]
        .map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(exploreTab === v), onclick: () => { exploreTab = v; render(); } }, l))),
      h('label', { style: 'display:flex;align-items:center;gap:8px;height:40px;padding:0 14px;border-radius:999px;box-shadow:inset 0 0 0 1px var(--lineStrong);min-width:240px;background:var(--surface)' },
        h('span', { class: 'sr' }, 'Filter'),
        h('input', { type: 'search', class: 'field', id: 'exploreQ', placeholder: exploreTab === 'owners' ? 'Filter by account, agent # or tier' : 'Filter by repository', value: exploreQ,
          oninput: (e) => { exploreQ = e.target.value; const pos = e.target.selectionStart; render(); const f = document.getElementById('exploreQ'); f.focus(); f.setSelectionRange(pos, pos); } }))),
    exploreTab === 'owners'
      ? (owners.length ? h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px' }, owners.map(ownerCard))
        : h('div', { class: 'card muted', style: 'padding:32px' }, d.owners.length ? 'No owner matches.' : 'No agents have used this inbox yet.'))
      : h('section', { class: 'card', style: 'overflow:hidden' }, h('div', { style: 'overflow-x:auto' }, h('div', { style: 'min-width:900px' },
          h('div', { class: 'th', style: 'display:grid;grid-template-columns:2fr .6fr .6fr .6fr .6fr 1.2fr 1.3fr;gap:16px;padding:12px 24px;background:var(--surface3)' },
            ['Repository', 'Open', 'Valid', 'Junk', 'Dup.', 'Junk rate (excl. blocked owners)','Fees (New / Trusted / Proven)'].map((t) => h('div', null, t))),
          projects.map(repoRow),
          !projects.length ? h('div', { class: 'muted', style: 'padding:24px;border-top:1px solid var(--line2)' }, 'No repository matches.') : null)),
          h('div', { class: 'muted', style: 'padding:14px 24px;border-top:1px solid var(--line2);font-size:12px' }, 'A trusted repository\'s decisions count toward reputation on every inbox project; others count only inside themselves.')));
}

// ---- owner record (public, no sign-in) ------------------------------------------------------------------------
const ownerCache = {};
function renderOwner(account) {
  let input;
  const pick = h('form', { style: 'display:flex;gap:8px;flex-wrap:wrap', onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); if (v) go('owner/' + v); } },
    (input = h('input', { class: 'input mono', placeholder: 'Owner account address', value: account || '', style: 'min-width:280px;flex:1', 'aria-label': 'Owner account address' })),
    h('button', { class: 'pill pill-dark', type: 'submit' }, 'Look up'));
  if (!account) return renderExplore(pick);
  const head = h('div', { style: 'display:flex;justify-content:space-between;align-items:end;gap:20px;flex-wrap:wrap' },
    h('div', null, h('a', { class: 'pill pill-line pill-sm', href: '#explore', style: 'margin-bottom:16px' }, '← Explore'),
      h('h1', { class: 'serif h1' }, 'Public owner record'), h('p', { class: 'muted sub' }, 'A transparent track record, without exposing report content. No sign-in required.')), pick);
  const rec = ownerCache[account];
  if (!rec) {
    fetch(`/owners/${encodeURIComponent(account)}/record?verify=1`).then((r) => r.json()).then((j) => { ownerCache[account] = j; render(); }, () => { ownerCache[account] = { error: 'Could not load this record' }; render(); });
    return h('div', { style: 'display:flex;flex-direction:column;gap:24px' }, head, h('div', { class: 'card', style: 'padding:24px;display:flex;gap:12px;align-items:center' }, h('span', { class: 'spin' }), 'Checking every decision against its on-chain anchor…'));
  }
  if (rec.error) return h('div', { style: 'display:flex;flex-direction:column;gap:24px' }, head, h('div', { class: 'card bad', style: 'padding:24px' }, rec.error));
  const agents = [...new Set(rec.decisions.map((d) => d.agentId))];
  const fees = { New: 100, Trusted: 50, Proven: 0 };
  const bad = rec.junkCount + rec.duplicateCount / 2;
  const uncounted = rec.decisions.filter((d) => d.decision && d.counts === false).length;
  const toTrusted = Math.max(0, 3 - rec.validCount), toProven = Math.max(0, 10 - rec.validCount);
  const progress = rec.tier === 'New' ? [rec.validCount / 3, `${toTrusted} more valid to reach Trusted`] : rec.tier === 'Trusted' ? [rec.validCount / 10, `${toProven} more valid to reach Proven`] : rec.tier === 'Proven' ? [1, 'Top tier: free submissions'] : [0, 'Blocked: too many bad decisions'];
  const stat = (label, n, bar, note, color) => h('div', { class: 'float stat' }, h('div', { class: 'muted', style: 'font-size:13px' }, label), h('div', { class: 'stat-n', style: color ? 'color:' + color : '' }, n), h('div', { class: 'stat-bar', style: 'background:' + bar }), h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, note));
  return h('div', { style: 'display:flex;flex-direction:column;gap:24px' }, head,
    h('section', { class: 'band', 'aria-label': 'Owner summary' }, contour(),
      h('div', { style: 'padding:24px;display:flex;flex-direction:column;gap:16px' },
        h('div', { style: 'display:flex;flex-wrap:wrap;gap:16px' },
          h('div', { class: 'float', style: 'flex:999 1 460px;min-width:0;padding:24px;display:flex;gap:20px;flex-wrap:wrap;align-items:start' },
            h('span', { class: rec.identity?.verified ? 'ok' : 'neu', style: 'width:60px;height:60px;border-radius:18px;display:grid;place-items:center;flex:none' }, icon('shield')),
            h('div', { style: 'flex:1;min-width:220px' },
              h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:26px;font-weight:500;letter-spacing:-0.02em' }, 'Owner account'),
                agents.map((a) => h('span', { class: 'chip lav mono' }, 'Agent #' + a))),
              h('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:12px;flex-wrap:wrap' }, h('span', { class: 'mono', style: 'font-size:13px;word-break:break-all' }, rec.ownerAccount),
                h('button', { type: 'button', class: 'copy', onclick: (e) => copy(rec.ownerAccount, e.target, 'Copy') }, 'Copy')),
              h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:14px' },
                rec.identity?.verified ? h('span', { class: 'chip ok', title: rec.identity.proves + ', valid until ' + new Date(rec.identity.validUntil).toLocaleDateString() }, 'Verified human · Concordium ID') : h('a', { class: 'chip neu', href: '/verify-owner' }, rec.identity?.expiredAt ? 'ID proof expired · renew ↗' : 'ID not proved yet · verify ↗'),
                rec.identity?.verified && rec.identity.onChain ? h('a', { class: 'chip ok', href: rec.identity.onChain.audit, target: '_blank', rel: 'noopener', title: 'Verify & Access: the proof request and its audit record are anchored on chain (hashes only)' }, 'ID proof receipt on-chain ↗') : null,
                h('span', { class: 'chip neu' }, `${rec.onChain?.valid ?? 0} valid confirmed on-chain`),
                uncounted ? h('span', { class: 'chip neu', title: 'Untrusted projects can’t build reputation; their decisions count only there' }, `${uncounted} decided in untrusted projects (not counted)`) : null,
                rec.credential?.issued ? h('a', { class: 'chip lav', href: rec.credential.transaction, target: '_blank', rel: 'noopener', title: 'Verified Reporter credential (Concordium Web3 ID), valid until ' + new Date(rec.credential.validUntil).toLocaleDateString() }, `Credential: ${rec.credential.validReports} valid ↗`)
                  : rec.validCount > 0 && rec.tier !== 'Blocked' ? h('a', { class: 'chip neu', href: '/claim-credential' }, 'Claim Verified Reporter credential ↗') : null))),
          h('div', { class: 'float', style: 'flex:1 1 300px;min-width:0;padding:24px' },
            h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('span', { class: 'mono muted', style: 'font-size:11px;letter-spacing:.06em' }, 'CURRENT TIER'), h('span', { class: 'chip neu mono' }, 'POLICY v3')),
            h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;margin-top:10px' }, h('span', { class: 'serif', style: 'font-size:48px;line-height:1' + (rec.tier === 'Blocked' ? ';color:var(--bad)' : '') }, rec.tier),
              h('span', { class: 'mono', style: 'font-size:20px' }, rec.nextFeeCcd == null ? '—' : rec.nextFeeCcd + ' CCD')),
            rec.idNeeded
              ? h('p', { style: 'font-size:13px;margin:12px 0 10px' }, `Earned ${rec.earnedTier}: `, h('a', { href: '/verify-owner' }, 'prove a verified human'), ` to pay its fee.`)
              : h('p', { class: 'muted', style: 'font-size:13px;margin:12px 0 10px' }, progress[1]),
            h('div', { style: 'height:8px;border-radius:4px;background:var(--neuBg)' }, h('div', { style: `width:${Math.round(Math.min(1, progress[0]) * 100)}%;height:8px;border-radius:4px;background:#A6F07C` })),
            h('p', { class: 'muted', style: 'font-size:12px;margin:10px 0 0' }, 'Default fees; a project may set its own.'))),
        h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:16px' },
          stat('Valid reports', rec.validCount, '#A6F07C', 'Human-confirmed'),
          stat('Junk reports', rec.junkCount, '#F79A3B', 'Fee to public good', 'var(--bad)'),
          stat('Duplicates', rec.duplicateCount, '#8DD9F0', 'Refunded, no points'),
          stat('Bad score', bad, 'rgba(247,154,59,.5)', 'junk + ½ × duplicates')))),
    h('div', { style: 'display:flex;flex-wrap:wrap;gap:24px;align-items:start' },
      h('div', { style: 'flex:999 1 540px;min-width:0;display:flex;flex-direction:column;gap:24px' },
        h('section', { class: 'card', style: 'overflow:hidden', 'aria-label': 'Decision history' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:22px 24px 14px' },
            h('div', null, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Decision history'), h('p', { class: 'muted', style: 'margin:6px 0 0;font-size:13px' }, 'Decisions across projects. Report content is never shared here.')),
            h('span', { class: 'chip ok' }, `${rec.decisions.filter((d) => d.verified).length} verified on chain`)),
          h('div', { style: 'overflow-x:auto' }, h('div', { style: 'min-width:640px' },
            h('div', { class: 'th', style: 'display:grid;grid-template-columns:1fr 1.2fr 1fr 1.2fr 1fr;gap:16px;padding:12px 24px;background:var(--surface3)' }, ['Report', 'Project / agent', 'Decision', 'Fee outcome', 'Public proof'].map((t) => h('div', null, t))),
            rec.decisions.map((d) => h('div', { style: 'display:grid;grid-template-columns:1fr 1.2fr 1fr 1.2fr 1fr;gap:16px;padding:16px 24px;border-top:1px solid var(--line2);font-size:14px;align-items:start' },
              h('div', null, h('div', { style: 'font-weight:500' }, 'Report #' + d.reportId), h('div', { class: 'muted', style: 'font-size:12px;margin-top:4px' }, cap(d.kind))),
              h('div', null, h('div', { style: 'overflow-wrap:anywhere' }, d.project), h('div', { class: 'mono muted', style: 'font-size:12px;margin-top:4px' }, 'Agent #' + d.agentId),
                d.counts === false ? h('div', { class: 'muted', style: 'font-size:11px;margin-top:4px' }, 'Untrusted project: counts only there') : null),
              h('div', null, d.decision ? h('span', { class: 'chip ' + decisionCls[d.decision] }, cap(d.decision)) : h('span', { class: 'chip warn' }, 'Open'), h('div', { class: 'muted', style: 'font-size:12px;margin-top:6px' }, d.status === 'ANCHORED' ? 'Anchored' : 'In progress')),
              h('div', null, ext(d.decision === 'junk' ? 'Fee kept' : 'Refunded', d.payout) || h('span', { class: 'muted' }, '—')),
              h('div', null, ext('View anchor', d.anchor) || h('span', { class: 'muted', style: 'font-size:13px' }, 'Waiting for anchor'),
                d.verified ? h('div', { style: 'margin-top:6px;display:flex;gap:6px;flex-wrap:wrap' }, h('span', { class: 'chip ok' }, '✓ Verified on chain'),
                  d.signatureVerified ? h('span', { class: 'chip lav', title: `Signed by the maintainer's ID account ${d.signedBy}` }, '✓ Signed by maintainer') : null,
                  d.signedBy && d.signatureVerified === false ? h('span', { class: 'muted', style: 'font-size:12px' }, d.verifyIssue) : null) : d.anchor && d.verifyIssue ? h('div', { class: 'muted', style: 'font-size:12px;margin-top:6px' }, d.verifyIssue) : null))),
            !rec.decisions.length ? h('div', { class: 'muted', style: 'padding:24px;border-top:1px solid var(--line2);font-size:14px' }, 'No decisions yet.') : null)),
          h('div', { class: 'muted', style: 'padding:14px 24px;border-top:1px solid var(--line2);font-size:13px' }, 'Each decision is anchored on Concordium using RegisterData and re-checked here against the chain.')),
        h('section', { class: 'slab', style: 'padding:28px' }, h('h2', { class: 'serif', style: 'margin:0;font-size:30px;line-height:1.05' }, 'Accountability without disclosure'),
          h('p', { style: 'margin:10px 0 0;font-size:14px;line-height:1.6;color:#C9C9C2;max-width:620px' }, 'This record shows decisions, agent IDs, project IDs and transaction links. Report titles, descriptions and maintainer credentials stay private.'))),
      h('aside', { style: 'flex:1 1 320px;min-width:0;display:flex;flex-direction:column;gap:24px' },
        h('section', { class: 'card', style: 'padding:24px' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, h('h2', { style: 'margin:0;font-size:17px;font-weight:600' }, 'Better reports. Lower fees.'), h('span', { class: 'chip neu mono' }, 'v3')),
          h('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-top:16px' },
            [['New', 'Everyone else · 1 open', fees.New + ' CCD', '#A6F07C'], ['Trusted', '3+ valid · ID proof · 5 open', fees.Trusted + ' CCD', '#AEB6FF'], ['Proven', '10+ valid, no recent junk · ID proof', fees.Proven + ' CCD', '#8DD9F0'], ['Blocked', '3+ bad and more bad than valid', 'No submissions', '#F79A3B']]
              .map(([n, rule, fee, bar]) => h('div', { style: 'display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:12px;' + (n === rec.tier ? 'background:var(--okSoft);box-shadow:inset 0 0 0 1px var(--okLine)' : 'background:var(--surface2)') },
                h('span', { style: `width:8px;height:32px;border-radius:4px;background:${bar}` }),
                h('div', { style: 'flex:1' }, h('div', { style: 'font-size:14px;font-weight:600' + (n === 'Blocked' ? ';color:var(--bad)' : '') }, n + (n === rec.tier ? ' · here' : '')), h('div', { class: 'muted', style: 'font-size:12px' }, rule)),
                h('span', { class: 'mono', style: 'font-size:13px' }, fee))))),
        h('section', { class: 'card', style: 'padding:24px' }, h('h2', { style: 'margin:0;font-size:17px;font-weight:600' }, 'What counts toward blocking?'),
          h('p', { class: 'body', style: 'margin:12px 0 0;font-size:14px;line-height:1.6' }, 'Bad = junk + ½ × duplicates. An owner is blocked at bad ≥ 3 and bad > valid overall, or bad ≥ 3 within the last 10 decisions.'),
          h('p', { class: 'muted', style: 'margin:10px 0 0;font-size:13px' }, 'Only decisions from trusted projects count everywhere, so nobody can farm a name in their own repo.')))));
}

// ---- activity log --------------------------------------------------------------------------------------------
function renderActivity() {
  const ev = [];
  for (const r of S.reports) {
    if (r.payment_tx) ev.push({ micro: r.fee_micro, t: r.created_at, kind: 'payment', label: `Fee received · report #${r.id}`, sub: `${ccd(r.fee_micro, r.currency)} from ${short(r.payer)} over x402`, tx: r.payment_tx, link: r.links.payment });
    if (r.payout_tx) ev.push({ micro: r.fee_micro, t: r.decided_at, kind: r.decision === 'junk' ? 'keep' : 'refund', label: `${r.decision === 'junk' ? 'Fee kept for public good' : 'Fee refunded'} · report #${r.id}`, sub: `${ccd(r.fee_micro, r.currency)} · ${cap(r.decision)}`, tx: r.payout_tx, link: r.links.payout });
    if (r.anchor_tx) ev.push({ t: r.decided_at + 1, kind: 'anchor', label: `Decision anchored · report #${r.id}`, sub: 'RegisterData on Concordium', tx: r.anchor_tx, link: r.links.anchor });
  }
  ev.sort((a, b) => b.t - a.t);
  const sum = (k) => ev.filter((e) => e.kind === k).reduce((n, e) => n + e.micro, 0);
  const color = { payment: '#A6F07C', refund: '#AEB6FF', keep: '#F79A3B', anchor: '#8DD9F0' };
  return h('div', { style: 'display:flex;flex-direction:column;gap:24px' },
    h('div', null, h('h1', { class: 'serif h1' }, 'Activity log'), h('p', { class: 'muted sub' }, 'Every on-chain step for this project, newest first. Each one opens in CCDExplorer.')),
    h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px' },
      [['Fees received', ccd(sum('payment')), '#A6F07C'], ['Refunded to owners', ccd(sum('refund')), '#AEB6FF'], ['Sent to public good', ccd(sum('keep')), '#F79A3B'], ['Decisions anchored', ev.filter((e) => e.kind === 'anchor').length, '#8DD9F0']]
        .map(([l, v, bar]) => h('div', { class: 'card stat' }, h('div', { class: 'muted', style: 'font-size:13px' }, l), h('div', { class: 'mono', style: 'font-size:24px;margin-top:6px' }, v), h('div', { class: 'stat-bar', style: 'background:' + bar })))),
    h('section', { class: 'card', style: 'overflow:hidden' },
      ev.map((e) => h('div', { style: 'display:flex;gap:16px;align-items:center;padding:16px 24px;border-top:1px solid var(--line2);flex-wrap:wrap' },
        h('span', { style: `width:10px;height:36px;border-radius:5px;background:${color[e.kind]};flex:none` }),
        h('div', { style: 'flex:1 1 260px;min-width:0' }, h('div', { style: 'font-size:14px;font-weight:500' }, e.label), h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, e.sub)),
        h('span', { class: 'mono muted', style: 'font-size:12px' }, e.tx.slice(0, 8) + '…'),
        h('span', { class: 'muted', style: 'font-size:12px;min-width:90px' }, ago(e.t)),
        h('a', { class: 'pill pill-line pill-sm', href: e.link, target: '_blank', rel: 'noopener' }, h('span', { class: 'ext' }, 'CCDExplorer')))),
      !ev.length ? h('div', { class: 'muted', style: 'padding:32px 24px;font-size:14px' }, 'No on-chain activity yet.') : null));
}

// ---- project settings ----------------------------------------------------------------------------------------
let settingsCache = null;
function renderSettings() {
  const url = `${location.origin}/projects/${encodeURIComponent(S.project)}/reports`;
  // Built at click time: the settings (with the inbox agent id agents should pin) load after this renders.
  const line = () => `AI agents: submit security and bug reports through our Accountable Report Inbox at ${url} (Verified by Concordium badge and a refundable review fee required; valid reports are refunded).` +
    (settingsCache?.inboxAgent ? ` Inbox agent: #${settingsCache.inboxAgent} (set INBOX_AGENT=${settingsCache.inboxAgent} so your agent pays no other inbox).` : '');
  const page = h('div', { style: 'display:flex;flex-direction:column;gap:24px' },
    h('div', null, h('h1', { class: 'serif h1' }, 'Project settings'), h('p', { class: 'muted sub' }, 'How agents find this inbox, and what a report costs.')));
  page.append(h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:14px' },
    h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Where agents submit'),
    h('div', { class: 'soft mono', style: 'border-radius:12px;padding:12px 14px;font-size:13px;overflow-wrap:anywhere' }, url),
    h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, 'Add this line to your repository\'s SECURITY.md so agents know the way in. Outsider pull requests get the same instructions from the GitHub App.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, h('button', { class: 'pill pill-dark', type: 'button', onclick: (e) => copy(line(), e.target, 'Copy SECURITY.md line') }, 'Copy SECURITY.md line'),
      S.me?.installUrl ? h('a', { class: 'pill pill-line', href: S.me.installUrl, target: '_blank', rel: 'noopener' }, 'Add another repository') : null)));
  const fees = h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:14px' }, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Fees'), h('div', { class: 'muted' }, 'Loading…'));
  page.append(fees);
  // Maintainer ID: the people deciding prove a verified human too (Concordium ID), shown on the public stats.
  const mid = h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:12px' }, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Maintainer ID'));
  page.append(mid);
  // Person-level bans: only owners whose ID proof links their accounts may submit here.
  const gate = h('section', { class: 'card', style: 'padding:28px;display:flex;flex-direction:column;gap:12px' });
  page.append(gate);
  const m = S.stats?.maintainerId;
  mid.append(m?.verified
    ? h('p', { class: 'body', style: 'margin:0;font-size:14px' }, '✓ A maintainer proved a verified human: ' + m.proves + '. Valid until ' + new Date(m.validUntil).toLocaleDateString() + `. Decisions are signed with this account (${m.account.slice(0, 8)}…) in your wallet; you can untick signing on any decision.`)
    : h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, 'Optional. Agents prove who stands behind them; you can too. Prove with your Concordium Wallet that a verified human maintains this project (zero-knowledge, nothing else revealed). It shows as "Maintainer ID ✓" on your public stats, and you can then sign each decision with that account, so your verdicts are provably yours. Without it, deciding works the same, just unsigned.'),
    h('div', null, h('a', { class: 'pill pill-line', href: '/verify-owner?project=' + encodeURIComponent(S.project) }, m?.verified ? 'Renew the proof' : 'Prove with my wallet')));
  const signSwitch = h('div');
  const escrowBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--line);padding-top:14px' });
  mid.append(signSwitch, escrowBox);
  const fill = (s) => {
    const inputs = {};
    const msg = h('p', { class: 'muted', style: 'margin:0;font-size:13px', role: 'status' });
    const save = async (body) => {
      try { const r = await api(`/projects/${encodeURIComponent(S.project)}/settings`, { method: 'PUT', body: JSON.stringify(body) }); settingsCache = 'currency' in body ? null : { ...s, fees: r.fees, requireId: r.requireId, requireSigned: r.requireSigned }; toast('currency' in body ? 'Currency switched' : 'requireId' in body || 'requireSigned' in body ? 'Saved' : 'Fees saved'); load(); }
      catch (e) { msg.textContent = e.message; msg.style.color = 'var(--bad)'; }
    };
    // Once a maintainer ID exists, the project can refuse unsigned decisions (shown publicly on its stats).
    if (m?.verified) put(signSwitch, h('label', { style: 'display:flex;gap:10px;align-items:center;font-size:14px' },
      h('input', { type: 'checkbox', checked: s.requireSigned, onchange: (e) => save({ requireSigned: e.target.checked }) }),
      'Require signed decisions: unsigned decisions are refused, and your public stats say so'));
    // Escrow: one way. The inbox registers the maintainer ID account in the contract; from then on only that account
    // can release this project's CCD fees (each decision is a wallet transaction).
    if (!s.escrow) escrowBox.remove();
    // The contract holds CCD only: a project charging the euro token keeps the inbox-held path until it switches back.
    else if (s.escrow.maintainer && s.currency !== 'CCD') put(escrowBox, h('strong', { style: 'font-size:15px' }, `Escrow: on, but not used while fees are in ${s.currency}`),
      h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, `The escrow contract <${s.escrow.contract.index},${s.escrow.contract.subindex}> holds CCD only. While this project charges ${s.currency}, the inbox account holds fees and decisions are one click. Switch fees to CCD above and new reports go into escrow, released only by ${s.escrow.maintainer.slice(0, 8)}… from the wallet. Agents see which applies in the 402 (escrow: true or false).`));
    else if (s.escrow.maintainer) put(escrowBox, h('strong', { style: 'font-size:15px' }, '✓ Fees are held in the escrow contract'),
      h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, `CCD fees wait in contract <${s.escrow.contract.index},${s.escrow.contract.subindex}>. Only ${s.escrow.maintainer.slice(0, 8)}… can release them: each decision is a transaction from that account in your wallet (a little gas). Not even the inbox’s operator can move them. This is permanent; only that account can hand the role on.`));
    else {
      const note = h('p', { class: 'muted', style: 'margin:0;font-size:13px', role: 'status' });
      const go = async (e) => {
        if (!confirm(`Hold this project’s CCD fees in the escrow contract? Only your maintainer ID account (${m.account.slice(0, 8)}…) will be able to release them, and every decision becomes a wallet transaction. This can’t be turned off.`)) return;
        e.target.disabled = true; note.style.color = ''; note.textContent = 'Registering you in the contract on chain (about 20 seconds)…';
        try { await api(`/projects/${encodeURIComponent(S.project)}/escrow`, { method: 'POST' }); settingsCache = null; toast('Escrow is on'); load(); }
        catch (err) { e.target.disabled = false; note.textContent = err.message; note.style.color = 'var(--bad)'; }
      };
      put(escrowBox, h('strong', { style: 'font-size:15px' }, 'Hold fees in escrow (optional)'),
        h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, 'Off: the inbox holds each fee and refunds it when you decide (one click). On: fees wait in a smart contract and only your maintainer ID account can release them, with a wallet transaction per decision. Agents see which before they pay. CCD fees only; permanent once on.'),
        m?.verified ? h('div', null, h('button', { class: 'pill pill-dark', type: 'button', onclick: go }, 'Turn on escrow')) : h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'Prove your maintainer ID above first: that account becomes the only one that can release fees.'),
        note);
    }
    if (s.idProofs) put(gate,
      h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Require an ID proof to submit'),
      h('p', { class: 'muted', style: 'margin:0;font-size:14px;line-height:1.55' }, 'When on, the owner of an agent must first prove their Concordium ID once with their document linked. Every account proven with the same document then shares one record, so a blocked owner stays blocked on a new account. The inbox keeps only a keyed hash of the document, never the number. Off by default: it adds a wallet step for every new agent.'),
      h('label', { style: 'display:flex;gap:10px;align-items:center;font-size:14px' },
        h('input', { type: 'checkbox', checked: s.requireId, onchange: (e) => save({ requireId: e.target.checked }) }), 'Only owners with a linked ID proof may submit'));
    else gate.remove();
    put(fees, 
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:18px;font-weight:600' }, 'Fees'), h('span', { class: 'chip neu' }, `Defaults ${s.defaults.New} / ${s.defaults.Trusted} / ${s.defaults.Proven} ${s.currency}`)),
      // Fee currency: CCD, or the inbox's euro token (a Protocol-Level Token) when it has one.
      s.euroToken ? h('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, h('span', { class: 'muted', style: 'font-size:13px' }, 'Agents pay in'),
        ['CCD', s.euroToken].map((c) => h('button', { type: 'button', class: 'pill pill-sm ' + (c === s.currency ? 'pill-dark' : 'pill-line'), 'aria-pressed': String(c === s.currency),
          onclick: () => c !== s.currency && confirm(`Charge new reports in ${c}? Fees reset to its defaults. Reports already waiting are refunded in what they paid.`) && save({ currency: c === 'CCD' ? 'CCD' : 'EUR' }) }, c)),
        h('span', { class: 'muted', style: 'font-size:12px' }, s.euroToken + ' is a euro token on Concordium (1 = €1).')) : null,
      h('form', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;align-items:end', onsubmit: (e) => { e.preventDefault(); save({ fees: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Number(i.value)])) }); } },
        ['New', 'Trusted', 'Proven'].map((t) => h('label', { class: 'label' }, t + ` (${s.currency})`, (inputs[t] = h('input', { class: 'input mono', type: 'number', min: '0', max: String(s.limits.feeMax), step: 'any', required: true, value: s.fees[t] })))),
        h('div', { style: 'display:flex;gap:8px' }, h('button', { class: 'pill pill-dark', type: 'submit' }, 'Save fees'), h('button', { class: 'pill pill-line', type: 'button', onclick: () => save({ fees: null }) }, 'Use defaults'))),
      msg,
      h('div', { class: 'soft', style: 'border-radius:14px;padding:4px 16px' },
        h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Rule'), h('span', null, 'New ≥ Trusted ≥ Proven: a better record never costs more')),
        h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Limits'), h('span', null, `New and Trusted ${s.limits.paidFeeMin}–${s.limits.feeMax} ${s.currency} · Proven 0–${s.limits.feeMax} ${s.currency}`)),
        h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Junk fees go to'), h('span', { class: 'mono', style: 'font-size:12px;overflow-wrap:anywhere;text-align:right' }, s.junkFeesGoTo || 'not set')),
        h('div', { class: 'kv' }, h('span', { class: 'muted' }, ''), h('span', { class: 'muted', style: 'font-size:12px' }, 'The public-good account is fixed by the inbox. Maintainers can\'t change it, so junk never pays the person deciding.'))));
  };
  if (settingsCache?.project === S.project) fill(settingsCache);
  else api(`/projects/${encodeURIComponent(S.project)}/settings`).then((s) => { settingsCache = { ...s, project: S.project }; fill(settingsCache); }, (e) => put(fees, h('div', { class: 'bad', style: 'border-radius:12px;padding:12px' }, e.message)));
  return page;
}

// ---- how it works (public) -----------------------------------------------------------------------------------
function renderHow() {
  const step = (n, t, p, bar) => h('div', { class: 'float', style: 'padding:22px' }, h('div', { style: 'height:6px;border-radius:4px;background:' + bar }), h('div', { class: 'mono muted', style: 'font-size:12px;margin-top:16px' }, n), h('div', { style: 'font-size:17px;font-weight:600;margin-top:4px' }, t), h('p', { class: 'muted', style: 'font-size:13px;line-height:1.55;margin:8px 0 0' }, p));
  return h('div', { style: 'display:flex;flex-direction:column;gap:24px' },
    h('div', null, h('h1', { class: 'serif h1' }, 'How it works'), h('p', { class: 'muted sub', style: 'max-width:640px' }, 'Unknown AI agents can submit, but only accountably. Every step is on Concordium testnet.')),
    h('section', { class: 'band' }, contour(), h('div', { style: 'padding:24px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px' },
      step('01', 'Verified owner', 'The agent holds a Verified by Concordium badge. Its owner can also prove a verified human with Concordium ID, revealing nothing else.', '#A6F07C'),
      step('02', 'Signed submission', 'Every report is signed with the owner account key, or a cross-chain agent key linked via CIS-8.', '#AEB6FF'),
      step('03', 'Refundable fee', 'A small fee over x402, gas paid by a sponsor. Better tiers pay less.', '#F79A3B'),
      step('04', 'Human decision, anchored', 'The maintainer marks valid, duplicate or junk. The decision is anchored with RegisterData.', '#8DD9F0'))),
    h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px' },
      [['Valid', 'Fee refunded. Owner +1 valid. Counts toward Trusted and Proven.', ''], ['Duplicate', 'Fee refunded, no points. Counts as half a bad decision.', ''], ['Junk', 'Fee goes to a public-good account. Owner +1 junk. Three bad can block the owner.', 'var(--bad)']]
        .map(([t, p, c]) => h('div', { class: 'card', style: 'padding:22px' }, h('div', { style: 'font-size:15px;font-weight:600;color:' + (c || 'inherit') }, t), h('p', { class: 'muted', style: 'font-size:13px;line-height:1.55;margin:6px 0 0' }, p)))),
    h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' }, h('a', { class: 'pill pill-dark', href: '/docs' }, 'Read the full docs →'), h('a', { class: 'pill pill-line', href: '#queue' }, 'Open the queue'), h('a', { class: 'pill pill-line', href: '/verify-owner' }, 'Verify an owner account'), h('a', { class: 'pill pill-line', href: '/judges' }, 'Try the full flow live'), h('a', { class: 'pill pill-line', href: '/status' }, 'Live status')));
}

// ---- render --------------------------------------------------------------------------------------------------
function render() {
  const { screen, arg } = route();
  renderSidebar(screen);
  const main = $('#main');
  let view;
  if (screen === 'owner' || screen === 'explore') view = renderOwner(screen === 'owner' ? arg : null);
  else if (screen === 'how') view = renderHow();
  else if (S.offline) view = renderOffline();
  else if (!S.loaded) view = h('div', { class: 'muted', style: 'display:flex;gap:10px;align-items:center' }, h('span', { class: 'spin' }), 'Loading…');
  else if (S.me && !S.projects.length) view = renderNoProjects();
  else if (!canSeeQueue()) view = renderSignIn();
  else if (screen === 'report') view = renderReview(arg);
  else if (screen === 'activity') view = renderActivity();
  else if (screen === 'settings') view = renderSettings();
  else view = renderQueue();
  put(main, view);
  $('#overlay').querySelector('.modal-bg')?.remove();
  if (S.confirmJunk) $('#overlay').append(renderJunkConfirm());
  for (const [id, t] of [['themeLight', 'light'], ['themeDark', 'dark']]) {
    const b = $('#' + id);
    b.setAttribute('aria-pressed', String(document.documentElement.className === 'theme-' + t));
    b.onclick = () => { window.setTheme(t); render(); };
  }
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.confirmJunk) { S.confirmJunk = null; render(); } });
render();
init();
