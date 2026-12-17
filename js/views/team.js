// Team and publishing: who is in the team, where the fleet is kept, and the
// read-only spreadsheet for everyone who only needs to look.

import { get, put, post, saveFile, download } from '../api.js';
import { loadMeta } from '../state.js';
import { $, html, toast, formDialog, fmtDate, todayIso, addDays, startOfWeek } from '../util.js';
import { supportsFolders, supportsSaveLocation, pickFolder, inspectFolder, createFolderSession } from '../session.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const when = (iso) => (iso ? `${fmtDate(iso.slice(0, 10), 'dm')} ${new Date(iso).toTimeString().slice(0, 5)}` : 'Not yet');

export async function render(root, params, session) {
  const draw = async () => {
    const [t, ar] = await Promise.all([get('/team'), get('/archive')]);
    const s = t.settings;
    const folder = t.kind === 'folder';
    const published = await session.lastPublishedInfo();
    await session.targetReady;
    const loc = session.saveLocation;
    const mine = t.isPublisher || t.isBackupPublisher;
    const fileAt = await session.publishedModified();
    const backups = new Set(t.backupPublishers.map((b) => b.id));
    // What "weeks before / after" come to today, so the setting explains itself.
    const monday = startOfWeek(todayIso());
    const span = (back, ahead) => `${fmtDate(addDays(monday, -7 * back), 'dm')} to ${fmtDate(addDays(monday, 7 * (ahead + 1) - 1), 'dmy')}`;
    const whereText = loc.kind === 'chosen'
      ? html`<strong>${loc.name}</strong>, in the place you chose on this computer`
      : loc.kind === 'folder' ? html`<strong>${loc.name}</strong>, in the team folder` : 'Nowhere yet: choose where to save it';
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
          <p class="muted small">The publisher's Fleet saves this spreadsheet a short while after changes stop: in the team folder, or wherever the publisher chooses. Share just that file with the people who need to see the plan, as view only. It holds the plan, today's postings, off-road bookings and items due, with private codes and restricted vehicles' details hidden.</p>
          ${fileAt ? html`<p class="small">The spreadsheet ${session.saveLocation.kind === 'chosen' ? 'you publish to' : 'in the team folder'} was last updated <strong>${when(new Date(fileAt).toISOString())}</strong>.</p>` : ''}
          ${mine ? html`<div class="save-where">
            <div><span class="small muted">From this computer it is saved as</span><br>${whereText}${loc.kind === 'chosen' && folder ? html`<br><span class="small warn">${s.publishFile} in the team folder is not updated from this computer while this place is chosen.</span>` : ''}</div>
            <div class="row-btns">
              ${supportsSaveLocation() ? html`<button class="btn" type="button" data-act="choose-location">${loc.kind === 'chosen' ? 'Change where it is saved…' : 'Choose where to save it…'}</button>` : ''}
              ${loc.kind === 'chosen' ? html`<button class="btn btn-ghost" type="button" data-act="forget-location">${folder ? 'Save it in the team folder instead' : 'Stop saving it'}</button>` : ''}
            </div>
            <p class="small muted">${supportsSaveLocation()
              ? html`You could choose a SharePoint library or Teams channel folder that viewers can open but not change. The place you choose is kept in this browser on this computer only, so each publisher and backup chooses it on their own computer. Until they do, their Fleet saves ${folder ? 'in the team folder' : 'nowhere'}.`
              : 'Choosing where to save it needs Microsoft Edge or Google Chrome.'}</p>
          </div>` : ''}
          <div class="form-grid">
            <label>Publisher<select name="publisher" ${folder ? '' : 'disabled'}>
              <option value="">Nobody (not published)</option>
              ${t.members.map((m) => html`<option value="${m.id}" ${m.id === s.publisher ? 'selected' : ''}>${m.name}${m.you ? ' (you)' : ''}</option>`)}
            </select></label>
            <label>File name in the team folder<input name="publishFile" required maxlength="80" value="${s.publishFile}" /></label>
            ${folder ? html`<fieldset class="span2 backups"><legend>Backup publishers</legend>
              ${t.members.map((m) => html`<label class="check"><input type="checkbox" name="backup" value="${m.id}" ${backups.has(m.id) ? 'checked' : ''} ${m.id === s.publisher ? 'disabled' : ''} /> ${m.name}${m.you ? ' (you)' : ''}</label>`)}
              <p class="small muted">If the publisher's Fleet is closed, a backup's Fleet publishes instead once a change has gone 10 minutes without reaching the spreadsheet (20 minutes for the second backup, and so on), so two computers never write it at once. Every publisher and backup can also press <strong>Sync and publish now</strong>.</p>
            </fieldset>` : ''}
            <fieldset class="span2 weeks"><legend>Which weeks the spreadsheet shows</legend>
              <label>Past weeks to include<input type="number" name="publishWeeksBack" min="0" max="8" value="${s.publishWeeksBack}" data-weeks /></label>
              <label>Future weeks to include<input type="number" name="publishWeeksAhead" min="0" max="52" value="${s.publishWeeksAhead}" data-weeks /></label>
              <p class="small muted span2">The spreadsheet always shows this week (Monday to Sunday), plus that many whole weeks before it and after it. Viewers see the plan from <strong data-span>${span(s.publishWeeksBack, s.publishWeeksAhead)}</strong>. The dates move on by themselves each Monday.</p>
            </fieldset>
            <p class="span2 small muted">Choose a publisher whose computer is on most days. Only one computer writes the file at a time, so OneDrive never has two versions to choose between. The publisher's Fleet also keeps a snapshot that stops change files growing.</p>
            <p class="span2 small muted">The publisher's Fleet updates the spreadsheet once changes have stopped for about a minute, and at most every 3 minutes; <strong>Sync and publish now</strong> does it straight away. If nothing in it has changed, the file is left alone. Fewer rewrites let OneDrive upload each one to SharePoint sooner. Viewers see a new version when they reopen the file: open it in Excel for the web in <strong>Viewing</strong> mode, because a copy open for editing can hold up OneDrive's upload.</p>
            <div class="span2 row-btns">
              <button class="btn btn-primary" type="submit">Save</button>
              ${session.canPublish ? html`<button class="btn" type="button" data-act="publish" title="Read everyone's latest changes, merge them, then update the spreadsheet">Sync and publish now</button>` : ''}
              <button class="btn" type="button" data-act="download">Download a copy</button>
            </div>
            ${mine ? html`<p class="span2 small">You are ${t.isPublisher ? 'the publisher' : `backup publisher ${session.backupRank + 1}`}. Last published from this computer: <strong>${when(published?.at)}</strong>${published?.name ? html` (${published.name})` : ''}.${session.publishError ? html` <span class="warn">Not published: ${session.publishError.message}</span>` : ''}</p>`
              : folder ? html`<p class="span2 small">Published by ${t.publisherName || 'nobody yet'}${t.backupPublishers.length ? `, with ${t.backupPublishers.map((b) => b.name).join(' and ')} as backup` : ''}.</p>` : ''}
          </div>
        </form>

        <div class="card archive-card">
          <h3>Archive</h3>
          <p class="small">Fleet keeps every plan day for as long as you use it, but each one makes opening the fleet a little slower for everyone. Once a year is over, archive it: its plan and postings move into two files, one Fleet reads and a spreadsheet for people, ${folder ? html`in the team folder's <strong>Archive</strong> folder` : 'kept in this browser, with both downloaded for you to keep'}. Archived days still show on the plan, greyed out and read-only. Vehicles, items, off-road bookings and set-up are not archived.</p>
          <p class="small">The live fleet holds <span class="arch-count">${ar.live.plan.toLocaleString()}</span> plan days and <span class="arch-count">${ar.live.postings.toLocaleString()}</span> postings${ar.earliest ? html`, from ${fmtDate(ar.earliest, 'dmy')}` : ''}.${ar.archivedBefore ? html` Everything before <strong>${fmtDate(ar.archivedBefore, 'dmy')}</strong> is archived.` : ''}</p>
          ${ar.archives.length ? html`<ul class="arch-list small">${ar.archives.map((a) => html`<li>${fmtDate(a.from, 'dmy')} to ${fmtDate(addDays(a.before, -1), 'dmy')}: ${a.counts.plan.toLocaleString()} plan days, ${a.counts.postings.toLocaleString()} postings. Archived ${when(a.madeAt)}${a.madeBy ? ` by ${a.madeBy}` : ''}.</li>`)}</ul>` : ''}
          <div class="row-btns">
            ${ar.earliest && ar.earliest < ar.latestAllowed
              ? html`<button class="btn" data-act="archive">Archive old plan days…</button>`
              : html`<button class="btn" disabled>Archive old plan days…</button> <span class="small muted">Nothing is old enough yet: the last ${ar.keepDays} days always stay live.</span>`}
          </div>
        </div>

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
    if (form.dataset.form === 'publish' && session.backend.kind === 'folder') {
      f.backupPublishers = new FormData(form).getAll('backup');
      delete f.backup;
    }
    try {
      await put('/settings', f);
      await loadMeta();
      toast('Saved', 'success');
      await draw();
    } catch (ex) {
      toast(ex.message, 'error', 6000);
    }
  };

  root.oninput = (e) => {
    if (!e.target.matches('[data-weeks]')) return;
    const form = e.target.form;
    const back = Number(form.publishWeeksBack.value) || 0;
    const ahead = Number(form.publishWeeksAhead.value) || 0;
    const monday = startOfWeek(todayIso());
    $('[data-span]', form).textContent = `${fmtDate(addDays(monday, -7 * back), 'dm')} to ${fmtDate(addDays(monday, 7 * (ahead + 1) - 1), 'dmy')}`;
  };

  // Choose the date, see what moves, tick that a backup exists or take one, confirm.
  async function archiveDialog() {
    const ar = await get('/archive');
    const count = async (before) => get(`/archive/count?before=${before}`);
    const first = await count(ar.suggested);
    let result = null;
    await new Promise((resolve) => {
      const d = formDialog('Archive old plan days', html`
        <p>Archive everything in the plan before a date. Those days leave the live fleet${session.backend.kind === 'folder' ? " on every computer and go into the team folder's Archive folder" : ' and go into an archive in this browser, which is also downloaded'}. They stay on the plan, read-only. <strong>Archived days can no longer be changed.</strong></p>
        <div class="form-grid">
          <label>Archive everything before<input type="date" name="before" required value="${ar.suggested}" max="${ar.latestAllowed}" /></label>
          <p class="span2 small" data-count>${first.problem || `${first.alloc.toLocaleString()} plan days and ${first.post.toLocaleString()} postings will be archived.`}</p>
          <label class="check span2"><input type="checkbox" name="backup" checked /> Download a backup of the whole fleet first</label>
          <label class="check span2"><input type="checkbox" name="sure" required /> I understand archived days cannot be changed afterwards</label>
        </div>`, async (f) => {
        const c = await count(f.before);
        if (c.problem) throw new Error(c.problem);
        if (f.backup) await download('/backup');
        result = await post('/archive', { before: f.before });
      }, { okLabel: 'Archive', danger: true });
      d.querySelector('[name=before]').addEventListener('change', async (e) => {
        const c = await count(e.target.value).catch((ex) => ({ problem: ex.message }));
        d.querySelector('[data-count]').textContent = c.problem || `${c.alloc.toLocaleString()} plan days and ${c.post.toLocaleString()} postings will be archived.`;
      });
      d.addEventListener('close', resolve, { once: true });
    });
    if (!result) return;
    toast(`Archived ${result.counts.plan.toLocaleString()} plan days and ${result.counts.postings.toLocaleString()} postings into ${result.base}${result.workbook ? ' (.json and .xlsx)' : '.json'}`, 'success', 8000);
    await draw();
  }

  root.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const b = e.target.closest('button');
    b.disabled = true;
    try {
      if (act === 'publish') {
        const info = await session.syncAndPublish();
        const where = info.where === 'chosen'
          ? 'in the place you chose on this computer'
          : 'in the team folder';
        const time = new Date(info.fileAt || Date.now()).toTimeString().slice(0, 8);
        if (info.skipped) toast(`${info.name} is already up to date: nothing has changed since it was published at ${time}, so it was not rewritten.`, 'info', 8000);
        else toast(`Published ${info.name} ${where} at ${time} (${Math.max(1, Math.round(info.bytes / 1024))} KB), with everyone's latest changes.`, 'success', 8000);
      } else if (act === 'choose-location') {
        const chosen = await session.chooseSaveLocation();
        if (chosen) toast(`Saved ${chosen.name}. Fleet will keep it up to date.`, 'success', 5000);
      } else if (act === 'forget-location') {
        await session.forgetSaveLocation();
        toast(session.backend.kind === 'folder' ? 'The spreadsheet will be saved in the team folder' : 'Fleet will stop saving the spreadsheet', 'success');
      } else if (act === 'download') {
        saveFile(session.settings.publishFile, await session.workbook(), XLSX);
      } else if (act === 'archive') {
        await archiveDialog();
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
