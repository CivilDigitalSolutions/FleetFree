// One day: what each available vehicle is actually doing — patrol, transport
// run, standby. Postings sit over the plan and never change it or its counts.
//
// Everyone in the team can post any vehicle. The published spreadsheet shows
// today's postings too, without the detail for restricted vehicles.

import { get, put, qs } from '../api.js';
import { codeInfo, canPost, seesDetail } from '../state.js';
import { $, html, toast, addDays, todayIso, fmtDate, contrast, debounce, store } from '../util.js';

export async function render(root, params) {
  let date = /^\d{4}-\d{2}-\d{2}$/.test(params[0] || '') ? params[0] : todayIso();
  let plan = null;
  let postings = null;
  const hideOff = { on: store.get('day.hideOff', false) };

  root.innerHTML = html`
    <section class="dayview">
      <div class="toolbar">
        <div class="group">
          <button class="btn icon-btn" data-act="prev" aria-label="Previous day">‹</button>
          <button class="btn" data-act="today">Today</button>
          <button class="btn icon-btn" data-act="next" aria-label="Next day">›</button>
          <input type="date" class="date-jump" aria-label="Go to date" />
        </div>
        <h1 class="day-title"></h1>
        <label class="check"><input type="checkbox" data-f="hideOff" /> Hide vehicles not available</label>
      </div>
      <div class="day-body"></div>
    </section>`;
  const body = $('.day-body', root);
  $('[data-f=hideOff]', root).checked = hideOff.on;

  const setDate = (d) => {
    date = d;
    history.replaceState(null, '', `#/day/${d}`);
    load();
  };
  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'prev') setDate(addDays(date, -1));
    else if (act === 'next') setDate(addDays(date, 1));
    else if (act === 'today') setDate(todayIso());
  });
  $('.date-jump', root).addEventListener('change', (e) => { if (e.target.value) setDate(e.target.value); });
  $('[data-f=hideOff]', root).addEventListener('change', (e) => {
    hideOff.on = e.target.checked;
    store.set('day.hideOff', hideOff.on);
    draw();
  });

  async function load({ quiet = false } = {}) {
    $('.day-title', root).textContent = fmtDate(date, 'long');
    $('.date-jump', root).value = date;
    if (!quiet) body.innerHTML = '<div class="loading" aria-busy="true">Loading…</div>';
    try {
      [plan, postings] = await Promise.all([
        get(`/plan${qs({ from: date, to: date })}`),
        get(`/postings${qs({ from: date, to: date })}`),
      ]);
      draw();
    } catch (e) {
      body.innerHTML = html`<div class="empty">${e.message}</div>`;
    }
  }

  function draw() {
    const codeAt = new Map(plan.allocations.map(([v, , c]) => [v, c]));
    const postingAt = new Map(postings.postings.map((p) => [p.vehicleId, p]));
    const types = postings.types.filter((t) => t.active);
    const typeById = new Map(postings.types.map((t) => [t.id, t]));
    const visibleTeams = postings.teamIds ? new Set(postings.teamIds) : null;
    const teams = plan.teams.filter((t) => !visibleTeams || visibleTeams.has(t.id));
    const hol = plan.holidays[date];
    const locks = plan.lockdowns;

    if (!teams.length) {
      body.innerHTML = html`<div class="empty">${visibleTeams
        ? 'There are no teams yet. Add teams and vehicles under Manage.'
        : 'No teams yet.'}</div>`;
      return;
    }

    body.innerHTML = html`
      ${hol ? html`<p class="holiday-tag">${hol}</p>` : ''}
      ${locks.map((l) => html`<p class="lock-box"><strong>Lockdown: ${l.name}</strong> ${l.teamId ? html`(${plan.teams.find((t) => t.id === l.teamId)?.name || ''})` : '(all teams)'} ${fmtDate(l.start, 'dm')} – ${fmtDate(l.end, 'dm')}${l.note ? html` · ${l.note}` : ''}</p>`)}
      ${teams.map((t) => {
        const vehicles = plan.vehicles.filter((v) => v.teamId === t.id);
        const editable = canPost(t.id);
        const items = vehicles.map((v) => {
          const code = codeAt.get(v.id) || null;
          const info = code ? codeInfo(code) : null;
          const available = !code || info.category === 'duty';
          return { v, code, info, available, posting: postingAt.get(v.id) || null };
        });
        const shown = hideOff.on ? items.filter((x) => x.available || x.posting) : items;
        const avail = items.filter((x) => x.available).length;
        const posted = items.filter((x) => x.available && x.posting?.typeId).length;
        const low = t.minAvailable != null && avail < t.minAvailable;
        return html`<article class="card post-card">
          <h2>${t.name} <small class="${low ? 'warn' : 'muted'}">${posted} of ${avail} available posted${t.minAvailable != null ? ` · minimum ${t.minAvailable}` : ''}</small></h2>
          ${shown.length ? html`<div class="post-list">${shown.map((x) => row(x, editable, types, typeById))}</div>` : html`<p class="muted">No vehicles${hideOff.on && items.length ? ' available' : ''}.</p>`}
        </article>`;
      })}`;
  }

  function row({ v, code, info, available, posting }, editable, types, typeById) {
    const t = posting?.typeId ? typeById.get(posting.typeId) : null;
    const chip = code
      ? html`<span class="chip" style="background:${info.color};color:${contrast(info.color)}" title="${info.label}">${code === '*' ? '–' : code}</span>`
      : html`<span class="chip empty" title="Nothing planned">·</span>`;
    const who = html`<div class="post-who"><strong>${v.fleetNumber}</strong>${v.restricted ? html` <span class="flag flag-restricted" title="Restricted vehicle">R</span>` : ''}${plan.unfit[v.id] ? html` <span class="flag flag-unfit" title="${`Unfit for duty: ${plan.unfit[v.id].join('; ')}`}">!</span>` : ''}<small class="muted">${v.registration || (v.restricted ? 'Restricted' : '')}</small></div>`;
    if (!editable || (v.restricted && !seesDetail())) {
      return html`<div class="post-row${available ? '' : ' off'}">${chip}${who}
        <div class="post-what">${t ? html`<span class="posting-tag" style="background:${t.color};color:${contrast(t.color)}">${t.short || t.name}</span> ${t.name}` : html`<span class="muted">${available ? 'Not posted' : info.label}</span>`}
        ${posting?.time ? html` · ${posting.time}` : ''}${posting?.detail ? html` · ${posting.detail}` : ''}</div></div>`;
    }
    return html`<div class="post-row${available ? '' : ' off'}" data-vid="${v.id}">${chip}${who}
      <div class="post-edit">
        <select name="typeId" aria-label="Posting for ${v.fleetNumber}">
          <option value="">${available ? 'Not posted' : `${info.label} - not posted`}</option>
          ${types.map((x) => html`<option value="${x.id}" ${posting?.typeId === x.id ? 'selected' : ''}>${x.name}</option>`)}
        </select>
        <input type="time" name="time" value="${posting?.time || ''}" aria-label="Start time" />
        <input name="detail" maxlength="200" placeholder="Detail" value="${posting?.detail || ''}" aria-label="Detail" />
        <span class="post-save" aria-live="polite"></span>
      </div></div>`;
  }

  // Each row saves on its own, a moment after the last change to it.
  const pending = new Map();
  const save = async (rowEl) => {
    const vehicleId = Number(rowEl.dataset.vid);
    const f = (n) => $(`[name=${n}]`, rowEl).value.trim();
    const status = $('.post-save', rowEl);
    status.textContent = 'Saving…';
    try {
      await put('/postings', { changes: [{ vehicleId, date, typeId: f('typeId') || null, time: f('time'), detail: f('detail') }] });
      status.textContent = 'Saved';
      setTimeout(() => { if (status.textContent === 'Saved') status.textContent = ''; }, 1500);
    } catch (e) {
      status.textContent = '';
      toast(e.message, 'error');
    }
  };
  const onEdit = (e) => {
    const rowEl = e.target.closest('[data-vid]');
    if (!rowEl) return;
    const id = rowEl.dataset.vid;
    if (!pending.has(id)) pending.set(id, debounce(() => save(rowEl), 500));
    pending.get(id)();
  };
  body.addEventListener('change', onEdit);
  body.addEventListener('input', (e) => { if (e.target.name === 'detail') onEdit(e); });

  const onChanged = (e) => {
    const ev = e.detail;
    // Not while someone is typing on this page: their row would be redrawn under them.
    if (body.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
    const touches = (x) => !x.from || (x.from <= date && x.to >= date);
    if ((ev.type === 'postings' || ev.type === 'plan') && touches(ev)) load({ quiet: true });
    else if (ev.type === 'setup') load({ quiet: true });
  };
  addEventListener('fleet:changed', onChanged);
  await load();
  return () => removeEventListener('fleet:changed', onChanged);
}

