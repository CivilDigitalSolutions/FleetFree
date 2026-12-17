// Ring-fencing vehicles out of service for servicing, MOT, repair and defects:
// the counterpart of booking leave. Anyone in the team can ask for a vehicle
// to come off the road; someone else approves it and books it onto the plan,
// because nobody signs off their own booking. The in-browser API works out who
// may do what (core/offroad-rules.js) and sends it with each booking as `actions`.

import { get, post, qs } from '../api.js';
import { state, seesDetail, codeInfo, reasonLabel } from '../state.js';
import { $, esc, html, raw, toast, dialog, formDialog, promptDialog, todayIso, fmtDate, contrast, plural } from '../util.js';

const SCOPES = [
  ['decide', 'To approve'],
  ['book', 'To book in'],
  ['mine', 'Asked by me'],
  ['all', 'All'],
];

const ACTIONS = [
  ['approve', 'Approve', 'btn-primary'],
  ['apply', 'Book onto the plan', 'btn-primary'],
  ['keep', 'Keep booked', ''],
  ['remove', 'Remove from the plan', 'btn-danger'],
  ['reject', 'Do not approve', 'btn-danger'],
  ['decline', 'Decline', 'btn-danger'],
  ['requestCancel', 'Ask to cancel', ''],
  ['withdraw', 'Withdraw', ''],
];
const NEEDS_REASON = new Set(['reject', 'decline']);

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
        <button class="btn btn-primary" data-act="new">Book a vehicle off the road</button>
      </div>
      <div class="req-list"></div>
    </section>`;
  const list = $('.req-list', root);

  async function refreshCounts() {
    const [decide, book] = await Promise.all([get('/offroad?scope=decide'), get('/offroad?scope=book')]).catch(() => [[], []]);
    counts = { decide: decide.length, book: book.filter((r) => r.actions.apply || r.actions.remove || r.actions.keep).length };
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
          decide: 'Nothing waiting for your approval.',
          book: 'Nothing approved and waiting to be booked in.',
          mine: 'You have not asked for any vehicle to come off the road.',
          all: 'No off-road bookings yet.',
        }[scope]}</div>`;
        return;
      }
      list.innerHTML = html`${rows.map((r) => html`
        <button class="req card" data-id="${r.id}">
          <div class="req-top"><strong>${r.fleetNumber}</strong> ${statusBadge(r)}</div>
          <div class="req-main">${r.reason?.label || r.reasonCode}${r.reason?.urgency !== 'routine' ? html` <span class="badge badge-error">${r.reason?.urgency}</span>` : ''}</div>
          <div class="req-dates">${dates(r)} · ${plural(r.days, 'day')} off the plan</div>
          <div class="muted small">Asked by ${r.createdByName || 'someone'} on ${fmtDate(String(r.createdAt).slice(0, 10), 'dm')}${r.lockdowns.length ? html` · <span class="lock-name">In lockdown: ${r.lockdowns.map((l) => l.name).join(', ')}</span>` : ''}</div>
          ${r.actions.needsSupervisor ? html`<div class="warn small">Routine work in a lockdown: a planner supervisor needs to book this in.</div>` : ''}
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
      ${r.decisionNote ? html`<p class="req-note"><strong>Decision:</strong> ${r.decisionNote}</p>` : ''}
      <ul class="stats">
        <li class="stat"><b>${detail.allocatedDays}</b><small>days the team loses the vehicle</small></li>
        <li class="stat"><b>${detail.alreadyOffDays}</b><small>days already off the road</small></li>
        <li class="stat${detail.coverWarnings ? ' warn' : ''}"><b>${detail.coverWarnings}</b><small>days below the team's minimum</small></li>
      </ul>
      ${detail.clashes.length ? html`<div class="warn-box">Overlaps ${plural(detail.clashes.length, 'other booking')} for this vehicle: ${detail.clashes.map((c) => html`${reasonLabel(c.reasonCode)} ${fmtDate(c.start, 'dm')}–${fmtDate(c.end, 'dm')} `)}</div>` : ''}
      ${r.lockdowns.length ? html`<div class="lock-box">In an operational lockdown: ${r.lockdowns.map((l) => l.name).join(', ')}.${r.reason?.urgency === 'routine' ? ' Routine work: check the team can spare the vehicle before booking it in.' : ' Safety and statutory work is not held up by a lockdown.'}</div>` : ''}
      ${r.actions.needsSupervisor ? html`<p class="warn">Only a planner supervisor or an administrator can book this in while the lockdown lasts.</p>` : ''}
      <div class="table-wrap"><table class="day-table">
        <thead><tr><th>Day</th><th>Plan now</th><th>Team available after</th></tr></thead>
        <tbody>${detail.days.map((x) => {
          const info = x.code ? codeInfo(x.code) : null;
          return html`<tr class="${x.allocated ? '' : 'muted'}">
            <td>${fmtDate(x.date, 'dow')} ${fmtDate(x.date, 'dm')}${x.publicHoliday ? html` <small class="ph-name">${x.publicHoliday}</small>` : ''}${x.lockdown ? html` <small class="lock-name">${x.lockdown}</small>` : ''}</td>
            <td>${info ? html`<span class="chip" style="background:${info.color};color:${contrast(info.color)}">${x.code === '*' ? '–' : x.code}</span> ${info.label}` : html`<span class="muted">Nothing planned</span>`}</td>
            <td class="${x.coverLow ? 'warn' : ''}">${x.teamAfter ?? ''}${x.coverLow ? ' - below minimum' : ''}</td></tr>`;
        })}</tbody>
      </table></div>
      <h3>History</h3>
      <ol class="history">${detail.events.map((ev) => html`<li><strong>${ev.userName || 'Someone'}</strong> ${ev.action.replace(/([A-Z])/g, ' $1').toLowerCase()} · ${new Date(ev.at).toLocaleString()}${ev.note ? html`<br><span class="muted">${ev.note}</span>` : ''}</li>`)}</ol>`, {
      wide: true,
      actions: acts.map(([k, label, cls]) => `<button type="button" class="btn ${cls}" data-action="${k}">${esc(label)}</button>`).join(''),
    });
    d.addEventListener('click', async (e) => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (!action) return;
      let note = null;
      if (NEEDS_REASON.has(action)) {
        note = await promptDialog('Give a reason', 'So whoever asked knows why', { required: true, okLabel: 'Send' });
        if (note == null) return;
      }
      try {
        await post(`/offroad/${id}/${action}`, note ? { note } : {});
        toast({
          approve: 'Approved', apply: 'Booked onto the plan', keep: 'Kept on the plan', remove: 'Removed from the plan',
          reject: 'Not approved', decline: 'Declined', requestCancel: 'Cancellation asked for', withdraw: 'Withdrawn',
        }[action], 'success');
        d.close();
        load();
        refreshCounts();
      } catch (ex) { toast(ex.message, 'error', 6000); }
    });
  }

  // ---- ask for a vehicle to come off the road ----
  async function newRequest(vehicleId = null) {
    let vehicles;
    try { vehicles = await get('/vehicles'); } catch (e) { return toast(e.message, 'error'); }
    const mine = new Set(state.user.teamIds);
    const bookable = vehicles.filter((v) => v.active && (seesDetail() || (!v.restricted && mine.has(v.teamId))));
    if (!bookable.length) return toast('There are no vehicles you can book off the road. You can book vehicles in your own team.', 'warn', 6000);
    const today = todayIso();
    formDialog('Book a vehicle off the road', html`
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
        <label class="span2">Note<textarea name="note" rows="3" maxlength="500" placeholder="What is wrong, where it is going, who to contact"></textarea></label>
        <p class="span2 small muted">${raw('Safety work (a defect, a recall, a collision) and MOTs go ahead in an operational lockdown; routine work is flagged so whoever books it in can check it can be spared.')}</p>
      </div>`, async (f) => {
      if (f.end < f.start) throw new Error('The last day must be on or after the first day');
      const res = await post('/offroad', { ...f, vehicleId: Number(f.vehicleId) });
      toast(res.clashes?.length
        ? `Asked for. Note: it overlaps ${plural(res.clashes.length, 'other booking')} for this vehicle.`
        : 'Asked for. Someone else in the team needs to approve it.', res.clashes?.length ? 'warn' : 'success', 6000);
      scope = 'mine';
      history.replaceState(null, '', '#/offroad/mine');
      load();
      refreshCounts();
    }, { okLabel: 'Ask' });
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
    scope = 'mine';
    history.replaceState(null, '', '#/offroad/mine');
    newRequest(Number(params[1]) || null);
  } else {
    scope = SCOPES.some(([k]) => k === params[0]) ? params[0] : counts.decide ? 'decide' : counts.book ? 'book' : 'mine';
  }
  await load();
  return () => removeEventListener('fleet:changed', onChanged);
}
