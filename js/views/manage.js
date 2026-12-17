// Setting the fleet up: vehicles, teams, plan codes, lockdowns, holidays,
// posting and item types, and the history of changes. Everyone in the team
// can do all of it. Who is in the team, and the published spreadsheet, are
// under Team and publishing.

import { get, post, put, del, qs } from '../api.js';
import { isAdmin, CATEGORY_LABELS, loadMeta } from '../state.js';
import { renderSheets } from './sheets.js';
import { $, html, toast, formDialog, confirmDialog, todayIso, addDays, fmtDate, contrast, plural } from '../util.js';

const TABS = [
  ['vehicles', 'Vehicles', false],
  ['spreadsheets', 'Spreadsheets', false],
  ['teams', 'Teams', true],
  ['codes', 'Plan codes', true],
  ['lockdowns', 'Lockdowns', true],
  ['holidays', 'Holidays', true],
  ['postings', 'Posting types', true],
  ['items', 'Item types', true],
  ['audit', 'History', true],
];

const swatch = (color) => html`<span class="swatch" style="background:${color}"></span>`;
const yes = (b) => (b ? 'Yes' : '');
const opt = (value, label, current) => html`<option value="${value}" ${String(current ?? '') === String(value) ? 'selected' : ''}>${label}</option>`;

