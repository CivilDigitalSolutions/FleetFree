// The plan: vehicles grouped by team down the side, dates across the top, and
// a code in each cell saying what the vehicle is doing that day. Each team's
// row counts the vehicles available against its minimum.
//
// Planners edit it like a spreadsheet: select cells (drag, shift-click or the
// arrow keys), then type a code, pick one from the palette, paste from a
// spreadsheet, or apply a repeating pattern. Everyone else can look.

import { get, put, post, patch, qs } from '../api.js';
import { state, isPlanner, codeInfo, CATEGORY_LABELS, teamName } from '../state.js';
import {
  $, $$, esc, html, toast, dialog, formDialog, addDays, eachDate, startOfWeek, todayIso,
  fmtDate, dayNum, isWeekend, contrast, debounce, store, daysBetween, plural,
} from '../util.js';

const SPANS = [
  [7, '1 week'],
  [14, '2 weeks'],
  [28, '4 weeks'],
  [56, '8 weeks'],
  [91, '13 weeks'],
];

export async function render(root) {
  const planner = isPlanner();
  const today = todayIso();
  const saved = store.get('plan', {});
  const v = {
    start: startOfWeek(today),
    span: SPANS.some(([d]) => d === saved.span) ? saved.span : (innerWidth < 700 ? 14 : 28),
    teams: Array.isArray(saved.teams) ? saved.teams : [],
    q: '',
    showItems: saved.showItems ?? false, // a column per item type, as Duty Planning shows accreditations
    itemFilter: typeof saved.itemFilter === 'string' ? saved.itemFilter : '', // '', 'attention', 'none' or 't:<type id>'
  };
  const persist = () => store.set('plan', { span: v.span, teams: v.teams, showItems: v.showItems, itemFilter: v.itemFilter });

  let data = null;
  let dates = [];
  let cells = new Map(); // "vehicleId|date" -> { c, n }
  let rows = []; // vehicles in display order; the selection's row index
  let cellEls = []; // td.c, at r * dates.length + c
  let rowOf = new Map();
  let colOf = new Map();
  let sel = null; // { r0, c0, r1, c1 }
  let selected = [];
  let dragging = false;
  let extendMode = false;
  let typed = '';
  const undo = [];

  root.innerHTML = html`
    <section class="plan">
      <div class="toolbar">
        <div class="group">
          <button class="btn icon-btn" data-act="prev" aria-label="Earlier">‹</button>
          <button class="btn" data-act="today">Today</button>
          <button class="btn icon-btn" data-act="next" aria-label="Later">›</button>
          <input type="date" class="date-jump" aria-label="Go to date" />
          <span class="range-label"></span>
        </div>
        <div class="group">
          <select data-f="span" aria-label="Period shown">${SPANS.map(([d, l]) => html`<option value="${d}">${l}</option>`)}</select>
          <details class="dropdown team-filter">
            <summary class="btn">Teams</summary>
            <div class="dropdown-pop"></div>
          </details>
          <details class="dropdown item-filter">
            <summary class="btn">Items</summary>
            <div class="dropdown-pop">
              <label class="check"><input type="checkbox" data-f="showItems" /> Show item columns</label>
              <label class="item-filter-sel">Vehicles to show<select data-f="itemFilter"></select></label>
            </div>
          </details>
          <input type="search" placeholder="Fleet no. or registration" data-f="q" aria-label="Find a vehicle" />
          <button class="btn" data-act="legend">Key</button>
          ${planner ? html`<button class="btn" data-act="pattern">Apply pattern…</button>` : ''}
        </div>
      </div>
      <div class="grid-wrap" tabindex="0" aria-label="Fleet plan"><table class="grid"></table></div>
      <div class="sheet" hidden></div>
    </section>`;

  const wrap = $('.grid-wrap', root);
  const table = $('.grid', root);
  const sheet = $('.sheet', root);
  $('[data-f=span]', root).value = String(v.span);

  // ---- toolbar ----
  const renderTeamFilter = () => {
    const teams = data?.teams || [];
    $('.team-filter .dropdown-pop', root).innerHTML = html`
      <label class="check"><input type="checkbox" value="" ${v.teams.length ? '' : 'checked'} /> All teams</label>
      ${teams.map((t) => html`<label class="check"><input type="checkbox" value="${t.id}" ${v.teams.includes(t.id) ? 'checked' : ''} /> ${t.name}</label>`)}`;
    $('.team-filter summary', root).textContent = v.teams.length ? `Teams (${v.teams.length})` : 'All teams';
  };
  const renderItemFilter = () => {
    const types = data?.itemTypes || [];
    if (v.itemFilter.startsWith('t:') && data && !types.some((t) => `t:${t.id}` === v.itemFilter)) v.itemFilter = '';
    $('[data-f=showItems]', root).checked = v.showItems;
    $('[data-f=itemFilter]', root).innerHTML = html`
      <option value="">All vehicles</option>
      <option value="attention">With an item expired or due soon</option>
      <option value="none">Carrying no items</option>
      ${types.map((t) => html`<option value="t:${t.id}">Carrying ${t.name}</option>`)}`;
    $('[data-f=itemFilter]', root).value = v.itemFilter;
    const sum = $('.item-filter summary', root);
    sum.textContent = v.itemFilter ? 'Items (filtered)' : v.showItems ? 'Items (shown)' : 'Items';
    sum.classList.toggle('on', !!(v.showItems || v.itemFilter));
  };
  $('.item-filter', root).addEventListener('change', (e) => {
    if (e.target.dataset.f === 'showItems') v.showItems = e.target.checked;
    else if (e.target.dataset.f === 'itemFilter') v.itemFilter = e.target.value;
    renderItemFilter();
    persist();
    draw();
  });
  $('.team-filter', root).addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) v.teams = [];
    else {
      const id = Number(val);
      v.teams = e.target.checked ? [...new Set([...v.teams, id])] : v.teams.filter((x) => x !== id);
    }
    renderTeamFilter();
    persist();
    draw();
  });
  $('[data-f=span]', root).addEventListener('change', (e) => {
    v.span = Number(e.target.value);
    persist();
    load();
  });
  $('[data-f=q]', root).addEventListener('input', debounce((e) => {
    v.q = e.target.value.trim().toLowerCase().replace(/\s+/g, '');
    draw();
  }, 150));
  $('.date-jump', root).addEventListener('change', (e) => {
    if (e.target.value) {
      v.start = startOfWeek(e.target.value);
      load();
    }
  });
  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'prev') shift(-1);
    else if (act === 'next') shift(1);
    else if (act === 'today') {
      v.start = startOfWeek(today);
      load().then(scrollToToday);
    } else if (act === 'legend') showLegend();
    else if (act === 'pattern') showPattern();
    const itemCell = e.target.closest('[data-vehicle-items]');
    if (itemCell) location.hash = `#/items/${itemCell.dataset.vehicleItems}`;
    const veh = e.target.closest('[data-vehicle]');
    if (veh) showVehicle(Number(veh.dataset.vehicle));
  });
  const shift = (dir) => {
    v.start = addDays(v.start, dir * (v.span >= 28 ? 28 : v.span));
    load();
  };

  // ---- data ----
  async function load({ quiet = false } = {}) {
    const from = v.start;
    const to = addDays(v.start, v.span - 1);
    if (!quiet) table.innerHTML = '<tbody><tr><td class="loading">Loading…</td></tr></tbody>';
    try {
      data = await get(`/plan${qs({ from, to })}`);
      cells = new Map(data.allocations.map(([vid, d, c, n]) => [`${vid}|${d}`, n ? { c, n } : { c }]));
      dates = eachDate(data.from, data.to);
      $('.range-label', root).textContent = `${fmtDate(from, 'dm')} – ${fmtDate(to, 'dmy')}`;
      $('.date-jump', root).value = from;
      renderTeamFilter();
      renderItemFilter();
      draw({ keepSel: quiet });
    } catch (e) {
      table.innerHTML = html`<tbody><tr><td class="empty">${e.message}</td></tr></tbody>`;
    }
  }
  const reloadSoon = debounce(() => load({ quiet: true }), 400);

  const styleCache = new Map();
  const cellStyle = (code) => {
    let st = styleCache.get(code);
    if (!st) {
      const info = codeInfo(code);
      st = `background:${info.color};color:${contrast(info.color)}`;
      styleCache.set(code, st);
    }
    return st;
  };

  /** Teams and their vehicles, as filtered. Vehicles with no team come last. */
  function groups() {
    const itemsOk = (veh) => {
      if (!v.itemFilter) return true;
      const per = data.items?.[veh.id] || {};
      if (v.itemFilter === 'attention') return Object.values(per).some((p) => p.status === 'expired' || p.status === 'due');
      if (v.itemFilter === 'none') return !Object.keys(per).length;
      return !!per[v.itemFilter.slice(2)];
    };
    const match = (veh) => itemsOk(veh) && (!v.q
      || veh.fleetNumber.toLowerCase().replace(/\s+/g, '').includes(v.q)
      || (veh.registration || '').toLowerCase().includes(v.q));
    const teams = data.teams.filter((t) => !v.teams.length || v.teams.includes(t.id));
    const out = teams.map((t) => ({ team: t, vehicles: data.vehicles.filter((x) => x.teamId === t.id && match(x)) }));
    if (!v.teams.length) {
      const loose = data.vehicles.filter((x) => x.teamId == null && match(x));
      if (loose.length) out.push({ team: null, vehicles: loose });
    }
    return out.filter((g) => g.vehicles.length || (!v.q && !v.itemFilter && g.team));
  }

  const locksOn = (d, teamId) => data.lockdowns.filter(
    (l) => l.start <= d && l.end >= d && (l.teamId == null || teamId === undefined || l.teamId === teamId),
  );

  // Days before archivedBefore come from the archive files: shown, not edited.
  const isArchived = (d) => !!data.archivedBefore && d < data.archivedBefore;

  function cellHtml(veh, d, r, c) {
    const a = cells.get(`${veh.id}|${d}`);
    let cls = 'c';
    if (isWeekend(d)) cls += ' we';
    if (d === today) cls += ' td';
    if (data.holidays[d]) cls += ' ph';
    if (isArchived(d)) cls += ' arch';
    if (!a) return `<td class="${cls}" data-r="${r}" data-c="${c}"></td>`;
    if (a.n) cls += ' note';
    if (a.c === '*') cls += ' masked';
    const info = codeInfo(a.c);
    const title = `${veh.fleetNumber} · ${fmtDate(d, 'dm')}: ${info.label}${a.n ? ` - ${a.n}` : ''}${isArchived(d) ? ' (archived, read-only)' : ''}`;
    return `<td class="${cls}" data-r="${r}" data-c="${c}" style="${cellStyle(a.c)}" title="${esc(title)}">${a.c === '*' ? '–' : esc(a.c)}</td>`;
  }

  const ITEM_MARK = { expired: '✗', due: '!', ok: '✓' };
  const ITEM_WORD = { expired: 'expired', due: 'due soon', ok: 'in date' };
  // Item columns are frozen beside the vehicle names, so they stay in view
  // while the days scroll. Each is ITEM_W wide, so column i sits at a known offset.
  const ITEM_W = 38;
  const pin = (i) => `style="left:calc(var(--name-w) + ${i * ITEM_W}px)"`;
  function itemCell(veh, t, i) {
    const p = data.items?.[veh.id]?.[t.id];
    if (!p) return `<td class="fx acc ic none" ${pin(i)} title="${esc(`${veh.fleetNumber}: no ${t.name}`)}"></td>`;
    const what = `${t.name}: ${plural(p.n, 'item')}${p.positions.length ? ` (${p.positions.join(', ')})` : ''}`;
    const when = p.next ? `${p.status === 'expired' ? 'expired' : 'next expires'} ${fmtDate(p.next)}` : 'no expiry date';
    const title = `${veh.fleetNumber} · ${what} · ${p.status ? ITEM_WORD[p.status] + ', ' : ''}${when}`;
    return `<td class="fx acc ic ${p.status || 'nodate'}" ${pin(i)} data-vehicle-items="${veh.id}" title="${esc(title)}">${p.status ? ITEM_MARK[p.status] : '•'}${p.n > 1 ? `<small>${p.n}</small>` : ''}</td>`;
  }

  function countTitle(t, d, n) {
    const parts = [`${n} available${t.minAvailable != null ? ` (minimum ${t.minAvailable})` : ''}`];
    if (data.holidays[d]) parts.push(data.holidays[d]);
    for (const l of locksOn(d, t.id)) parts.push(`Lockdown: ${l.name}`);
    return parts.join(' · ');
  }

  function draw({ keepSel = false } = {}) {
    if (!data) return;
    const keep = keepSel ? sel : null;
    setSel(null);
    const itemCols = v.showItems ? (data.itemTypes || []) : [];
    const blankItems = itemCols.map((t, i) => `<td class="fx ic" ${pin(i)}></td>`).join('');
    let h = '<thead><tr><th class="name corner" rowspan="2">Vehicle</th>';
    itemCols.forEach((t, i) => { h += `<th class="fx acc-h ic" ${pin(i)} rowspan="2" scope="col" title="${esc(t.name)}${t.safetyCritical ? ' (safety critical)' : ''}"><span>${esc(t.code)}</span></th>`; });
    for (let i = 0; i < dates.length;) {
      const m = dates[i].slice(0, 7);
      let n = 0;
      while (i + n < dates.length && dates[i + n].slice(0, 7) === m) n++;
      h += `<th class="month" colspan="${n}"><span>${esc(fmtDate(dates[i], 'my'))}</span></th>`;
      i += n;
    }
    h += '</tr><tr>';
    for (const d of dates) {
      const hol = data.holidays[d];
      const locks = locksOn(d);
      const title = [hol, ...locks.map((l) => `Lockdown: ${l.name}`)].filter(Boolean).join(' · ');
      const arch = isArchived(d) ? `Archived: read-only${data.archiveMissing ? ' (the archive file has not reached this computer yet)' : ''}` : '';
      const tip = [title, arch].filter(Boolean).join(' · ');
      h += `<th class="d${isWeekend(d) ? ' we' : ''}${d === today ? ' td' : ''}${hol ? ' ph' : ''}${locks.length ? ' lock' : ''}${arch ? ' arch' : ''}" data-date="${d}"${tip ? ` title="${esc(tip)}"` : ''}><span>${hol ? 'Hol' : esc(fmtDate(d, 'dow').slice(0, 2))}</span><b>${dayNum(d)}</b></th>`;
    }
    h += '</tr></thead>';

    rows = [];
    let body = '';
    const totals = new Array(dates.length).fill(0);
    for (const g of groups()) {
      const t = g.team;
      body += '<tbody class="team">';
      if (t) {
        const meta = [plural(t.vehicles, 'vehicle'), t.minAvailable != null ? `min ${t.minAvailable}` : null].filter(Boolean).join(' · ');
        body += `<tr class="team-row"><th class="name" scope="rowgroup"><div class="team-name">${t.color ? `<span class="swatch" style="background:${esc(t.color)}"></span>` : ''}${esc(t.name)}</div><div class="team-meta">${esc(meta)}</div></th>${blankItems}`;
        const below = new Set(data.below[t.id] || []);
        dates.forEach((d, ci) => {
          const n = data.counts[t.id]?.[ci] ?? 0;
          totals[ci] += n;
          const locked = locksOn(d, t.id).length > 0;
          body += `<td class="cnt${below.has(d) ? ' low' : ''}${isWeekend(d) ? ' we' : ''}${locked ? ' lock' : ''}" title="${esc(countTitle(t, d, n))}">${n}</td>`;
        });
        body += '</tr>';
      } else {
        body += `<tr class="team-row"><th class="name" scope="rowgroup"><div class="team-name">No team</div><div class="team-meta">Not counted against any team</div></th>${blankItems}${dates.map((d) => `<td class="cnt${isWeekend(d) ? ' we' : ''}"></td>`).join('')}</tr>`;
      }
      for (const veh of g.vehicles) {
        const r = rows.length;
        rows.push(veh);
        const unfit = data.unfit[veh.id];
        const svc = data.service?.[veh.id];
        // Amber under 1000 miles to its service, red once it is due.
        const svcFlag = svc && svc.status !== 'ok' ? svc.status : null;
        const svcText = svcFlag ? (svc.toGo <= 0 ? `Service due: ${Math.abs(svc.toGo).toLocaleString()} miles over` : `Service in ${svc.toGo.toLocaleString()} miles`) : '';
        const tip = [unfit ? `Unfit for duty: ${unfit.join('; ')}` : '', svcText].filter(Boolean).join(' · ');
        const sub = veh.restricted && !veh.registration ? 'Restricted' : [veh.registration, veh.model].filter(Boolean).join(' · ');
        body += `<tr class="person vehicle${unfit ? ' unfit' : ''}${svcFlag ? ` svc-${svcFlag}` : ''}"><th class="name" scope="row"><button class="linkish" data-vehicle="${veh.id}"${tip ? ` title="${esc(tip)}"` : ''}><span class="nm">${esc(veh.fleetNumber)}</span>${veh.restricted ? '<span class="flag flag-restricted" title="Restricted vehicle">R</span>' : ''}${unfit ? '<span class="flag flag-unfit" aria-label="Unfit for duty">!</span>' : ''}${svcFlag ? `<span class="flag flag-svc-${svcFlag}" aria-label="${esc(svcText)}">${svc.toGo <= 0 ? 'S' : `${Math.max(0, Math.floor(svc.toGo / 100) / 10)}k`}</span>` : ''}<small class="sub">${esc(sub)}</small></button></th>`;
        itemCols.forEach((t, i) => { body += itemCell(veh, t, i); });
        dates.forEach((d, c) => { body += cellHtml(veh, d, r, c); });
        body += '</tr>';
      }
      body += '</tbody>';
    }
    if (!rows.length) {
      body = `<tbody><tr><td class="empty" colspan="${dates.length + 1 + itemCols.length}">${data.vehicles.length ? 'No vehicles match.' : 'No vehicles yet.'}${!data.vehicles.length && planner ? ' Add them under Manage → Vehicles.' : ''}</td></tr></tbody>`;
    }
    const foot = `<tfoot><tr><th class="name">Available</th>${blankItems}${totals.map((n, ci) => `<td class="cnt${isWeekend(dates[ci]) ? ' we' : ''}">${n}</td>`).join('')}</tr></tfoot>`;
    table.innerHTML = h + body + foot;
    // Moving with the keyboard scrolls the cell into view clear of the frozen columns.
    wrap.style.scrollPaddingLeft = `calc(var(--name-w) + ${itemCols.length * ITEM_W}px)`;
    table.classList.toggle('editable', planner);
    cellEls = $$('td.c', table);
    rowOf = new Map(rows.map((veh, i) => [veh.id, i]));
    colOf = new Map(dates.map((d, i) => [d, i]));
    if (keep && rows.length) setSel(clamp(keep));
  }

  function patchCells(list) {
    for (const ch of list) {
      const r = rowOf.get(ch.vehicleId);
      const c = colOf.get(ch.date);
      if (r == null || c == null) continue;
      const idx = r * dates.length + c;
      const old = cellEls[idx];
      const tmp = document.createElement('tbody');
      tmp.innerHTML = `<tr>${cellHtml(rows[r], ch.date, r, c)}</tr>`;
      const el = tmp.firstChild.firstChild;
      if (old.classList.contains('sel')) {
        el.classList.add('sel');
        selected[selected.indexOf(old)] = el;
      }
      old.replaceWith(el);
      cellEls[idx] = el;
    }
  }

  function scrollToToday() {
    const th = $(`th.d[data-date="${today}"]`, table);
    const frozen = $('th.corner', table).offsetWidth + table.querySelectorAll('th.ic').length * ITEM_W;
    if (th) wrap.scrollLeft = Math.max(0, th.offsetLeft - frozen - 40);
  }

  // ---- selection ----
  const rect = (s) => ({ r0: Math.min(s.r0, s.r1), r1: Math.max(s.r0, s.r1), c0: Math.min(s.c0, s.c1), c1: Math.max(s.c0, s.c1) });
  const clamp = (s) => {
    const f = (x, m) => Math.max(0, Math.min(m, x));
    const R = rows.length - 1;
    const C = dates.length - 1;
    return { r0: f(s.r0, R), c0: f(s.c0, C), r1: f(s.r1, R), c1: f(s.c1, C) };
  };
  function setSel(s) {
    for (const el of selected) el.classList.remove('sel');
    selected = [];
    sel = s;
    if (s) {
      const { r0, r1, c0, c1 } = rect(s);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const el = cellEls[r * dates.length + c];
          if (el) {
            el.classList.add('sel');
            selected.push(el);
          }
        }
      }
    }
    typed = '';
    renderSheet();
  }
  const selCells = () => {
    if (!sel) return [];
    const { r0, r1, c0, c1 } = rect(sel);
    const out = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push({ veh: rows[r], d: dates[c] });
    return out;
  };

  table.addEventListener('pointerdown', (e) => {
    const td = e.target.closest('td.c');
    if (!td || e.button > 0) return;
    const r = Number(td.dataset.r);
    const c = Number(td.dataset.c);
    if (!planner) return setSel({ r0: r, c0: c, r1: r, c1: c });
    if ((e.shiftKey || extendMode) && sel) {
      extendMode = false;
      setSel({ ...sel, r1: r, c1: c });
    } else {
      setSel({ r0: r, c0: c, r1: r, c1: c });
      if (e.pointerType === 'mouse') {
        dragging = true;
        e.preventDefault();
      }
    }
    wrap.focus({ preventScroll: true });
  });
  table.addEventListener('pointerover', (e) => {
    if (!dragging || !sel) return;
    const td = e.target.closest('td.c');
    if (!td) return;
    const r = Number(td.dataset.r);
    const c = Number(td.dataset.c);
    if (r !== sel.r1 || c !== sel.c1) setSel({ ...sel, r1: r, c1: c });
  });
  const stopDrag = () => { dragging = false; };
  addEventListener('pointerup', stopDrag);

  // ---- the sheet under the grid: what is selected, and the code palette ----
  function renderSheet() {
    if (!sel || !data) {
      sheet.hidden = true;
      return;
    }
    const list = selCells();
    sheet.hidden = false;
    if (!planner) {
      const { veh, d } = list[0];
      const a = cells.get(`${veh.id}|${d}`);
      const info = a ? codeInfo(a.c) : null;
      sheet.innerHTML = html`<div class="sheet-row">
        <div><strong>${veh.fleetNumber}</strong><div class="muted">${fmtDate(d, 'long')}</div></div>
        ${info ? html`<span class="chip" style="${cellStyle(a.c)}">${a.c === '*' ? '–' : a.c}</span><span>${info.label}</span>` : html`<span class="muted">Nothing planned - available</span>`}
        ${a?.n ? html`<span class="note-text">${a.n}</span>` : ''}
        <div class="spacer"></div><button class="btn icon-btn" data-sheet="close" aria-label="Close">✕</button></div>`;
      return;
    }
    const { r0, r1, c0, c1 } = rect(sel);
    const desc = list.length === 1
      ? `${list[0].veh.fleetNumber} · ${fmtDate(list[0].d, 'dow')} ${fmtDate(list[0].d, 'dm')}`
      : `${plural(r1 - r0 + 1, 'vehicle')} × ${plural(c1 - c0 + 1, 'day')}`;
    const single = list.length === 1 ? cells.get(`${list[0].veh.id}|${list[0].d}`) : null;
    const byCat = {};
    for (const code of state.meta.codes) (byCat[code.category] ??= []).push(code);
    sheet.innerHTML = html`
      <div class="sheet-row">
        <strong>${desc}</strong>
        ${single ? html`<span>${codeInfo(single.c).label}</span>` : ''}
        ${single?.n ? html`<span class="note-text">${single.n}</span>` : ''}
        ${typed ? html`<span class="typed">Code: <b>${typed}</b> ⏎</span>` : ''}
        <div class="spacer"></div>
        <button class="btn btn-sm ${extendMode ? 'btn-primary' : ''}" data-sheet="extend" title="Then tap another cell to select everything between">Extend</button>
        <button class="btn btn-sm" data-sheet="note">Note</button>
        <button class="btn btn-sm" data-sheet="copy">Copy</button>
        <button class="btn btn-sm" data-sheet="paste">Paste</button>
        <button class="btn btn-sm" data-sheet="undo" ${undo.length ? '' : 'disabled'}>Undo</button>
        <button class="btn icon-btn" data-sheet="close" aria-label="Close">✕</button>
      </div>
      <div class="codes">
        ${['duty', 'spare', 'offroad', 'other'].filter((k) => byCat[k]).map((k) => html`${byCat[k].map((c) => html`<button class="code-btn" data-code="${c.code}" style="${cellStyle(c.code)}" title="${c.label} (${CATEGORY_LABELS[k]})">${c.code}</button>`)}`)}
        <button class="code-btn clear" data-code="" title="Clear: the vehicle counts as available">Clear</button>
      </div>`;
  }

  sheet.addEventListener('click', async (e) => {
    const codeBtn = e.target.closest('[data-code]');
    if (codeBtn) return applyCode(codeBtn.dataset.code || null);
    const act = e.target.closest('[data-sheet]')?.dataset.sheet;
    if (act === 'close') setSel(null);
    else if (act === 'extend') {
      extendMode = !extendMode;
      renderSheet();
    } else if (act === 'note') editNote();
    else if (act === 'undo') doUndo();
    else if (act === 'copy') {
      try {
        await navigator.clipboard.writeText(selectionTsv());
        toast('Copied');
      } catch { toast('Copy is not available here - use Ctrl+C', 'warn'); }
    } else if (act === 'paste') {
      try { pasteText(await navigator.clipboard.readText()); } catch { toast('Paste is not available here - use Ctrl+V', 'warn'); }
    }
  });

  // ---- editing ----
  async function commit(changes, { record = true, moveRight = false } = {}) {
    const open = changes.filter((ch) => !isArchived(ch.date));
    if (open.length < changes.length) {
      toast(`Days before ${fmtDate(data.archivedBefore, 'dmy')} are archived and read-only`, open.length ? 'info' : 'error');
      changes = open;
    }
    if (!changes.length) return;
    if (document.body.classList.contains('is-offline')) return toast('You are offline - changes cannot be saved', 'error');
    const prev = changes.map((ch) => {
      const cur = cells.get(`${ch.vehicleId}|${ch.date}`);
      return { vehicleId: ch.vehicleId, date: ch.date, code: cur?.c ?? null, note: cur?.n ?? null };
    });
    const applyLocal = (list) => {
      for (const ch of list) {
        const k = `${ch.vehicleId}|${ch.date}`;
        if (ch.code) cells.set(k, ch.note ? { c: ch.code, n: ch.note } : { c: ch.code });
        else cells.delete(k);
      }
      patchCells(list);
      renderSheet();
    };
    applyLocal(changes);
    if (moveRight && sel && sel.r0 === sel.r1 && sel.c0 === sel.c1 && sel.c0 < dates.length - 1) {
      setSel({ r0: sel.r0, r1: sel.r0, c0: sel.c0 + 1, c1: sel.c0 + 1 });
    }
    try {
      await put('/allocations', { changes: changes.map((ch) => ({ ...ch, code: ch.code || '' })) });
      if (record) {
        undo.push(prev);
        if (undo.length > 50) undo.shift();
        renderSheet();
      }
      // The counts, and the cells as stored, come from the fleet itself.
      reloadSoon();
    } catch (e) {
      applyLocal(prev);
      toast(e.message, 'error');
    }
  }

  function applyCode(code, opts) {
    commit(selCells().map(({ veh, d }) => ({
      vehicleId: veh.id,
      date: d,
      code,
      note: code ? cells.get(`${veh.id}|${d}`)?.n ?? null : null,
    })), opts);
  }

  function doUndo() {
    const last = undo.pop();
    if (!last) return toast('Nothing to undo');
    commit(last, { record: false }).then(renderSheet);
  }

  async function editNote() {
    const list = selCells().filter(({ veh, d }) => cells.get(`${veh.id}|${d}`));
    if (!list.length) return toast('Put a code in the cell before adding a note', 'warn');
    const first = cells.get(`${list[0].veh.id}|${list[0].d}`);
    formDialog('Note', html`<label>Note on ${plural(list.length, 'cell')}<textarea name="note" rows="3" maxlength="500">${first.n || ''}</textarea></label>`, ({ note }) => {
      commit(list.map(({ veh, d }) => ({ vehicleId: veh.id, date: d, code: cells.get(`${veh.id}|${d}`).c, note: note || null })));
    });
  }

  function selectionTsv() {
    if (!sel) return '';
    const { r0, r1, c0, c1 } = rect(sel);
    const lines = [];
    for (let r = r0; r <= r1; r++) {
      const line = [];
      for (let c = c0; c <= c1; c++) line.push(cells.get(`${rows[r].id}|${dates[c]}`)?.c ?? '');
      lines.push(line.join('\t'));
    }
    return lines.join('\n');
  }

  function pasteText(text) {
    if (!sel || !text) return;
    const grid = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t').map((x) => x.trim()));
    const unknown = new Set();
    const norm = grid.map((line) => line.map((x) => {
      if (!x) return null;
      const info = state.codeMap.get(x.toLowerCase());
      if (!info) unknown.add(x);
      return info?.code ?? null;
    }));
    if (unknown.size) return toast(`Unknown codes: ${[...unknown].slice(0, 5).join(', ')}`, 'error');
    const { r0, r1, c0, c1 } = rect(sel);
    const gh = norm.length;
    const gw = Math.max(...norm.map((x) => x.length));
    const single = r0 === r1 && c0 === c1;
    const nr = single ? gh : r1 - r0 + 1;
    const nc = single ? gw : c1 - c0 + 1;
    const changes = [];
    for (let i = 0; i < nr && r0 + i < rows.length; i++) {
      for (let j = 0; j < nc && c0 + j < dates.length; j++) {
        const code = norm[i % gh][j % gw] ?? null;
        const veh = rows[r0 + i];
        const d = dates[c0 + j];
        changes.push({ vehicleId: veh.id, date: d, code, note: code ? cells.get(`${veh.id}|${d}`)?.n ?? null : null });
      }
    }
    setSel({ r0, c0, r1: Math.min(rows.length - 1, r0 + nr - 1), c1: Math.min(dates.length - 1, c0 + nc - 1) });
    commit(changes);
  }

  // ---- keyboard, copy and paste ----
  const inField = (e) => e.target.closest?.('input, textarea, select, dialog, [contenteditable]');
  const onKey = (e) => {
    if (inField(e) || !sel || !data) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && planner) {
      e.preventDefault();
      return doUndo();
    }
    if (mod) return;
    const mv = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (mv) {
      e.preventDefault();
      const r = Math.max(0, Math.min(rows.length - 1, sel.r1 + mv[0]));
      const c = Math.max(0, Math.min(dates.length - 1, sel.c1 + mv[1]));
      setSel(e.shiftKey && planner ? { ...sel, r1: r, c1: c } : { r0: r, c0: c, r1: r, c1: c });
      cellEls[r * dates.length + c]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if (e.key === 'Escape') return setSel(null);
    if (!planner) return;
    if (e.key === 'Delete' || (e.key === 'Backspace' && !typed)) {
      e.preventDefault();
      return applyCode(null);
    }
    if (e.key === 'Backspace') {
      typed = typed.slice(0, -1);
      return renderSheet();
    }
    if (e.key === 'Enter' && typed) {
      e.preventDefault();
      const info = state.codeMap.get(typed.toLowerCase());
      if (info) applyCode(info.code, { moveRight: true });
      else toast(`Unknown code "${typed}"`, 'error');
      typed = '';
      return renderSheet();
    }
    if (/^[\w-]$/.test(e.key)) {
      e.preventDefault();
      typed += e.key;
      const t = typed.toLowerCase();
      const exact = state.codeMap.get(t);
      const longer = state.meta.codes.some((c) => c.code.toLowerCase().startsWith(t) && c.code.toLowerCase() !== t);
      if (exact && !longer) {
        typed = '';
        applyCode(exact.code, { moveRight: true });
      } else renderSheet();
    }
  };
  const onCopy = (e) => {
    if (inField(e) || !sel) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', selectionTsv());
    toast('Copied');
  };
  const onPaste = (e) => {
    if (inField(e) || !sel || !planner) return;
    e.preventDefault();
    pasteText(e.clipboardData.getData('text/plain'));
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('copy', onCopy);
  document.addEventListener('paste', onPaste);

  // ---- dialogs ----
  function showLegend() {
    const byCat = {};
    for (const c of state.meta.codes) (byCat[c.category] ??= []).push(c);
    dialog('Key', html`
      ${Object.entries(CATEGORY_LABELS).filter(([k]) => byCat[k]).map(([k, label]) => html`
        <h3>${label}</h3>
        <ul class="legend">${byCat[k].map((c) => html`<li><span class="chip" style="${cellStyle(c.code)}">${c.code}</span> ${c.label}${c.private ? html` <small class="muted">(private)</small>` : ''}</li>`)}</ul>`)}
      <h3>On the plan</h3>
      <ul class="legend">
        <li><span class="chip empty"></span> Nothing planned: the vehicle counts as available</li>
        <li><span class="chip" style="${cellStyle('*')}">–</span> Not shown to you</li>
        <li><span class="chip legend-low">2</span> Team below its minimum that day</li>
        <li><span class="chip legend-lock">2</span> Operational lockdown: routine off-road work is flagged</li>
        <li><span class="flag flag-svc-due">0.8k</span> Under 1,000 miles to its next service (amber row)</li>
        <li><span class="flag flag-svc-overdue">S</span> Service mileage reached (red row)</li>
        <li><span class="flag flag-unfit">!</span> A safety-critical item has expired: check before use</li>
        <li><span class="flag flag-restricted">R</span> Restricted vehicle</li>
      </ul>
      <p class="small muted">Duty codes count a vehicle as available; spare, off-road and other codes do not.</p>`, { wide: true });
  }

  // The vehicle's details, with its notes, this week's mileage and its
  // service mileage to edit, and its recent mileage history.
  async function showVehicle(id) {
    const veh = data.vehicles.find((x) => x.id === id);
    if (!veh) return;
    let info;
    try { info = await get(`/vehicles/${id}/mileage`); } catch (e) { return toast(e.message, 'error'); }
    const v = info.vehicle;
    const s = v.service;
    const unfit = data.unfit[id];
    const svcLine = s.toGo == null
      ? (s.serviceMileage == null ? 'Set the mileage its next service is due at to count down to it.' : 'Record its mileage to count down to its service.')
      : s.toGo <= 0 ? `Service due: ${Math.abs(s.toGo).toLocaleString()} miles over` : `${s.toGo.toLocaleString()} miles to its next service`;
    const recent = info.history.slice(0, 8);
    const dueList = data.trackerColumns || [];
    const d = formDialog(veh.fleetNumber, html`
      ${unfit ? html`<div class="warn-box"><strong>Unfit for duty until checked:</strong><ul>${unfit.map((u) => html`<li>${u}</li>`)}</ul></div>` : ''}
      <dl class="kv">
        <dt>Registration</dt><dd>${veh.registration || (veh.restricted ? 'Restricted' : '-')}</dd>
        ${veh.make || veh.model ? html`<dt>Make and model</dt><dd>${[veh.make, veh.model].filter(Boolean).join(' ')}</dd>` : ''}
        ${veh.vehicleType ? html`<dt>Type</dt><dd>${veh.vehicleType}</dd>` : ''}
        ${v.identifier ? html`<dt>Identifier</dt><dd>${v.identifier}</dd>` : ''}
        ${v.location ? html`<dt>Location</dt><dd>${v.location}</dd>` : ''}
        <dt>Team</dt><dd>${teamName(data.teams, veh.teamId)}</dd>
        ${veh.inServiceOn ? html`<dt>In service from</dt><dd>${fmtDate(veh.inServiceOn)}</dd>` : ''}
      </dl>
      <p class="svc-line svc-${s.status || 'none'}">${svcLine}</p>
      <div class="form-grid">
        <label>Mileage this week (w/c ${fmtDate(startOfWeek(todayIso()), 'dm')})<input type="number" name="miles" min="0" step="1" inputmode="numeric" value="${v.thisWeek ?? ''}" placeholder="${v.lastWeek ? `Last: ${v.lastWeek.miles.toLocaleString()}` : 'Odometer reading'}" /></label>
        <label>Next service due at (miles)<input type="number" name="serviceMileage" min="0" step="1" inputmode="numeric" value="${v.serviceMileage ?? ''}" /></label>
        <label class="span2">Notes<textarea name="note" rows="3" maxlength="1000" placeholder="Anything the team should know about this vehicle">${v.note || ''}</textarea></label>
      </div>
      ${recent.length ? html`<h3>Mileage history</h3>
        <table class="mini-table"><thead><tr><th>Week of</th><th>Mileage</th><th>Miles that week</th></tr></thead>
        <tbody>${recent.map((h) => html`<tr><td>${fmtDate(h.week, 'dmy')}</td><td>${h.miles.toLocaleString()}</td><td>${h.used == null ? '' : h.weeks > 1 ? `${h.used.toLocaleString()} over ${h.weeks} weeks` : h.used.toLocaleString()}</td></tr>`)}</tbody></table>
        ${info.history.length > recent.length ? html`<p class="small muted">${info.history.length - recent.length} earlier weeks on the Tracker.</p>` : ''}` : ''}
      ${dueList.some((c) => v[c.field]) ? html`<h3>Due dates</h3><dl class="kv">${dueList.filter((c) => v[c.field]).map((c) => html`<dt>${c.field === 'otherDueOn' && v.otherLabel ? v.otherLabel : c.label}</dt><dd class="due-${v.due[c.field]}">${fmtDate(v[c.field], 'dmy')}</dd>`)}</dl>` : ''}`, async (f) => {
      const changes = {};
      if ((f.note || '') !== (v.note || '')) changes.note = f.note;
      if (String(f.serviceMileage ?? '') !== String(v.serviceMileage ?? '')) changes.serviceMileage = f.serviceMileage;
      if (Object.keys(changes).length) await patch(`/vehicles/${id}/tracker`, changes);
      if (String(f.miles ?? '') !== String(v.thisWeek ?? '')) {
        const r = await put('/mileage', { vehicleId: id, miles: f.miles });
        if (r.warning) toast(r.warning, 'warn', 6000);
      }
      reloadSoon();
    }, {
      okLabel: 'Save',
      wide: true,
      extraActions: `<a class="btn" href="#/tracker">Tracker</a><a class="btn" href="#/items/${id}">Tracked items</a><a class="btn" href="#/offroad/new/${id}">Mark off the road</a>`,
    });
    d.addEventListener('click', (e) => { if (e.target.closest('a')) d.close(); });
  }

  function showPattern() {
    const chosen = sel ? [...new Set(selCells().map((x) => x.veh.id))] : rows.map((x) => x.id);
    const from = sel ? dates[rect(sel).c0] : data.from;
    formDialog('Apply a pattern', html`
      <p>Fill a period with a repeating pattern of codes, the way a rota is drawn up. For four days on and two spare: <code>T1 T1 T1 T1 SP SP</code>. Use <code>-</code> for a day to leave as it is.</p>
      <div class="form-grid">
        <label class="span2">Pattern<input name="pattern" required placeholder="T1 T1 T1 T1 SP SP" autocomplete="off" /></label>
        <label>From<input type="date" name="from" required value="${from}" /></label>
        <label>To<input type="date" name="to" required value="${data.to}" /></label>
        <label>Start the pattern at day<input type="number" name="offset" min="1" value="1" /></label>
        <label class="check"><input type="checkbox" name="overwrite" checked /> Replace codes already there</label>
        <p class="span2 muted">${plural(chosen.length, 'vehicle')}: ${chosen.slice(0, 12).map((x) => data.vehicles.find((y) => y.id === x)?.fleetNumber).join(', ')}${chosen.length > 12 ? '…' : ''}${sel ? '' : ' (all shown - select cells first to choose)'}</p>
      </div>`, async (f) => {
      const pattern = f.pattern.split(/[\s,]+/).filter(Boolean).map((x) => (x === '-' ? '' : x));
      if (daysBetween(f.from, f.to) < 0) throw new Error('The end must be on or after the start');
      const r = await post('/allocations/pattern', {
        from: f.from, to: f.to, vehicleIds: chosen, pattern, offset: Math.max(0, Number(f.offset || 1) - 1), overwrite: f.overwrite,
      });
      toast(`Pattern applied to ${plural(r.set, 'cell')}`, 'success');
      load({ quiet: true });
    }, { okLabel: 'Apply' });
  }

  // ---- live updates ----
  const onChanged = (e) => {
    const ev = e.detail;
    if (ev.type === 'plan' && data && (!ev.from || (ev.from <= data.to && ev.to >= data.from))) reloadSoon();
    else if (ev.type === 'setup' || ev.type === 'assets') reloadSoon();
  };
  addEventListener('fleet:changed', onChanged);

  await load();
  scrollToToday();

  return () => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('copy', onCopy);
    document.removeEventListener('paste', onPaste);
    removeEventListener('pointerup', stopDrag);
    removeEventListener('fleet:changed', onChanged);
  };
}
