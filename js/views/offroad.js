// Taking vehicles off the road for servicing, MOT, repair and defects.
// Anyone in the team marks a vehicle off the road and it goes straight onto the
// plan; "Back on the road" takes it off again and puts back what the plan had.
// There is no approval: Fleet is open to everyone in the team to edit.

import { get, post, qs } from '../api.js';
import { state, codeInfo, reasonLabel } from '../state.js';
import { $, esc, html, toast, dialog, formDialog, todayIso, fmtDate, contrast, plural, debounce } from '../util.js';

const SCOPES = [
  ['current', 'Off the road now and coming up'],
  ['mine', 'Marked by me'],
  ['all', 'All'],
];

const ACTIONS = [
  ['remove', 'Back on the road', 'btn-primary'],
  // Bookings from earlier versions that were never put on the plan.
  ['apply', 'Put on the plan', 'btn-primary'],
  ['withdraw', 'Cancel it', ''],
];

const EVENT_WORD = {
  marked: 'marked it off the road', remove: 'put it back on the road', apply: 'put it on the plan',
  withdraw: 'cancelled it', requested: 'asked for it', approve: 'approved it', reject: 'did not approve it',
  decline: 'declined it', requestCancel: 'asked to cancel it', keep: 'kept it booked',
};

const statusBadge = (r) => html`<span class="status status-${r.status}">${r.statusLabel}</span>`;
const dates = (r) => (r.start === r.end ? fmtDate(r.start) : `${fmtDate(r.start, 'dm')} – ${fmtDate(r.end)}`);

