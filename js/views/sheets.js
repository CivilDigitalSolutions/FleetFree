// Spreadsheets: take the plan, the fleet and its items away as a workbook, or
// start from the sheet the team already keeps.
//
// An import is always checked first. The file is sent once to be read and
// previewed, and nothing changes until the same file is sent again with
// "Import". A file with any problem in it imports nothing at all.

import { upload, download, qs } from '../api.js';
import { isPlanner, isAdmin, editsAssets, loadMeta } from '../state.js';
import { $, html, toast, todayIso, addDays, startOfWeek, fmtDate, plural } from '../util.js';

const MAX_BYTES = 10 * 1024 * 1024;

const EXPORTS = [
  ['all', 'Everything: plan, vehicles, items and key'],
  ['plan', 'The plan'],
  ['vehicles', 'Vehicles'],
  ['items', 'Items on vehicles'],
];

const KINDS = {
  vehicles: {
    label: 'Vehicles',
    may: isPlanner,
    help: 'One row per vehicle, matched on fleet number: new fleet numbers are added, known ones updated. Blank cells leave what Fleet holds alone.',
  },
  plan: {
    label: 'The plan',
    may: isPlanner,
    help: 'A row per vehicle (fleet number or registration) and a column per date, holding plan codes. Team headings, totals and other columns are stepped over.',
  },
  items: {
    label: 'Items on vehicles',
    may: editsAssets,
    help: 'A row per item: fleet number, item type, and any of position, serial number, fitted, last checked, expires and note. A row matching an item already recorded (same vehicle, type and position) updates it.',
  },
};

const ACTION = { create: 'Add', update: 'Change', unchanged: 'No change', skip: 'Skip' };

const opt = (value, label, current) => html`<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`;

export async function render(root) {
  root.innerHTML = html`<section class="sheets"><div class="sheets-body"></div></section>`;
  renderSheets($('.sheets-body', root));
}

