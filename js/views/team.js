// Team and publishing: who is in the team, where the fleet is kept, and the
// read-only spreadsheet for everyone who only needs to look.

import { get, put, saveFile } from '../api.js';
import { loadMeta } from '../state.js';
import { $, html, toast, formDialog, fmtDate } from '../util.js';
import { supportsFolders, pickFolder, inspectFolder, createFolderSession } from '../session.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const when = (iso) => (iso ? `${fmtDate(iso.slice(0, 10), 'dm')} ${new Date(iso).toTimeString().slice(0, 5)}` : 'Not yet');

export async function render(root, params, session) {
  const draw = async () => {
    const t = await get('/team');
    const s = t.settings;
    const folder = t.kind === 'folder';
    const published = await session.lastPublishedInfo();
    root.innerHTML = html`
      <section class="admin team-page">
        <div class="toolbar"><div><h2>Team and publishing</h2>
          <p class="muted small">${folder ? html`Kept in the team folder <strong>${t.label}</strong>. Each person's changes are in their own file there; OneDrive or SharePoint syncs them.` : 'Kept in this browser only. Nobody else can see it, and clearing the browser\'s data deletes it: download a backup now and then, or move it into a team folder.'}</p></div></div>

        <div class="cards-2">
          <form class="card" data-form="fleet">
            <h3>The fleet</h3>
            <div class="form-grid">
              <label class="span2">Name<input name="name" required maxlength="80" value="${s.name}" /></label>
              <div class="span2"><button class="btn btn-primary" type="submit">Save</button></div>
            </div>
          </form>

          <div class="card">
            <h3>People</h3>
            <p class="muted small">Everyone who has opened this fleet. Anyone with edit access to the folder can join: there are no accounts to manage.</p>
            <table class="day-table"><thead><tr><th>Name</th><th>Last change</th><th></th></tr></thead>
              <tbody>${t.members.map((m) => html`<tr><td>${m.name}${m.you ? html` <small class="muted">(you)</small>` : ''}</td><td>${when(m.lastChange)}</td>
                <td>${m.id === s.publisher ? html`<span class="badge">publisher</span>` : ''}</td></tr>`)}</tbody></table>
          </div>
        </div>

        <form class="card" data-form="publish">
          <h3>Read-only spreadsheet for viewers</h3>
          <p class="muted small">One person's Fleet writes <strong>${s.publishFile}</strong>${folder ? ' into the team folder' : ''}, a short while after changes stop. Share just that file with the people who need to see the plan, as view only. It holds the plan, today's postings, off-road bookings and items due, with private codes and restricted vehicles' details hidden.</p>
          <div class="form-grid">
            <label>Publisher<select name="publisher" ${folder ? '' : 'disabled'}>
              <option value="">Nobody (not published)</option>
              ${t.members.map((m) => html`<option value="${m.id}" ${m.id === s.publisher ? 'selected' : ''}>${m.name}${m.you ? ' (you)' : ''}</option>`)}
            </select></label>
            <label>File name<input name="publishFile" required maxlength="80" value="${s.publishFile}" /></label>
            <label>Weeks before this week<input type="number" name="publishWeeksBack" min="0" max="8" value="${s.publishWeeksBack}" /></label>
            <label>Weeks after this week<input type="number" name="publishWeeksAhead" min="0" max="52" value="${s.publishWeeksAhead}" /></label>
            <p class="span2 small muted">Choose someone whose computer is on most days. Only the publisher writes the file, so OneDrive never has two versions to choose between. The publisher's Fleet also keeps a snapshot that stops change files growing.</p>
            <div class="span2 row-btns">
              <button class="btn btn-primary" type="submit">Save</button>
              ${folder && t.isPublisher ? html`<button class="btn" type="button" data-act="publish">Publish now</button>` : ''}
              <button class="btn" type="button" data-act="download">Download a copy</button>
            </div>
            ${folder ? html`<p class="span2 small">${t.isPublisher ? html`Last published from this computer: <strong>${when(published?.at)}</strong>.` : html`Published by ${t.publisherName || 'nobody yet'}.`}</p>` : ''}
          </div>
        </form>

        <div class="card">
          <h3>Housekeeping</h3>
          <p class="small">${t.snapshot ? html`Last snapshot ${when(t.snapshot.madeAt)} by ${t.snapshot.madeBy}.` : 'No snapshot yet.'} ${t.pendingChanges} change${t.pendingChanges === 1 ? '' : 's'} since.</p>
          <div class="row-btns">
            ${t.isPublisher ? html`<button class="btn" data-act="snapshot">Make a snapshot now</button>` : ''}
            ${!folder && supportsFolders() ? html`<button class="btn btn-primary" data-act="move">Move this fleet into a team folder…</button>` : ''}
          </div>
        </div>
      </section>`;
  };

  root.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target.closest('form');
    const f = Object.fromEntries(new FormData(form));
    try {
      await put('/settings', f);
      await loadMeta();
      toast('Saved', 'success');
      await draw();
    } catch (ex) {
      toast(ex.message, 'error', 6000);
    }
  };

  root.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const b = e.target.closest('button');
    b.disabled = true;
    try {
      if (act === 'publish') {
        await session.publish();
        toast(`Published ${session.settings.publishFile}`, 'success');
      } else if (act === 'download') {
        saveFile(session.settings.publishFile, await session.workbook(), XLSX);
      } else if (act === 'snapshot') {
        await session.store.writeSnapshot();
        toast('Snapshot made', 'success');
      } else if (act === 'move') {
        await moveToFolder(session);
        return;
      }
      await draw();
    } catch (ex) {
      toast(ex.message, 'error', 6000);
    } finally {
      b.disabled = false;
    }
  };

  const onChanged = (e) => { if (e.detail.source === 'remote' && !document.querySelector('dialog[open]') && !root.contains(document.activeElement)) draw(); };
  addEventListener('fleet:changed', onChanged);
  await draw();
  return () => removeEventListener('fleet:changed', onChanged);
}

async function moveToFolder(session) {
  let dir;
  try { dir = await pickFolder(); } catch (ex) { if (ex.name === 'AbortError') return; throw ex; }
  const found = await inspectFolder(dir);
  if (found.kind === 'team' || found.kind === 'damaged') throw new Error('That folder already holds a fleet. Choose an empty folder.');
  formDialog(`Move the fleet into ${dir.name}`, html`<div class="form-grid">
    <p class="span2 muted">Everything in this browser is copied into the folder, and Fleet opens it from there. The copy in this browser is left as it was.</p>
    <label class="span2">Your name, as the team will see it<input name="myName" required maxlength="80" value="${session.store.me.name}" /></label>
  </div>`, async (f) => {
    const next = await createFolderSession(dir, { fleetName: session.settings.name, myName: f.myName, from: session.store.state });
    await next.store.flush();
    // Reload into the folder: the start screen opens the folder just chosen.
    location.hash = '#/team';
    location.reload();
  }, { okLabel: 'Move it' });
  $('dialog input')?.focus();
}
