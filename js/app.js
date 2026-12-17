// The app shell: which fleet is open, the navigation, keeping in step with
// the team, and telling people when something needs their attention. Each tab
// is a view module loaded when first opened.

import { get, saveFile } from './api.js';
import { parseRoute, replaceRoute, onRoute, currentRoute } from './router.js';
import { state, loadMeta } from './state.js';
import { $, $$, html, toast, store as prefs, dialog, esc, fmtDate } from './util.js';
import { renderStart } from './views/start.js';
import { makeSnapshot } from './data/ops.js';
import { versionLabel, buildLabel } from './version.js';
import { initInstall, installMethod, onInstallChange, showInstallReminder } from './install.js';

const views = {
  plan: () => import('./views/plan.js'),
  day: () => import('./views/day.js'),
  offroad: () => import('./views/offroad.js'),
  items: () => import('./views/items.js'),
  tracker: () => import('./views/tracker.js'),
  manage: () => import('./views/manage.js'),
  sheets: () => import('./views/sheets.js'),
  team: () => import('./views/team.js'),
};

let session = null;
let onChanged = null;
let offInstall = null;
let cleanup = null;
let routeToken = 0;

async function route() {
  const token = ++routeToken;
  if (cleanup) {
    try { cleanup(); } catch { /* a view's own tidy-up failing must not stop navigation */ }
    cleanup = null;
  }
  if (!session) return;
  // Each page gets a fresh #view, so listeners a page added to it go with the
  // page. (Kept, they piled up: visiting the plan three times made one click
  // on "Apply pattern" open three dialogs.)
  const old = $('#view');
  if (!old) return;
  const view = old.cloneNode(false);
  old.replaceWith(view);
  let { name, params } = parseRoute();
  if (!views[name]) {
    replaceRoute('#/plan');
    ({ name, params } = parseRoute());
  }
  $$('[data-nav]').forEach((a) => {
    const on = a.dataset.nav === name;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.body.dataset.view = name;
  view.innerHTML = '<div class="loading" aria-busy="true">Loading…</div>';
  try {
    const mod = await views[name]();
    if (token !== routeToken) return;
    view.innerHTML = '';
    cleanup = (await mod.render(view, params, session)) || null;
  } catch (e) {
    if (token !== routeToken) return;
    console.error(e);
    view.innerHTML = '';
    view.append(Object.assign(document.createElement('div'), { className: 'empty', textContent: e.message }));
  }
}

function renderShell() {
  const u = state.user;
  const nav = [
    ['plan', 'Plan', '▦'],
    ['day', 'Day', '☀'],
    ['offroad', 'Off road', '⚑'],
    ['tracker', 'Tracker', '◷'],
    ['items', 'Items', '✓'],
    ['manage', 'Manage', '⚙'],
  ];
  const initials = u.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  const where = session.backend.kind === 'folder' ? `Team folder: ${session.backend.label}` : 'Kept in this browser only';
  $('#app').innerHTML = html`
    <header class="topbar">
      <a class="brand" href="#/plan" aria-label="Fleet home"><img src="icons/icon.svg" alt="" width="28" height="28" /><span>${state.meta.organisation.name}</span><small class="app-version" title="${buildLabel}">${versionLabel}</small></a>
      <nav class="tabs" aria-label="Main">
        ${nav.map(([k, label]) => html`<a href="#/${k}" data-nav="${k}">${label}<span class="nav-count" hidden></span></a>`)}
      </nav>
      <div class="spacer"></div>
      <button type="button" class="save-state" data-save="saved" aria-live="polite"><span class="dot" aria-hidden="true"></span><span class="save-word">Saved</span></button>
      <span class="sync-state small muted" aria-live="polite"></span>
      <details class="menu">
        <summary class="btn btn-ghost" aria-label="Menu"><span class="avatar">${initials}</span></summary>
        <div class="menu-pop">
          <div class="menu-head"><strong>${u.name}</strong><small>${where}</small><small>Fleet ${buildLabel}</small></div>
          <a class="menu-item" href="#/team">Team and publishing</a>
          <a class="menu-item" href="#/sheets">Spreadsheets: import and export</a>
          <button class="menu-item" data-act="backup">Download a backup</button>
          <button class="menu-item" data-act="switch">Open another fleet</button>
          <button class="menu-item" data-act="theme">Switch light / dark</button>
          <button class="menu-item" data-act="install" hidden>Install Fleet as an app</button>
        </div>
      </details>
    </header>
    <div id="banner" class="banner" role="status" hidden></div>
    <main id="view" tabindex="-1"></main>
    <nav class="bottom-nav" aria-label="Main">
      ${nav.map(([k, label, icon]) => html`<a href="#/${k}" data-nav="${k}"><span aria-hidden="true">${icon}</span>${label}<span class="nav-count" hidden></span></a>`)}
    </nav>`;

  const menu = $('.menu');
  menu.addEventListener('click', (e) => {
    if (e.target.closest('a.menu-item')) menu.open = false;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    menu.open = false;
    if (act === 'switch') switchFleet();
    else if (act === 'install') showInstallReminder({ force: true });
    else if (act === 'backup') downloadBackup();
    else if (act === 'theme') {
      const cur = document.documentElement.dataset.theme
        || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      prefs.set('theme', next);
    }
  });
  document.addEventListener('click', (e) => {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  });
  const installItem = $('[data-act=install]');
  const showInstallItem = () => { installItem.hidden = !installMethod(); };
  showInstallItem();
  offInstall?.();
  offInstall = onInstallChange(showInstallItem);
}

// ---- Drop-downs (<details class="dropdown">) close on a click outside, or Escape ----
document.addEventListener('pointerdown', (e) => {
  for (const d of document.querySelectorAll('details.dropdown[open]')) {
    if (!d.contains(e.target)) d.removeAttribute('open');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  for (const d of document.querySelectorAll('details.dropdown[open]')) {
    d.removeAttribute('open');
    d.querySelector('summary')?.focus();
  }
});

// ---- The off-road badge: vehicles off the road today ----
async function updateBadges() {
  try {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const current = await get('/offroad?scope=current');
    const n = new Set(current.filter((r) => r.actions.remove && r.start <= today).map((r) => r.vehicleId)).size;
    $$('[data-nav=offroad] .nav-count').forEach((el) => {
      el.hidden = !n;
      el.textContent = n || '';
      el.title = `${n} vehicle${n === 1 ? '' : 's'} off the road today`;
    });
  } catch { /* the badge just stays as it was */ }
}

// One banner at a time. `owner` says what raised it, so clearing one kind of
// problem (a save that worked) does not hide another (a publish that needs a click).
function setBanner(text, kind = '', { owner = 'save', action = null } = {}) {
  const b = $('#banner');
  if (!b) return;
  if (!text) {
    if (b.dataset.owner === owner) { b.hidden = true; b.textContent = ''; delete b.dataset.owner; }
    return;
  }
  b.hidden = false;
  b.textContent = text;
  b.dataset.kind = kind;
  b.dataset.owner = owner;
  if (action) {
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm banner-btn', textContent: action.label });
    btn.onclick = async () => {
      btn.disabled = true;
      try { await action.run(); } catch (e) { toast(e.message, 'error', 6000); } finally { btn.disabled = false; }
    };
    b.append(' ', btn);
  }
}

// ---- The save indicator: green saved, amber on its way, red not saved ----
const SAVE_WORD = { saved: 'Saved', pending: 'Saving…', saving: 'Saving…', failed: 'Not saved' };
function showSaveState({ state, at, error }) {
  const el = $('.save-state');
  if (!el) return;
  const folder = session?.backend.kind === 'folder';
  const time = at ? ` at ${at.toTimeString().slice(0, 5)}` : '';
  el.dataset.save = state === 'saving' ? 'pending' : state;
  $('.save-word', el).textContent = SAVE_WORD[state];
  const why = error ? ` (${error.message})` : '';
  el.title = (folder ? {
    saved: `All your changes are saved in the team folder${time}.`,
    pending: `Your latest changes are safe in this browser and about to be written to the team folder.`,
    saving: 'Writing your latest changes to the team folder…',
    failed: `Your latest changes could not be written to the team folder${why}. They are safe in this browser, and Fleet tries again every 15 seconds. Click to try now.`,
  } : {
    saved: `All your changes are saved in this browser${time}.`,
    pending: 'Saving your latest changes in this browser…',
    saving: 'Saving your latest changes in this browser…',
    failed: `Your latest changes could not be saved in this browser's storage${why}. Fleet tries again every 15 seconds; click to try now. If it keeps happening, download a backup from the menu.`,
  })[state];
  el.setAttribute('aria-label', `${SAVE_WORD[state]}. ${el.title}`);
}

function setSyncState(text) {
  const el = $('.sync-state');
  if (el) el.textContent = text;
}

// ---- Clashes: the same thing changed by two people at once ----
function describeClash(c) {
  const s = session.store.state;
  if (c.coll === 'alloc' || c.coll === 'post') {
    const [vid, date] = c.rec.split('|');
    const v = s.vehicles.get(vid);
    return `${c.coll === 'alloc' ? 'the plan' : 'the posting'} for ${v?.fleetNumber || 'a vehicle'} on ${fmtDate(date, 'dm')}`;
  }
  const r = s[c.coll]?.get(c.rec);
  const label = r?.fleetNumber || r?.name || r?.code || c.coll;
  return `the ${c.field} of ${label}`;
}

const show = (v) => (v == null || v === '' ? '(blank)' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function showClashes(clashes) {
  const me = session.store.me.id;
  const time = (iso) => new Date(iso).toTimeString().slice(0, 5);
  const rows = clashes.slice(0, 20).map((c, i) => {
    const mineLost = c.earlier.by === me;
    const other = session.store.memberName(mineLost ? c.later.by : c.earlier.by);
    const text = mineLost
      ? `${other} changed ${describeClash(c)} at ${time(c.later.at)}, just after you. Theirs (${show(c.later.value)}) is kept; yours was ${show(c.earlier.value)}.`
      : `${other} changed ${describeClash(c)} at ${time(c.earlier.at)}, just before you. Yours (${show(c.later.value)}) is kept; theirs was ${show(c.earlier.value)}.`;
    return `<li><p>${esc(text)}</p><button type="button" class="btn btn-sm" data-undo="${i}">${mineLost ? 'Put mine back' : 'Use theirs instead'}</button></li>`;
  }).join('');
  const d = dialog('Changed by two people at once', `<p class="muted">Nothing is lost: both changes are kept in the team folder. The later one is showing.</p><ul class="clash-list">${rows}</ul>`, {
    actions: '<button value="ok" class="btn btn-primary">OK</button>',
  });
  d.addEventListener('click', (e) => {
    const b = e.target.closest('[data-undo]');
    if (!b) return;
    const c = clashes[Number(b.dataset.undo)];
    session.store.commit('clash.choose', [[c.coll, c.rec, { [c.field]: c.earlier.value }]]);
    session.changed({ type: c.coll === 'alloc' ? 'plan' : c.coll === 'post' ? 'postings' : 'setup' }, 'local');
    b.replaceWith(Object.assign(document.createElement('span'), { className: 'small muted', textContent: 'Done' }));
  });
  d.closed.then(() => session.store.acknowledgeClashes(clashes));
}

// ---- Backups ----
function downloadBackup() {
  const { store } = session;
  const snap = makeSnapshot({ state: store.state, upTo: store.upTo, by: store.me.id });
  const name = `${state.meta.organisation.slug}-backup-${new Date().toISOString().slice(0, 10)}.json`;
  saveFile(name, JSON.stringify(snap), 'application/json');
  toast(`Saved ${name}`, 'success');
}

async function switchFleet() {
  removeEventListener('fleet:changed', onChanged);
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  await session?.stop();
  session = null;
  boot({ choose: true });
}

// ---- Opening ----
async function opened(s) {
  session = s;
  await loadMeta();
  renderShell();
  updateBadges();

  s.addEventListener('clashes', (e) => showClashes(e.detail));
  s.store.addEventListener('save-state', (e) => showSaveState(e.detail));
  showSaveState({ state: s.store.saveState, at: s.store.savedAt, error: s.store.saveError });
  $('.save-state').onclick = () => {
    if (s.store.saveState === 'failed' || s.store.saveState === 'pending') s.store.save().catch(() => {});
    else toast($('.save-state').title, 'info', 4000);
  };
  s.addEventListener('status', (e) => {
    const d = e.detail;
    if ('saveError' in d) {
      setBanner(d.saveError
        ? `Your changes could not be saved to the team folder (${d.saveError.message}). They are kept in this browser and will be saved when the folder can be written again.`
        : '', d.saveError ? 'warn' : '');
    }
    if (d.readError) setBanner(`The team folder cannot be read right now (${d.readError.message}). Check it is still synced, then reload.`, 'warn', { owner: 'read' });
    if (d.needsPermission) {
      setBanner(`${d.publishError.message}, so viewers see the latest plan.`, 'warn', {
        owner: 'publish',
        action: { label: 'Allow', run: async () => { if (await s.allowSaveLocation()) toast('Published', 'success'); } },
      });
    } else if (d.publishError) {
      setSyncState(d.publishError.name === 'NotFoundError' || /moved or deleted/.test(d.publishError.message)
        ? 'Spreadsheet not published - its file has been moved'
        : 'Spreadsheet not published - is it open in Excel on this computer?');
    }
    if (d.published || ('publishError' in d && !d.publishError)) setBanner('', '', { owner: 'publish' });
    if (d.published) setSyncState(`Published ${d.published.at.toTimeString().slice(0, 5)}`);
  });
  onChanged = (e) => {
    if (e.detail.type === 'setup') loadMeta().then(() => { $('.brand span').textContent = state.meta.organisation.name; }).catch(() => {});
    if (e.detail.type === 'offroad' || e.detail.source === 'remote') updateBadges();
    if (e.detail.source === 'remote') setSyncState(`Updated ${new Date().toTimeString().slice(0, 5)}`);
  };
  addEventListener('fleet:changed', onChanged);
  s.start();
  if (currentRoute() === '#/' || currentRoute() === '#/start') replaceRoute('#/plan');
  route();
}

async function boot(opts = {}) {
  document.body.dataset.view = 'start';
  await renderStart($('#app'), { onOpened: opened, ...opts });
}

onRoute(route);
initInstall();

const theme = prefs.get('theme');
if (theme) document.documentElement.dataset.theme = theme;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          toast('A new version of Fleet is available - reload to update', 'info', 8000);
        }
      });
    });
  }).catch(() => { /* no offline copy; the app still works */ });
}

// Exposed for the browser console while testing; nothing in the app uses it.
Object.defineProperty(window, 'fleetSession', { get: () => session });

boot();