/** The whole page, also shown as a tab under Manage. */
export function renderSheets(el) {
  const kinds = Object.entries(KINDS).filter(([, k]) => k.may());
  const from = startOfWeek(todayIso());
  el.innerHTML = html`
    <div class="toolbar"><div><h2>Spreadsheets</h2>
      <p class="muted small">Excel (.xlsx) and CSV files, in and out.</p></div></div>
    <div class="cards-2">
      <form class="card" data-export>
        <h3>Export</h3>
        <p class="muted small">Everything in Fleet, unmasked. For the masked copy for viewers, see Team and publishing.</p>
        <div class="form-grid">
          <label class="span2">What<select name="sheet">${EXPORTS.map(([v, l]) => opt(v, l, 'all'))}</select></label>
          <label data-dates>From<input type="date" name="from" required value="${from}" /></label>
          <label data-dates>To<input type="date" name="to" required value="${addDays(from, 27)}" /></label>
          <label class="span2">Format<select name="format">${opt('xlsx', 'Excel workbook (.xlsx)', 'xlsx')}${opt('csv', 'CSV, one sheet (.csv)', 'xlsx')}</select></label>
        </div>
        <div><button class="btn btn-primary" type="submit">Download</button></div>
      </form>
      ${kinds.length ? html`<form class="card" data-import>
        <h3>Import</h3>
        <div class="form-grid">
          <label class="span2">What<select name="kind">${kinds.map(([v, k]) => opt(v, k.label, kinds[0][0]))}</select></label>
          <p class="span2 muted small" data-help></p>
          <fieldset class="span2" data-mode><legend>Blank cells in the sheet</legend>
            <label class="check"><input type="radio" name="mode" value="merge" checked /> Leave the plan as it is</label>
            <label class="check"><input type="radio" name="mode" value="replace" /> Clear the plan for that vehicle and day</label>
          </fieldset>
          ${isAdmin() ? html`<label class="check span2" data-teams><input type="checkbox" name="createTeams" /> Add any team the sheet names that Fleet does not have yet</label>` : ''}
          <label class="span2">File<input type="file" name="file" required accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" /></label>
        </div>
        <div class="row-btns"><button class="btn btn-primary" type="submit">Check the file</button>
          <span class="muted small">or start from a blank template:
            <button class="btn btn-sm" type="button" data-template="xlsx">.xlsx</button>
            <button class="btn btn-sm" type="button" data-template="csv">.csv</button></span></div>
      </form>` : ''}
    </div>
    <div class="import-result" aria-live="polite"></div>`;

  // ── Export ──
  const ex = $('[data-export]', el);
  const syncExport = () => {
    const sheet = ex.sheet.value;
    const dated = sheet === 'all' || sheet === 'plan';
    el.querySelectorAll('[data-dates]').forEach((l) => { l.hidden = !dated; l.querySelector('input').disabled = !dated; });
    const csv = ex.format.querySelector('[value=csv]');
    csv.disabled = sheet === 'all';
    if (csv.disabled && ex.format.value === 'csv') ex.format.value = 'xlsx';
  };
  ex.sheet.onchange = syncExport;
  syncExport();
  ex.onsubmit = async (e) => {
    e.preventDefault();
    const sheet = ex.sheet.value;
    const dated = sheet === 'all' || sheet === 'plan';
    const button = ex.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const range = dated ? { from: ex.from.value, to: ex.to.value } : {};
      const name = await download(`/export${qs({ sheet, format: ex.format.value, ...range })}`);
      toast(`Downloaded ${name}`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  };

  // ── Import ──
  const im = $('[data-import]', el);
  if (!im) return;
  const out = $('.import-result', el);
  const syncImport = () => {
    const kind = im.kind.value;
    $('[data-help]', im).textContent = KINDS[kind].help;
    $('[data-mode]', im).hidden = kind !== 'plan';
    const teams = $('[data-teams]', im);
    if (teams) teams.hidden = kind !== 'vehicles';
    out.innerHTML = '';
  };
  im.kind.onchange = syncImport;
  // A preview is for the file and options it was made with; change either and
  // it goes.
  im.file.onchange = () => { out.innerHTML = ''; };
  im.querySelectorAll('[name=mode], [name=createTeams]').forEach((i) => { i.onchange = () => { out.innerHTML = ''; }; });
  syncImport();

  const options = () => ({
    kind: im.kind.value,
    mode: im.kind.value === 'plan' ? im.querySelector('[name=mode]:checked').value : '',
    createTeams: im.kind.value === 'vehicles' && im.createTeams?.checked ? '1' : '',
  });

  im.querySelectorAll('[data-template]').forEach((b) => {
    b.onclick = async () => {
      try {
        await download(`/import/template${qs({ kind: im.kind.value, format: b.dataset.template })}`);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  im.onsubmit = async (e) => {
    e.preventDefault();
    const file = im.file.files[0];
    if (!file) return;
    if (file.size > MAX_BYTES) {
      out.innerHTML = html`<div class="warn-box">${file.name} is ${(file.size / 1048576).toFixed(1)} MB; the limit is 10 MB. Split it, or import the plan a few months at a time.</div>`;
      return;
    }
    const opts = options();
    out.innerHTML = '<div class="loading" aria-busy="true">Reading the file…</div>';
    try {
      const preview = await upload(`/import${qs({ ...opts, dryRun: '1' })}`, file);
      showPreview(preview, file, opts);
    } catch (err) {
      out.innerHTML = html`<div class="warn-box"><strong>${file.name} could not be read.</strong> ${err.message}</div>`;
    }
  };

  function showPreview(p, file, opts) {
    const s = p.summary;
    const changes = p.kind === 'plan' ? s.set + s.cleared : s.create + s.update;
    const facts = p.kind === 'plan'
      ? [
        `${fmtDate(s.from)} to ${fmtDate(s.to)} (${plural(s.days, 'day')})`,
        `${plural(s.set, 'cell')} to set`,
        ...(s.mode === 'replace' ? [`${plural(s.cleared, 'cell')} to clear`] : []),
        `${plural(s.unchanged, 'cell')} already as the sheet says`,
        `${plural(s.vehicles, 'vehicle')} affected`,
      ]
      : [
        `${plural(s.create, p.kind === 'items' ? 'item' : 'vehicle')} to add`,
        `${plural(s.update, p.kind === 'items' ? 'item' : 'vehicle')} to change`,
        `${s.unchanged} unchanged`,
        ...(s.newTeams?.length ? [`New teams: ${s.newTeams.join(', ')}`] : []),
      ];
    const more = p.errorCount - p.errors.length;
    out.innerHTML = html`<div class="card">
      <h3>${p.filename || file.name}${p.sheet && p.sheet !== 'CSV' ? html` <span class="muted small">sheet “${p.sheet}”</span>` : ''}</h3>
      <ul class="stats">${facts.map((f) => html`<li>${f}</li>`)}</ul>
      ${p.errorCount ? html`<div class="warn-box error-box"><strong>${plural(p.errorCount, 'problem')} to fix before anything can be imported:</strong>
        <ul>${p.errors.map((m) => html`<li>${m}</li>`)}${more > 0 ? html`<li>…and ${more} more</li>` : ''}</ul></div>` : ''}
      ${p.warnings.length ? html`<div class="warn-box"><strong>Worth knowing:</strong><ul>${p.warnings.map((m) => html`<li>${m}</li>`)}</ul></div>` : ''}
      ${p.rows.length ? html`<details ${p.rows.length <= 12 ? 'open' : ''}><summary>Row by row</summary>
        <div class="table-wrap"><table class="day-table"><thead><tr><th>Row</th><th></th><th>What</th><th>Detail</th></tr></thead>
        <tbody>${p.rows.map((r) => html`<tr class="${r.action === 'unchanged' || r.action === 'skip' ? 'muted' : ''}"><td>${r.row}</td><td>${ACTION[r.action] || r.action}</td><td>${r.label}</td><td>${r.detail}</td></tr>`)}</tbody></table></div>
      </details>` : ''}
      <div class="row-btns">
        ${p.errorCount
    ? html`<span class="muted small">Correct the sheet and check it again.</span>`
    : changes
      ? html`<button class="btn btn-primary" data-apply>Import ${plural(changes, p.kind === 'plan' ? 'change' : 'row')}</button>`
      : html`<span class="muted small">Nothing to import: Fleet already matches the sheet.</span>`}
        <button class="btn" data-cancel>${p.errorCount || !changes ? 'Close' : 'Cancel'}</button>
      </div>
    </div>`;
    $('[data-cancel]', out).onclick = () => { out.innerHTML = ''; };
    const apply = $('[data-apply]', out);
    if (!apply) return;
    apply.onclick = async () => {
      apply.disabled = true;
      try {
        // The same file again, without dryRun: checked again, then written.
        await upload(`/import${qs(opts)}`, file);
        toast(`Imported ${file.name}`, 'success');
        im.reset();
        syncImport();
        const what = p.kind === 'items' ? 'item' : 'vehicle';
        const did = p.kind === 'plan'
          ? [`${plural(s.set, 'cell')} set`, ...(s.cleared ? [`${plural(s.cleared, 'cell')} cleared`] : [])]
          : [`${plural(s.create, what)} added`, `${plural(s.update, what)} changed`];
        out.innerHTML = html`<div class="card"><p>Imported ${file.name}: ${did.join(', ')}.</p></div>`;
        await loadMeta().catch(() => {});
      } catch (err) {
        apply.disabled = false;
        toast(err.message, 'error');
      }
    };
  }
}
