// Individually tracked items on each vehicle: extinguishers, tyres, specialist
// windscreens, first-aid kits. Each item has its own dates, because a vehicle
// carries four tyres, not one.
//
//   #/items        what is expired or due, across the fleet
//   #/items/<id>   one vehicle's items
//
// Everyone in the team records items. Items due are in the published
// spreadsheet too, except on restricted vehicles.

import { get, post, put, qs } from '../api.js';
import { state, editsAssets } from '../state.js';
import { $, html, toast, formDialog, confirmDialog, todayIso, fmtDate, debounce } from '../util.js';

const STATUS = {
  expired: ['Expired', 'status-rejected'],
  due: ['Due', 'status-pending'],
  ok: ['In date', 'status-applied'],
};
const statusBadge = (s) => (s ? html`<span class="status ${STATUS[s][1]}">${STATUS[s][0]}</span>` : html`<span class="muted small">No expiry</span>`);

export async function render(root, params) {
  const vehicleId = Number(params[0]) || null;
  let vehicles = [];
  try { vehicles = await get('/vehicles'); } catch { /* the lists below say what went wrong */ }

  root.innerHTML = html`
    <section class="items admin">
      <div class="toolbar">
        <label>Vehicle <select data-f="vehicle">
          <option value="">Everything due, across the fleet</option>
          ${vehicles.map((v) => html`<option value="${v.id}" ${v.id === vehicleId ? 'selected' : ''}>${v.fleetNumber}${v.registration ? ` · ${v.registration}` : ''}</option>`)}
        </select></label>
        <div class="spacer"></div>
        <span class="within-wrap" ${vehicleId ? 'hidden' : ''}><label>Look ahead <select data-f="within">
          <option value="">Each type's own warning period</option>
          <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="365">A year</option>
        </select></label></span>
      </div>
      <div class="items-body"></div>
    </section>`;
  const body = $('.items-body', root);

  $('[data-f=vehicle]', root).addEventListener('change', (e) => {
    location.hash = e.target.value ? `#/items/${e.target.value}` : '#/items';
  });
  $('[data-f=within]', root)?.addEventListener('change', () => loadDue());

  async function loadDue() {
    body.innerHTML = '<div class="loading" aria-busy="true">Loading…</div>';
    try {
      const within = $('[data-f=within]', root).value;
      const r = await get(`/assets/due${qs({ within })}`);
      if (!r.items.length) {
        body.innerHTML = html`<div class="empty">Nothing expired or coming due${r.until ? ` before ${fmtDate(r.until)}` : ''}.</div>`;
        return;
      }
      body.innerHTML = html`<div class="table-wrap"><table class="day-table">
        <thead><tr><th>Vehicle</th><th>Item</th><th>Expires</th><th></th></tr></thead>
        <tbody>${r.items.map((a) => html`<tr>
          <td><a href="#/items/${a.vehicleId}">${a.fleetNumber}</a></td>
          <td>${a.typeName}${a.position ? html` <small class="muted">${a.position}</small>` : ''}${a.serialNumber ? html` <small class="muted">#${a.serialNumber}</small>` : ''}${a.safetyCritical ? html` <span class="badge badge-error" title="The vehicle is flagged unfit for duty when this expires">safety</span>` : ''}</td>
          <td>${fmtDate(a.expiresOn)}</td>
          <td>${statusBadge(a.status)}</td></tr>`)}</tbody>
      </table></div>`;
    } catch (e) {
      body.innerHTML = html`<div class="empty">${e.message}</div>`;
    }
  }

  async function loadVehicle() {
    body.innerHTML = '<div class="loading" aria-busy="true">Loading…</div>';
    const showRemoved = $('[data-f=removed]', root)?.checked;
    try {
      const items = await get(`/vehicles/${vehicleId}/assets${showRemoved ? '?all=1' : ''}`);
      const v = vehicles.find((x) => x.id === vehicleId);
      const can = editsAssets();
      body.innerHTML = html`
        <div class="toolbar">
          <h2>${v?.fleetNumber || 'Vehicle'} ${v?.registration ? html`<small class="muted">${v.registration}</small>` : ''}</h2>
          <div class="spacer"></div>
          <label class="check"><input type="checkbox" data-f="removed" ${showRemoved ? 'checked' : ''} /> Show items taken off</label>
          ${can ? html`<button class="btn btn-primary" data-act="add">Add an item</button>` : ''}
          <a class="btn" href="#/offroad/new/${vehicleId}">Mark off the road</a>
        </div>
        ${items.length ? html`<div class="table-wrap"><table class="day-table">
          <thead><tr><th>Item</th><th>Position</th><th>Serial</th><th>Fitted</th><th>Last checked</th><th>Expires</th><th></th>${can ? html`<th></th>` : ''}</tr></thead>
          <tbody>${items.map((a) => html`<tr class="${a.removedOn ? 'muted' : ''}">
            <td>${a.typeName}${a.safetyCritical ? html` <span class="badge badge-error">safety</span>` : ''}${a.note ? html`<br><small class="muted">${a.note}</small>` : ''}</td>
            <td>${a.position || ''}</td><td>${a.serialNumber || ''}</td>
            <td>${a.fittedOn ? fmtDate(a.fittedOn, 'dm') : ''}</td>
            <td>${a.lastCheckedOn ? fmtDate(a.lastCheckedOn, 'dm') : ''}</td>
            <td>${a.expiresOn ? fmtDate(a.expiresOn) : ''}</td>
            <td>${a.removedOn ? html`<span class="muted small">Taken off ${fmtDate(a.removedOn, 'dm')}</span>` : statusBadge(a.status)}</td>
            ${can ? html`<td class="row-btns">${a.removedOn ? '' : html`<button class="btn btn-sm" data-edit="${a.id}">Check / edit</button><button class="btn btn-sm" data-remove="${a.id}">Take off</button>`}</td>` : ''}
          </tr>`)}</tbody></table></div>`
        : html`<div class="empty">No items recorded on this vehicle.${can ? ' Add the extinguishers, tyres and other items you track.' : ''}</div>`}`;
      $('[data-f=removed]', body).addEventListener('change', () => loadVehicle());
      body.onclick = async (e) => {
        if (e.target.closest('[data-act=add]')) return itemDialog(null);
        const edit = e.target.closest('[data-edit]');
        if (edit) return itemDialog(items.find((a) => a.id === Number(edit.dataset.edit)));
        const rm = e.target.closest('[data-remove]');
        if (rm) {
          const a = items.find((x) => x.id === Number(rm.dataset.remove));
          if (!(await confirmDialog(`Take the ${a.typeName.toLowerCase()}${a.position ? ` (${a.position})` : ''} off this vehicle today? Its record is kept.`, 'Take off'))) return;
          try {
            await post(`/assets/${a.id}/remove`, { date: todayIso() });
            toast('Taken off', 'success');
            loadVehicle();
          } catch (ex) { toast(ex.message, 'error'); }
        }
      };
    } catch (e) {
      body.innerHTML = html`<div class="empty">${e.message}</div>`;
    }
  }

  function itemDialog(a) {
    const types = state.meta.assetTypes.filter((t) => t.active || t.id === a?.assetTypeId);
    if (!types.length) return toast('There are no item types yet. Add them under Manage → Item types.', 'warn', 6000);
    formDialog(a ? `${a.typeName}` : 'Add an item', html`<div class="form-grid">
      ${a ? '' : html`<label class="span2">Type<select name="assetTypeId" required><option value="">Choose…</option>${types.map((t) => html`<option value="${t.id}">${t.name}</option>`)}</select></label>`}
      <label>Position<input name="position" maxlength="60" placeholder="e.g. Front offside" value="${a?.position || ''}" /></label>
      <label>Serial number<input name="serialNumber" maxlength="80" value="${a?.serialNumber || ''}" /></label>
      <label>Fitted<input type="date" name="fittedOn" value="${a?.fittedOn || ''}" /></label>
      <label>Last checked<input type="date" name="lastCheckedOn" value="${a?.lastCheckedOn || ''}" /></label>
      <label>Expires<input type="date" name="expiresOn" value="${a?.expiresOn || ''}" /></label>
      ${a ? html`<label class="check"><input type="checkbox" name="checkedToday" /> Checked today</label>` : ''}
      <label class="span2">Note<textarea name="note" rows="2" maxlength="500">${a?.note || ''}</textarea></label>
    </div>`, async (f) => {
      const { checkedToday, ...fields } = f;
      if (checkedToday) fields.lastCheckedOn = todayIso();
      if (a) await put(`/assets/${a.id}`, fields);
      else await post(`/vehicles/${vehicleId}/assets`, { ...fields, assetTypeId: Number(fields.assetTypeId) });
      toast('Saved', 'success');
      loadVehicle();
    });
  }

  const reload = debounce(() => (vehicleId ? loadVehicle() : loadDue()), 300);
  const onChanged = (e) => {
    if (document.querySelector('dialog[open]')) return;
    // An event without a vehicle (an import) may touch any of them.
    if (e.detail.type === 'assets' && (!vehicleId || e.detail.vehicleId == null || e.detail.vehicleId === vehicleId)) reload();
    else if (e.detail.type === 'setup') reload();
  };
  addEventListener('fleet:changed', onChanged);
  if (vehicleId) await loadVehicle();
  else await loadDue();
  return () => removeEventListener('fleet:changed', onChanged);
}
