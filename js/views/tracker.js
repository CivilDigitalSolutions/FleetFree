// The tracker: one row per vehicle, with its service mileage, due dates and
// notes in the columns instead of days. Every cell is edited where it is, and
// saved as soon as it changes.
//
//   #/tracker   the tracker, recording this week's mileage
//
// The mileage column records one reading per vehicle per week: choose an
// earlier week to fill in one that was missed. Enter moves down the column, so
// a week's readings go in quickly. A vehicle's history opens from its row.

import { get, put, patch, qs } from '../api.js';
import { $, html, toast, dialog, todayIso, fmtDate, startOfWeek, debounce, store, plural } from '../util.js';

const STATUS_WORD = { overdue: 'Overdue', due: 'Due within 30 days', ok: 'In date' };

export async function render(root) {
  const v = { team: '', show: 'all', q: '', history: true, ...store.get('tracker', {}) };
  const keep = () => store.set('tracker', v);
  let data = null;
  let week = startOfWeek(todayIso());

  root.innerHTML = html`
    <section class="tracker">
      <div class="toolbar">
        <label>Team <select data-f="team"><option value="">All teams</option></select></label>
        <label>Show <select data-f="show">
          <option value="all">All vehicles</option>
          <option value="attention">Needs attention</option>
          <option value="nomiles">No mileage this week</option>
        </select></label>
        <label class="grow">Find <input type="search" data-f="q" placeholder="Fleet no., registration, location, identifier" value="${v.q}" /></label>
        <label>Mileage for the week of <input type="date" data-f="week" value="${week}" max="${week}" /></label>
        <label class="toggle check"><input type="checkbox" data-f="history" ${v.history ? 'checked' : ''} /> Show the last 4 months of weekly mileage</label>
      </div>
      <p class="small muted tracker-help"><strong class="tracker-count"></strong> · Type in any cell and it is saved. Amber: under 1,000 miles to its service or due within 30 days. Red: due or overdue. Enter moves down a mileage column. Earlier weeks can be filled in or corrected where they are.</p>
      <div class="tracker-wrap"><table class="tracker-grid"></table></div>
    </section>`;
  const table = $('.tracker-grid', root);

  async function load() {
    try {
      data = await get(`/tracker${qs({ week })}`);
    } catch (e) {
      table.innerHTML = html`<tbody><tr><td class="empty">${e.message}</td></tr></tbody>`;
      return;
    }
    const teamSel = $('[data-f=team]', root);
    teamSel.innerHTML = html`<option value="">All teams</option>${data.teams.map((t) => html`<option value="${t.id}">${t.name}</option>`)}`;
    teamSel.value = v.team && data.teams.some((t) => String(t.id) === String(v.team)) ? v.team : '';
    $('[data-f=show]', root).value = v.show;
    draw();
  }

  const teamName = (id) => data.teams.find((t) => t.id === id)?.name || '';
  const needsAttention = (r) => r.service.status === 'due' || r.service.status === 'overdue'
    || Object.values(r.due).some((s) => s === 'due' || s === 'overdue');

  function shown() {
    const q = v.q.trim().toLowerCase();
    return data.vehicles.filter((r) => (!v.team || String(r.teamId) === String(v.team))
      && (v.show !== 'attention' || needsAttention(r))
      && (v.show !== 'nomiles' || r.thisWeek == null)
      && (!q || [r.fleetNumber, r.registration, r.location, r.identifier].some((x) => String(x || '').toLowerCase().includes(q))));
  }

  const toGoText = (s) => (s.toGo == null ? '' : s.toGo <= 0 ? `${Math.abs(s.toGo).toLocaleString()} over` : s.toGo.toLocaleString());

  function rowHtml(r) {
    const s = r.service;
    const thisWeek = week === data.thisWeek;
    return html`<tr data-id="${r.id}" class="${s.status && s.status !== 'ok' ? `svc-${s.status}` : ''}">
      <th class="veh" scope="row"><button class="linkish" data-history="${r.id}" title="Mileage history"><strong>${r.fleetNumber}</strong><small>${r.registration || ''}</small></button></th>
      <td class="muted small">${teamName(r.teamId)}</td>
      <td><input data-k="location" maxlength="80" value="${r.location || ''}" aria-label="Location of ${r.fleetNumber}" /></td>
      <td><input data-k="identifier" maxlength="40" value="${r.identifier || ''}" aria-label="Identifier of ${r.fleetNumber}" /></td>
      ${v.history ? historyCells(r) : ''}
      <td class="num entry"><input type="number" data-k="miles" min="0" step="1" inputmode="numeric" value="${r.thisWeek ?? ''}"
        placeholder="${r.lastWeek && r.lastWeek.week < week ? r.lastWeek.miles.toLocaleString() : ''}"
        aria-label="Mileage of ${r.fleetNumber} for the week of ${week}" /></td>
      <td class="num small muted" title="${r.service.mileageWeek ? `Latest reading, week of ${r.service.mileageWeek}` : ''}">${r.service.mileage != null ? r.service.mileage.toLocaleString() : ''}${r.service.mileageWeek && (!thisWeek || r.service.mileageWeek !== week) ? html`<br><small>${fmtDate(r.service.mileageWeek, 'dm')}</small>` : ''}</td>
      <td class="num"><input type="number" data-k="serviceMileage" min="0" step="1" inputmode="numeric" value="${r.serviceMileage ?? ''}" aria-label="Service mileage of ${r.fleetNumber}" /></td>
      <td class="num togo svc-${s.status || 'none'}" title="${s.status ? STATUS_WORD[s.status] || '' : 'Needs a mileage and a service mileage'}">${toGoText(s)}</td>
      ${data.columns.map((c) => html`<td class="date due-${r.due[c.field] || 'none'}" title="${r.due[c.field] ? STATUS_WORD[r.due[c.field]] : ''}">${c.field === 'otherDueOn'
        ? html`<input data-k="otherLabel" class="other-label" maxlength="40" value="${r.otherLabel || ''}" placeholder="What" aria-label="What the other date is for, ${r.fleetNumber}" />` : ''}<input type="date" data-k="${c.field}" value="${r[c.field] || ''}" aria-label="${c.label} for ${r.fleetNumber}" /></td>`)}
      <td class="notes"><input data-k="note" maxlength="1000" value="${r.note || ''}" title="${r.note || ''}" aria-label="Notes on ${r.fleetNumber}" /></td>
    </tr>`;
  }

  // Earlier weeks' readings, oldest first, each with the miles used that week.
  function historyCells(r) {
    const weeks = data.historyWeeks;
    const readingBefore = (w) => {
      let best = null;
      for (const [k, m] of Object.entries(r.weekly || {})) if (k < w && (!best || k > best[0])) best = [k, m];
      return best ? best[1] : null;
    };
    return html`${weeks.map((w, i) => {
      const miles = r.weekly?.[w];
      const prev = miles == null ? null : readingBefore(w);
      const used = miles != null && prev != null ? miles - prev : null;
      return html`<td class="num hist${i === 0 ? ' hist-first' : ''}${used != null && used < 0 ? ' hist-odd' : ''}"><input type="number" data-k="miles" data-week="${w}" min="0" step="1" inputmode="numeric" value="${miles ?? ''}" aria-label="Mileage of ${r.fleetNumber} for the week of ${w}" />${used != null ? html`<small class="used" title="Miles used since the reading before">${used >= 0 ? '+' : ''}${used.toLocaleString()}</small>` : ''}</td>`;
    })}`;
  }

  function draw() {
    const list = shown();
    $('.tracker-count', root).textContent = `${list.length} of ${data.vehicles.length} vehicles`;
    const head = html`<thead><tr>
      <th class="veh">Vehicle</th><th>Team</th><th>Location</th><th>Identifier</th>
      ${v.history ? html`${data.historyWeeks.map((w, i) => html`<th class="num hist${i === 0 ? ' hist-first' : ''}" title="Week of ${fmtDate(w, 'dmy')}">w/c<br><small>${fmtDate(w, 'dm')}</small></th>`)}` : ''}
      <th class="num entry">Mileage<br><small>w/c ${fmtDate(week, 'dm')}</small></th><th class="num">Latest</th>
      <th class="num">Service at<br><small>miles</small></th><th class="num">Miles to service</th>
      ${data.columns.map((c) => html`<th class="date">${c.label}</th>`)}
      <th class="notes">Notes</th></tr></thead>`;
    table.innerHTML = `${head}<tbody>${list.length ? list.map(rowHtml).join('') : `<tr><td class="empty" colspan="${10 + data.columns.length + (v.history ? data.historyWeeks.length : 0)}">${data.vehicles.length ? 'No vehicles match.' : 'No vehicles yet: add them under Manage → Vehicles.'}</td></tr>`}</tbody>`;
  }

  // ---- saving a cell ----
  table.addEventListener('change', async (e) => {
    const input = e.target.closest('input[data-k]');
    if (!input) return;
    const tr = input.closest('tr');
    const id = Number(tr.dataset.id);
    const k = input.dataset.k;
    input.classList.add('saving');
    try {
      let row;
      if (k === 'miles') {
        const forWeek = input.dataset.week || week;
        const r = await put('/mileage', { vehicleId: id, week: forWeek, miles: input.value.trim() });
        if (r.warning) toast(r.warning, 'warn', 6000);
        row = (await get(`/vehicles/${id}/mileage`)).vehicle;
        // The vehicle route reports this week; keep the week being entered.
        const old = data.vehicles.find((x) => x.id === id);
        const val = input.value.trim() === '' ? null : Number(input.value);
        row.thisWeek = forWeek === week ? val : old.thisWeek;
      } else {
        row = (await patch(`/vehicles/${id}/tracker`, { [k]: input.value.trim(), week })).vehicle;
      }
      const i = data.vehicles.findIndex((x) => x.id === id);
      data.vehicles[i] = row;
      const act = document.activeElement?.closest?.('tr') === tr ? document.activeElement : null;
      const sel = act ? `[data-k="${act.dataset.k}"]${act.dataset.week ? `[data-week="${act.dataset.week}"]` : ':not([data-week])'}` : null;
      tr.outerHTML = rowHtml(row);
      if (sel) $(`tr[data-id="${id}"] ${sel}`, table)?.focus();
    } catch (ex) {
      toast(ex.message, 'error', 6000);
      input.classList.remove('saving');
    }
  });

  // Enter in the mileage column saves and moves to the next vehicle's mileage.
  table.addEventListener('keydown', (e) => {
    const input = e.target.closest('input[data-k]');
    if (!input || e.key !== 'Enter') return;
    e.preventDefault();
    const sel = `[data-k="${input.dataset.k}"]${input.dataset.week ? `[data-week="${input.dataset.week}"]` : ':not([data-week])'}`;
    const nextId = input.closest('tr').nextElementSibling?.dataset.id;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (nextId) setTimeout(() => { const el = $(`tr[data-id="${nextId}"] ${sel}`, table); el?.focus(); el?.select?.(); }, 0);
    else input.blur();
  });

  table.addEventListener('click', (e) => {
    const b = e.target.closest('[data-history]');
    if (b) showHistory(Number(b.dataset.history));
  });

  // ---- one vehicle's mileage history ----
  async function showHistory(id) {
    let info;
    try { info = await get(`/vehicles/${id}/mileage`); } catch (e) { return toast(e.message, 'error'); }
    const r = info.vehicle;
    const h = info.history;
    const weeks = h.filter((x) => x.perWeek != null);
    const max = Math.max(1, ...weeks.map((x) => x.perWeek));
    const avg = weeks.length ? Math.round(weeks.reduce((n, x) => n + x.used, 0) / weeks.reduce((n, x) => n + x.weeks, 0)) : null;
    dialog(`${r.fleetNumber}: mileage`, html`
      <p>${r.service.mileage != null ? html`Latest reading <strong>${r.service.mileage.toLocaleString()}</strong> (week of ${fmtDate(r.service.mileageWeek, 'dmy')}).` : 'No mileage recorded yet.'}
        ${avg != null ? html` Averaging <strong>${avg.toLocaleString()}</strong> miles a week.` : ''}
        ${r.service.toGo != null ? html` ${r.service.toGo <= 0 ? `Service due: ${Math.abs(r.service.toGo).toLocaleString()} miles over.` : `${r.service.toGo.toLocaleString()} miles to its service${avg ? `, about ${plural(Math.max(1, Math.round(r.service.toGo / avg)), 'week')} at that rate` : ''}.`}` : ''}</p>
      ${h.length ? html`<table class="mini-table usage">
        <thead><tr><th>Week of</th><th>Mileage</th><th>Miles used</th><th aria-hidden="true"></th><th>Recorded by</th></tr></thead>
        <tbody>${h.map((x) => html`<tr><td>${fmtDate(x.week, 'dmy')}</td><td>${x.miles.toLocaleString()}</td>
          <td>${x.used == null ? '' : x.weeks > 1 ? `${x.used.toLocaleString()} over ${x.weeks} weeks` : x.used.toLocaleString()}</td>
          <td class="bar-cell" aria-hidden="true">${x.perWeek != null ? html`<span class="bar" style="width:${Math.max(2, Math.round((Math.max(0, x.perWeek) / max) * 100))}%"></span>` : ''}</td>
          <td class="small muted">${x.byName || ''}</td></tr>`)}</tbody></table>` : html`<p class="muted">Record a reading each week in the Mileage column to build up its history.</p>`}`, { wide: true });
  }

  // ---- filters ----
  root.addEventListener('change', (e) => {
    const f = e.target.dataset?.f;
    if (f === 'team' || f === 'show') { v[f] = e.target.value; keep(); draw(); }
    if (f === 'history') { v.history = e.target.checked; keep(); draw(); }
    if (f === 'week') {
      const chosen = e.target.value || data.thisWeek;
      week = startOfWeek(chosen > data.today ? data.today : chosen);
      e.target.value = week;
      load();
    }
  });
  $('[data-f=q]', root).addEventListener('input', debounce((e) => { v.q = e.target.value; keep(); draw(); }, 150));

  const onChanged = (e) => {
    // A colleague's change: reload unless someone is typing in a cell.
    if (e.detail.source === 'remote' && !table.contains(document.activeElement)) load();
  };
  addEventListener('fleet:changed', onChanged);

  await load();
  return () => removeEventListener('fleet:changed', onChanged);
}