export async function render(root, params) {
  const tabs = TABS.filter(([, , adminOnly]) => !adminOnly || isAdmin());
  const tab = tabs.some(([k]) => k === params[0]) ? params[0] : tabs[0][0];

  root.innerHTML = html`
    <section class="admin">
      <nav class="subtabs" aria-label="Manage">${tabs.map(([k, l]) => html`<a href="#/manage/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`)}</nav>
      <div class="admin-body"></div>
    </section>`;
  const body = $('.admin-body', root);

  const views = { vehicles, spreadsheets: renderSheets, teams, codes, lockdowns, holidays, postings, items, audit };
  const show = async () => {
    try { await views[tab](body); } catch (e) { body.innerHTML = html`<div class="empty">${e.message}</div>`; }
  };
  const onChanged = (e) => { if (e.detail.type === 'setup' && !document.querySelector('dialog[open]') && tab !== 'audit' && tab !== 'spreadsheets') show(); };
  addEventListener('fleet:changed', onChanged);
  body.innerHTML = '<div class="loading" aria-busy="true">Loading…</div>';
  await show();
  return () => removeEventListener('fleet:changed', onChanged);
}

/** A heading with an "add" button, then a table, wired to edit and delete. */
function listView(el, { title, intro, addLabel, onAdd, head, rows, empty, actions }) {
  el.innerHTML = html`
    <div class="toolbar"><div><h2>${title}</h2>${intro ? html`<p class="muted small">${intro}</p>` : ''}</div><div class="spacer"></div>
      ${addLabel ? html`<button class="btn btn-primary" data-add>${addLabel}</button>` : ''}</div>
    ${rows.length ? html`<div class="table-wrap"><table class="day-table">
      <thead><tr>${head.map((h) => html`<th>${h}</th>`)}<th></th></tr></thead>
      <tbody>${rows.map((r, i) => html`<tr class="${r.muted ? 'muted' : ''}">${r.cells.map((c) => html`<td>${c}</td>`)}
        <td class="row-btns">${actions.map(([key, label, show = () => true]) => (show(r.item) ? html`<button class="btn btn-sm" data-${key}="${i}">${label}</button>` : ''))}</td></tr>`)}</tbody>
    </table></div>` : html`<div class="empty">${empty}</div>`}`;
  el.onclick = (e) => {
    if (e.target.closest('[data-add]')) return onAdd();
    for (const [key, , , fn] of actions) {
      const b = e.target.closest(`[data-${key}]`);
      if (b) return fn(rows[Number(b.getAttribute(`data-${key}`))].item);
    }
  };
}

/** Run a change, say so, and redraw. */
const done = (redraw, message = 'Saved') => async () => {
  toast(message, 'success');
  await loadMeta().catch(() => {});
  redraw();
};

// ── Vehicles ─────────────────────────────────────────────────────────────
async function vehicles(el) {
  const [list, teamList] = await Promise.all([get('/vehicles?all=1'), get('/teams')]);
  const redraw = () => vehicles(el);
  const teamName = (id) => teamList.find((t) => t.id === id)?.name || '';
  const edit = (v) => formDialog(v ? `Vehicle ${v.fleetNumber}` : 'Add a vehicle', html`<div class="form-grid">
      <label>Fleet number<input name="fleetNumber" required maxlength="40" value="${v?.fleetNumber || ''}" /></label>
      <label>Registration<input name="registration" maxlength="20" value="${v?.registration || ''}" autocapitalize="characters" /></label>
      <label>Make<input name="make" maxlength="60" value="${v?.make || ''}" /></label>
      <label>Model<input name="model" maxlength="60" value="${v?.model || ''}" /></label>
      <label>Type<input name="vehicleType" maxlength="60" value="${v?.vehicleType || ''}" placeholder="e.g. Van, 4x4, HGV" /></label>
      <label>Identifier<input name="identifier" maxlength="40" value="${v?.identifier || ''}" placeholder="Your own reference, e.g. call sign or asset number" /></label>
      <label>Location<input name="location" maxlength="80" value="${v?.location || ''}" placeholder="e.g. North depot" /></label>
      <label>Team<select name="teamId">${opt('', 'No team', v?.teamId)}${teamList.map((t) => opt(t.id, t.name, v?.teamId))}</select></label>
      <label>In service from<input type="date" name="inServiceOn" value="${v?.inServiceOn || ''}" /></label>
      <label>Sort order<input type="number" name="sortOrder" min="0" value="${v?.sortOrder ?? 0}" /></label>
      <label class="check"><input type="checkbox" name="restricted" ${v?.restricted ? 'checked' : ''} /> Restricted: its registration, make and details are left out of the published spreadsheet</label>
      <label class="check"><input type="checkbox" name="active" ${v?.active === false ? '' : 'checked'} /> In the fleet (untick to retire it; its history is kept)</label>
      <label class="span2">Note<textarea name="note" rows="2" maxlength="1000">${v?.note || ''}</textarea></label>
    </div>`, async (f) => {
    if (v) await put(`/vehicles/${v.id}`, f);
    else await post('/vehicles', f);
    done(redraw)();
  }, { wide: true });
  listView(el, {
    title: 'Vehicles',
    intro: 'Vehicles are never deleted: retire one and its plan, bookings and items stay on record.',
    addLabel: 'Add a vehicle',
    onAdd: () => edit(null),
    head: ['Fleet no.', 'Registration', 'Make and model', 'Team', 'Restricted', 'Status'],
    rows: list.map((v) => ({
      item: v,
      muted: !v.active,
      cells: [v.fleetNumber, v.registration || '', [v.make, v.model].filter(Boolean).join(' '), teamName(v.teamId), yes(v.restricted), v.active ? 'In the fleet' : 'Retired'],
    })),
    empty: 'No vehicles yet.',
    actions: [['edit', 'Edit', undefined, edit]],
  });
}

// ── Teams ────────────────────────────────────────────────────────────────
async function teams(el) {
  const list = await get('/teams');
  const redraw = () => teams(el);
  const edit = (t) => formDialog(t ? t.name : 'Add a team', html`<div class="form-grid">
      <label class="span2">Name<input name="name" required maxlength="80" value="${t?.name || ''}" /></label>
      <label>Minimum available<input type="number" name="minAvailable" min="0" value="${t?.minAvailable ?? ''}" placeholder="No minimum" /></label>
      <label>Establishment<input type="number" name="establishment" min="0" value="${t?.establishment ?? 0}" /></label>
      <label>Colour<input type="color" name="color" value="${t?.color || '#1f4e79'}" /></label>
      <label>Sort order<input type="number" name="sortOrder" min="0" value="${t?.sortOrder ?? 0}" /></label>
    </div>`, async (f) => {
    if (t) await put(`/teams/${t.id}`, f);
    else await post('/teams', f);
    done(redraw)();
  });
  listView(el, {
    title: 'Teams',
    addLabel: 'Add a team',
    onAdd: () => edit(null),
    head: ['Team', 'Vehicles', 'Minimum available', 'Establishment'],
    rows: list.map((t) => ({
      item: t,
      cells: [html`${t.color ? swatch(t.color) : ''} ${t.name}`, t.vehicles, t.minAvailable ?? '', t.establishment || ''],
    })),
    empty: 'No teams yet. Add the teams vehicles are allocated to.',
    actions: [
      ['edit', 'Edit', undefined, edit],
      ['del', 'Delete', (t) => !t.vehicles, async (t) => {
        if (!(await confirmDialog(`Delete the team ${t.name}?`, 'Delete', true))) return;
        try { await del(`/teams/${t.id}`); done(redraw, 'Deleted')(); } catch (e) { toast(e.message, 'error'); }
      }],
    ],
  });
}

// ── Plan codes ───────────────────────────────────────────────────────────
async function codes(el) {
  const list = await get('/codes');
  const redraw = () => codes(el);
  const edit = (c) => formDialog(c ? `Code ${c.code}` : 'Add a plan code', html`<div class="form-grid">
      <label>Code<input name="code" required maxlength="12" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,11}" value="${c?.code || ''}" ${c ? 'disabled' : ''} /></label>
      <label>Label<input name="label" required maxlength="80" value="${c?.label || ''}" /></label>
      <label>Meaning<select name="category">${Object.entries(CATEGORY_LABELS).map(([k, l]) => opt(k, l, c?.category || 'duty'))}</select></label>
      <label>Colour<input type="color" name="color" value="${c?.color || '#d0d7de'}" /></label>
      <label>Sort order<input type="number" name="sortOrder" min="0" value="${c?.sortOrder ?? 0}" /></label>
      <label class="check"><input type="checkbox" name="private" ${c?.private ? 'checked' : ''} /> Private: shown as "Unavailable" in the published spreadsheet</label>
      <p class="span2 small muted">Only codes meaning "allocated to a duty" count a vehicle as available. An off-road reason's code (SVC, MOT, REP…) is what booking it in writes onto the plan.</p>
    </div>`, async (f) => {
    if (c) await put(`/codes/${encodeURIComponent(c.code)}`, f);
    else await post('/codes', f);
    done(redraw)();
  }, { wide: true });
  listView(el, {
    title: 'Plan codes',
    addLabel: 'Add a code',
    onAdd: () => edit(null),
    head: ['Code', 'Label', 'Meaning', 'Private'],
    rows: list.map((c) => ({
      item: c,
      cells: [html`<span class="chip" style="background:${c.color};color:${contrast(c.color)}">${c.code}</span>`, c.label, CATEGORY_LABELS[c.category], yes(c.private)],
    })),
    empty: 'No codes yet.',
    actions: [
      ['edit', 'Edit', undefined, edit],
      ['del', 'Delete', undefined, async (c) => {
        if (!(await confirmDialog(`Delete the code ${c.code}? This is refused while the plan still uses it.`, 'Delete', true))) return;
        try { await del(`/codes/${encodeURIComponent(c.code)}`); done(redraw, 'Deleted')(); } catch (e) { toast(e.message, 'error'); }
      }],
    ],
  });
}

// ── Lockdowns ────────────────────────────────────────────────────────────
async function lockdowns(el) {
  const [list, teamList] = await Promise.all([get(`/lockdowns${qs({ from: addDays(todayIso(), -90), to: addDays(todayIso(), 3000) })}`), get('/teams')]);
  const redraw = () => lockdowns(el);
  const edit = (l) => formDialog(l ? l.name : 'Add an operational lockdown', html`<div class="form-grid">
      <p class="span2 muted">While a lockdown lasts, routine work (servicing, repairs, bodyshop) needs a planner supervisor to book it in. Defects, recalls, collisions and MOTs are never held up.</p>
      <label class="span2">Name<input name="name" required maxlength="120" value="${l?.name || ''}" placeholder="e.g. Summer event cover" /></label>
      <label>First day<input type="date" name="start" required value="${l?.start || ''}" /></label>
      <label>Last day<input type="date" name="end" required value="${l?.end || ''}" /></label>
      <label class="span2">Applies to<select name="teamId">${opt('', 'All teams', l?.teamId)}${teamList.map((t) => opt(t.id, t.name, l?.teamId))}</select></label>
      <label class="span2">Note<textarea name="note" rows="2" maxlength="500">${l?.note || ''}</textarea></label>
    </div>`, async (f) => {
    if (l) await put(`/lockdowns/${l.id}`, f);
    else await post('/lockdowns', f);
    done(redraw)();
  });
  listView(el, {
    title: 'Operational lockdowns',
    intro: 'From three months ago onwards.',
    addLabel: 'Add a lockdown',
    onAdd: () => edit(null),
    head: ['Name', 'From', 'To', 'Teams'],
    rows: list.map((l) => ({ item: l, cells: [l.name, fmtDate(l.start), fmtDate(l.end), teamList.find((t) => t.id === l.teamId)?.name || 'All teams'] })),
    empty: 'No lockdowns.',
    actions: [
      ['edit', 'Edit', undefined, edit],
      ['del', 'Delete', undefined, async (l) => {
        if (!(await confirmDialog(`Delete the lockdown ${l.name}?`, 'Delete', true))) return;
        try { await del(`/lockdowns/${l.id}`); done(redraw, 'Deleted')(); } catch (e) { toast(e.message, 'error'); }
      }],
    ],
  });
}

// ── Public holidays ──────────────────────────────────────────────────────
async function holidays(el) {
  const from = addDays(todayIso(), -30);
  const to = addDays(todayIso(), 365 + 180);
  const plan = await get(`/plan${qs({ from, to })}`);
  const list = Object.entries(plan.holidays).map(([date, name]) => ({ date, name }));
  const redraw = () => holidays(el);
  const edit = (h) => formDialog(h ? fmtDate(h.date) : 'Add a public holiday', html`<div class="form-grid">
      <label>Date<input type="date" name="date" required value="${h?.date || ''}" ${h ? 'disabled' : ''} /></label>
      <label>Name<input name="name" required maxlength="80" value="${h?.name || ''}" /></label>
    </div>`, async (f) => {
    await put(`/holidays/${h ? h.date : f.date}`, { name: f.name });
    done(redraw)();
  });
  listView(el, {
    title: 'Public holidays',
    intro: 'Shown on the plan. From last month to eighteen months ahead.',
    addLabel: 'Add a holiday',
    onAdd: () => edit(null),
    head: ['Date', 'Name'],
    rows: list.map((h) => ({ item: h, cells: [fmtDate(h.date, 'long'), h.name] })),
    empty: 'No public holidays in this period.',
    actions: [
      ['edit', 'Rename', undefined, edit],
      ['del', 'Delete', undefined, async (h) => {
        try { await del(`/holidays/${h.date}`); done(redraw, 'Deleted')(); } catch (e) { toast(e.message, 'error'); }
      }],
    ],
  });
}

// ── Posting types ────────────────────────────────────────────────────────
async function postings(el) {
  const list = await get('/posting-types');
  const redraw = () => postings(el);
  const edit = (t) => formDialog(t ? t.name : 'Add a posting type', html`<div class="form-grid">
      <label>Name<input name="name" required maxlength="80" value="${t?.name || ''}" /></label>
      <label>Short code<input name="short" maxlength="6" value="${t?.short || ''}" /></label>
      <label>Colour<input type="color" name="color" value="${t?.color || '#d0d7de'}" /></label>
      <label>Sort order<input type="number" name="sortOrder" min="0" value="${t?.sortOrder ?? 0}" /></label>
      <label class="check"><input type="checkbox" name="active" ${t?.active === false ? '' : 'checked'} /> In use</label>
    </div>`, async (f) => {
    if (t) await put(`/posting-types/${t.id}`, f);
    else await post('/posting-types', f);
    done(redraw)();
  });
  listView(el, {
    title: 'Posting types',
    intro: 'What an available vehicle is doing on the day, set on the Day page.',
    addLabel: 'Add a type',
    onAdd: () => edit(null),
    head: ['Type', 'Short', 'In use'],
    rows: list.map((t) => ({ item: t, muted: !t.active, cells: [html`${swatch(t.color)} ${t.name}`, t.short || '', yes(t.active)] })),
    empty: 'No posting types.',
    actions: [['edit', 'Edit', undefined, edit]],
  });
}

// ── Tracked item types ───────────────────────────────────────────────────
async function items(el) {
  const list = await get('/asset-types');
  const redraw = () => items(el);
  const edit = (t) => formDialog(t ? t.name : 'Add an item type', html`<div class="form-grid">
      <label>Code<input name="code" required maxlength="12" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,11}" value="${t?.code || ''}" /></label>
      <label>Name<input name="name" required maxlength="80" value="${t?.name || ''}" /></label>
      <label>Warn this many days ahead<input type="number" name="warnDays" min="0" max="3660" value="${t?.warnDays ?? 60}" /></label>
      <label>Sort order<input type="number" name="sortOrder" min="0" value="${t?.sortOrder ?? 0}" /></label>
      <label class="check"><input type="checkbox" name="safetyCritical" ${t?.safetyCritical ? 'checked' : ''} /> Safety-critical: the vehicle is flagged unfit for duty when one expires</label>
      <label class="check"><input type="checkbox" name="active" ${t?.active === false ? '' : 'checked'} /> In use</label>
    </div>`, async (f) => {
    if (t) await put(`/asset-types/${t.id}`, f);
    else await post('/asset-types', f);
    done(redraw)();
  }, { wide: true });
  listView(el, {
    title: 'Tracked item types',
    addLabel: 'Add a type',
    onAdd: () => edit(null),
    head: ['Code', 'Name', 'Warning', 'Safety-critical', 'In use'],
    rows: list.map((t) => ({ item: t, muted: !t.active, cells: [t.code, t.name, plural(t.warnDays, 'day'), yes(t.safetyCritical), yes(t.active)] })),
    empty: 'No item types.',
    actions: [['edit', 'Edit', undefined, edit]],
  });
}

// ── History ──────────────────────────────────────────────────────────────────
async function audit(el) {
  const rows = [];
  const more = async () => {
    const before = rows.length ? rows[rows.length - 1].id : null;
    const page = await get(`/audit${qs({ limit: 200, before })}`);
    rows.push(...page);
    draw(page.length === 200);
  };
  const draw = (hasMore) => {
    el.innerHTML = html`
      <h2>History</h2>
      <p class="muted small">Every change since the last snapshot, newest first, with who made it. Older changes are folded into the snapshot.</p>
      <div class="table-wrap"><table class="day-table">
        <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
        <tbody>${rows.map((r) => html`<tr><td>${new Date(r.at).toLocaleString()}</td><td>${r.userName || ''}</td><td>${r.action}</td><td class="small muted">${plural(r.details?.records || 0, 'record')}</td></tr>`)}</tbody>
      </table></div>
      ${hasMore ? html`<p><button class="btn" data-more>Show older</button></p>` : ''}`;
    $('[data-more]', el)?.addEventListener('click', more);
  };
  await more();
}