export async function render(root, params) {
  let scope = null;
  let counts = {};

  root.innerHTML = html`
    <section class="leave">
      <div class="toolbar">
        <nav class="subtabs" aria-label="Bookings">${SCOPES.map(([k, l]) => html`<a href="#/offroad/${k}" data-scope="${k}">${l}<span class="count" hidden></span></a>`)}</nav>
        <div class="spacer"></div>
        <button class="btn btn-primary" data-act="new">Mark a vehicle off the road</button>
      </div>
      <div class="req-list"></div>
    </section>`;
  const list = $('.req-list', root);

  async function refreshCounts() {
    const current = await get('/offroad?scope=current').catch(() => []);
    counts = { current: current.length };
    for (const [k] of SCOPES) {
      const el = $(`[data-scope=${k}] .count`, root);
      el.hidden = !counts[k];
      el.textContent = counts[k] || '';
    }
  }

  async function load() {
    for (const a of root.querySelectorAll('[data-scope]')) a.classList.toggle('active', a.dataset.scope === scope);
    list.innerHTML = '<div class="loading" aria-busy="true">Loading…</div>';
    try {
      const rows = await get(`/offroad${qs({ scope })}`);
      if (!rows.length) {
        list.innerHTML = html`<div class="empty">${{
          current: 'No vehicles are off the road now or coming up.',
          mine: 'You have not marked any vehicle off the road.',
          all: 'No off-road bookings yet.',
        }[scope]}</div>`;
        return;
      }
      list.innerHTML = html`${rows.map((r) => html`
        <button class="req card" data-id="${r.id}">
          <div class="req-top"><strong>${r.fleetNumber}</strong> ${statusBadge(r)}</div>
          <div class="req-main">${r.reason?.label || r.reasonCode}${r.reason?.urgency !== 'routine' ? html` <span class="badge badge-error">${r.reason?.urgency}</span>` : ''}</div>
          <div class="req-dates">${dates(r)} · ${plural(r.days, 'day')} off the plan</div>
          <div class="muted small">Marked by ${r.createdByName || 'someone'} on ${fmtDate(String(r.createdAt).slice(0, 10), 'dm')}${r.lockdowns.length ? html` · <span class="lock-name">In lockdown: ${r.lockdowns.map((l) => l.name).join(', ')}</span>` : ''}</div>
        </button>`)}`;
    } catch (e) {
      list.innerHTML = html`<div class="empty">${e.message}</div>`;
    }
  }

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (b) showRequest(Number(b.dataset.id));
  });
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-act=new]')) newRequest();
  });

  // ---- one booking ----
  async function showRequest(id) {
    let detail;
    try { detail = await get(`/offroad/${id}`); } catch (e) { return toast(e.message, 'error'); }
    const r = detail.request;
    const acts = ACTIONS.filter(([k]) => r.actions[k]);
    const d = dialog(`${r.fleetNumber}: ${r.reason?.label || r.reasonCode}`, html`
      <p>${statusBadge(r)} ${dates(r)}</p>
      ${r.note ? html`<p class="req-note">${r.note}</p>` : ''}
      ${r.decisionNote ? html`<p class="req-note"><strong>Note from an earlier version:</strong> ${r.decisionNote}</p>` : ''}
      <ul class="stats">
        <li class="stat"><b>${detail.allocatedDays}</b><small>days the team loses the vehicle</small></li>
        <li class="stat"><b>${detail.alreadyOffDays}</b><small>days already off the road</small></li>
        <li class="stat${detail.coverWarnings ? ' warn' : ''}"><b>${detail.coverWarnings}</b><small>days below the team's minimum</small></li>
      </ul>
      ${detail.clashes.length ? html`<div class="warn-box">Overlaps ${plural(detail.clashes.length, 'other booking')} for this vehicle: ${detail.clashes.map((c) => html`${reasonLabel(c.reasonCode)} ${fmtDate(c.start, 'dm')}–${fmtDate(c.end, 'dm')} `)}</div>` : ''}
      ${r.lockdowns.length ? html`<div class="lock-box">In an operational lockdown: ${r.lockdowns.map((l) => l.name).join(', ')}.${r.reason?.urgency === 'routine' ? ' Routine work: make sure the team can spare the vehicle.' : ' Safety and statutory work goes ahead in a lockdown.'}</div>` : ''}
      <div class="table-wrap"><table class="day-table">
        <thead><tr><th>Day</th><th>Plan</th><th>Team available</th></tr></thead>
        <tbody>${detail.days.map((x) => {
          const info = x.code ? codeInfo(x.code) : null;
          return html`<tr class="${x.allocated ? '' : 'muted'}">
            <td>${fmtDate(x.date, 'dow')} ${fmtDate(x.date, 'dm')}${x.publicHoliday ? html` <small class="ph-name">${x.publicHoliday}</small>` : ''}${x.lockdown ? html` <small class="lock-name">${x.lockdown}</small>` : ''}</td>
            <td>${info ? html`<span class="chip" style="background:${info.color};color:${contrast(info.color)}">${x.code === '*' ? '–' : x.code}</span> ${info.label}` : html`<span class="muted">Nothing planned</span>`}</td>
            <td class="${x.coverLow ? 'warn' : ''}">${x.teamAfter ?? ''}${x.coverLow ? ' - below minimum' : ''}</td></tr>`;
        })}</tbody>
      </table></div>
      <h3>History</h3>
      <ol class="history">${detail.events.map((ev) => html`<li><strong>${ev.userName || 'Someone'}</strong> ${EVENT_WORD[ev.action] || ev.action.replace(/([A-Z])/g, ' $1').toLowerCase()} · ${new Date(ev.at).toLocaleString()}${ev.note ? html`<br><span class="muted">${ev.note}</span>` : ''}</li>`)}</ol>`, {
      wide: true,
      actions: acts.map(([k, label, cls]) => `<button type="button" class="btn ${cls}" data-action="${k}">${esc(label)}</button>`).join(''),
    });
    d.addEventListener('click', async (e) => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (!action) return;
      try {
        await post(`/offroad/${id}/${action}`, {});
        toast({
          apply: `${r.fleetNumber} is off the road on the plan`,
          remove: `${r.fleetNumber} is back on the road: the plan has what it had before, except days changed since`,
          withdraw: 'Cancelled',
        }[action], 'success', 5000);
        d.close();
        load();
        refreshCounts();
      } catch (ex) { toast(ex.message, 'error', 6000); }
    });
  }

  // ---- mark a vehicle off the road: straight onto the plan ----
  async function newRequest(vehicleId = null) {
    let vehicles;
    try { vehicles = await get('/vehicles'); } catch (e) { return toast(e.message, 'error'); }
    const bookable = vehicles.filter((v) => v.active);
    if (!bookable.length) return toast('Add a vehicle first, under Manage → Vehicles.', 'warn', 6000);
    const today = todayIso();
    const d = formDialog('Mark a vehicle off the road', html`
      <div class="form-grid">
        <label class="span2">Vehicle<select name="vehicleId" required>
          <option value="">Choose…</option>
          ${bookable.map((v) => html`<option value="${v.id}" ${v.id === vehicleId ? 'selected' : ''}>${v.fleetNumber}${v.registration ? ` · ${v.registration}` : ''}</option>`)}
        </select></label>
        <label class="span2">Why<select name="reasonCode" required>
          <option value="">Choose…</option>
          ${state.meta.offroadReasons.map((r) => html`<option value="${r.code}">${r.label}${r.urgency !== 'routine' ? ` (${r.urgency})` : ''}</option>`)}
        </select></label>
        <label>First day<input type="date" name="start" required value="${today}" /></label>
        <label>Last day<input type="date" name="end" required value="${today}" /></label>
        <label class="span2">Note<textarea name="note" rows="2" maxlength="500" placeholder="What is wrong, where it is going, who to contact"></textarea></label>
        <div class="span2 offroad-preview small muted" aria-live="polite">Choose a vehicle, a reason and the days to see what it means for the plan.</div>
      </div>
      <p class="small muted">It goes on the plan straight away. "Back on the road" takes it off again and puts back what the plan had.</p>`, async (f) => {
      if (f.end < f.start) throw new Error('The last day must be on or after the first day');
      const res = await post('/offroad', { ...f, vehicleId: Number(f.vehicleId) });
      const r = res.request;
      toast(`${r.fleetNumber} is off the road on the plan, ${fmtDate(r.start, 'dm')}${r.end !== r.start ? `–${fmtDate(r.end, 'dm')}` : ''}${res.clashes?.length ? `. It overlaps ${plural(res.clashes.length, 'other booking')}.` : ''}`, res.clashes?.length ? 'warn' : 'success', 6000);
      scope = 'current';
      history.replaceState(null, '', '#/offroad/current');
      load();
      refreshCounts();
    }, { okLabel: 'Mark off the road' });

    // What it means for the plan, as the form is filled in.
    const box = $('.offroad-preview', d);
    const form = d.querySelector('form');
    const preview = debounce(async () => {
      const f = Object.fromEntries(new FormData(form));
      if (!f.vehicleId || !f.reasonCode || !f.start || !f.end) return;
      if (f.end < f.start) { box.className = 'span2 offroad-preview small warn'; box.textContent = 'The last day must be on or after the first day.'; return; }
      try {
        const p = await get(`/offroad/preview${qs({ vehicleId: f.vehicleId, reasonCode: f.reasonCode, start: f.start, end: f.end })}`);
        const bits = [`Takes the vehicle off ${plural(p.allocatedDays, 'planned day')}.`];
        if (p.alreadyOffDays) bits.push(`${plural(p.alreadyOffDays, 'day')} already off the road.`);
        if (p.coverWarnings) bits.push(`${p.teamName || 'The team'} drops below its minimum of ${p.minAvailable} on ${plural(p.coverWarnings, 'day')}.`);
        if (p.clashes.length) bits.push(`Overlaps ${plural(p.clashes.length, 'other booking')} for this vehicle.`);
        if (p.lockdowns.length) bits.push(`Routine work in a lockdown (${p.lockdowns.join(', ')}): make sure the team can spare it.`);
        box.className = `span2 offroad-preview small ${p.coverWarnings || p.clashes.length || p.lockdowns.length ? 'warn' : 'muted'}`;
        box.textContent = bits.join(' ');
      } catch (ex) {
        box.className = 'span2 offroad-preview small warn';
        box.textContent = ex.message;
      }
    }, 250);
    form.addEventListener('input', preview);
    form.addEventListener('change', preview);
    preview();
  }

  const onChanged = (e) => {
    if (e.detail.type === 'offroad') {
      if (!document.querySelector('dialog[open]')) load();
      refreshCounts();
    }
  };
  addEventListener('fleet:changed', onChanged);

  await refreshCounts();
  if (params[0] === 'new') {
    scope = 'current';
    history.replaceState(null, '', '#/offroad/current');
    newRequest(Number(params[1]) || null);
  } else {
    scope = SCOPES.some(([k]) => k === params[0]) ? params[0] : 'current';
  }
  await load();
  return () => removeEventListener('fleet:changed', onChanged);
}
