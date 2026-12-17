// The first screen: open a fleet.
//
//  - Reopen the team folder used last time (the browser asks again for
//    permission to edit it, which needs a click).
//  - Open a team folder: one a colleague set up, or an empty one to start a
//    new fleet in.
//  - Use this browser only: to try Fleet, or for one person on their own.

import { $, html, toast, formDialog, confirmDialog } from '../util.js';
import {
  supportsFolders, lastOpened, pickFolder, inspectFolder, identityFor, saveIdentity,
  openFolderSession, createFolderSession, openBrowserSession, browserFleetExists, forgetLast,
} from '../session.js';
import { BROWSER_TEAM, browserBackend } from '../data/backends.js';
import { Store } from '../data/store.js';
import { isSnapshot, stateFromJSON } from '../data/ops.js';
import { versionLabel, buildLabel } from '../version.js';

function card(root, inner) {
  root.innerHTML = html`<main class="auth start"><div class="card auth-card">
    <div class="auth-brand"><img src="icons/icon.svg" alt="" width="40" height="40" /><span>Fleet</span></div>
    ${inner}
  </div></main>`;
}

const nameField = (label = 'Your name, as the team will see it', value = '') => html`
  <label class="span2">${label}<input name="myName" required maxlength="80" autocomplete="name" value="${value}" /></label>`;

/** Ask for the person's name the first time they open a fleet on this computer. */
function askName(intro) {
  return new Promise((resolve) => {
    const d = formDialog('Who are you?', html`<div class="form-grid">
      <p class="span2 muted">${intro}</p>${nameField()}</div>`, (f) => { resolve(f.myName); }, { okLabel: 'Continue' });
    d.closed.then((v) => { if (v !== 'ok') resolve(null); });
  });
}

export async function renderStart(root, { onOpened, choose = false }) {
  const last = await lastOpened();
  const folders = supportsFolders();

  // Straight back in when the browser still has permission for last time's folder.
  if (!choose && last?.kind === 'folder' && last.handle) {
    try {
      if ((await last.handle.queryPermission({ mode: 'readwrite' })) === 'granted') {
        return await openFolder(root, last.handle, { onOpened, quiet: true });
      }
    } catch { /* the folder has gone, or the handle is stale: ask below */ }
  }
  if (!choose && last?.kind === 'browser') {
    try { return onOpened(await openBrowserSession()); } catch (e) { toast(e.message, 'error'); }
  }

  const hasBrowserFleet = await browserFleetExists();
  card(root, html`
    <h1>Plan your fleet</h1>
    <p>Which vehicle goes where each day, off-road bookings for servicing and repairs, and the items each vehicle carries. Free, and your data never leaves your computer or your own SharePoint.</p>
    <div class="auth-methods">
      ${last?.kind === 'folder' && last.handle && folders ? html`<button class="btn btn-primary btn-block" data-act="reopen">Reopen ${last.name || 'the team folder'}</button>` : ''}
      ${folders ? html`<button class="btn ${last?.kind === 'folder' ? '' : 'btn-primary'} btn-block" data-act="folder">Open a team folder…</button>` : ''}
      <button class="btn btn-block" data-act="browser">${hasBrowserFleet ? 'Open the fleet kept in this browser' : 'Try it in this browser only'}</button>
      <button class="btn btn-ghost btn-block" data-act="restore">Start from a backup…</button>
    </div>
    ${folders ? '' : html`<p class="warn small">Team folders need Microsoft Edge or Google Chrome on a computer. In this browser, Fleet can keep a fleet for you alone.</p>`}
    <details class="start-help">
      <summary>Setting up a team folder in SharePoint or OneDrive</summary>
      <ol class="small">
        <li>Make a folder for Fleet in a SharePoint document library (or a shared OneDrive folder), and give the fleet team <strong>edit</strong> access. Keep it for Fleet's files only.</li>
        <li>On each planner's computer, choose <strong>Sync</strong> (or <strong>Add shortcut to My files</strong>) so it appears in File Explorer, then right-click it and choose <strong>Always keep on this device</strong>.</li>
        <li>Here, choose <strong>Open a team folder</strong> and pick that folder. The first person starts the fleet; everyone else opens the same folder.</li>
        <li>Share only <strong>Fleet-plan.xlsx</strong> with the people who just need to see the plan, as <strong>view only</strong>. Fleet keeps it up to date.</li>
      </ol>
      <p class="small muted">Each person's changes go in their own file, so OneDrive never has two versions of one file to choose between. Colleagues' changes usually appear within a minute.</p>
    </details>
    <p class="start-version small muted" title="${buildLabel}">Fleet ${versionLabel}</p>
    <input type="file" accept=".json,application/json" data-restore-file hidden />`);

  root.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    try {
      if (act === 'reopen') {
        if ((await last.handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
          toast('Fleet needs permission to edit the folder to open it', 'warn');
          return;
        }
        await openFolder(root, last.handle, { onOpened });
      } else if (act === 'folder') {
        let dir;
        try { dir = await pickFolder(); } catch (ex) { if (ex.name === 'AbortError') return; throw ex; }
        await openFolder(root, dir, { onOpened });
      } else if (act === 'browser') {
        let name = null;
        if (!(await identityFor(BROWSER_TEAM.id))) {
          name = await askName('Changes you make are labelled with your name, which matters if you later move this fleet into a team folder.');
          if (!name) return;
        }
        onOpened(await openBrowserSession(name));
      } else if (act === 'restore') {
        $('[data-restore-file]', root).click();
      }
    } catch (ex) {
      console.error(ex);
      toast(ex.message, 'error', 6000);
    }
  };
  $('[data-restore-file]', root).onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const snap = JSON.parse(await file.text());
      if (!isSnapshot(snap)) throw new Error('This is not a Fleet backup');
      await startFromBackup(root, stateFromJSON(snap.state), { onOpened });
    } catch (ex) {
      toast(ex.message, 'error', 6000);
    }
  };
}

async function openFolder(root, dir, { onOpened, quiet = false }) {
  const found = await inspectFolder(dir);
  if (found.kind === 'team') {
    let me = await identityFor(found.team.id);
    if (!me) {
      const name = await askName(`You are joining ${found.team.name || 'this fleet'}. Your changes are labelled with your name.`);
      if (!name) return;
      me = await saveIdentity(found.team.id, name);
    }
    return onOpened(await openFolderSession(dir, found.team, me));
  }
  if (quiet) {
    await forgetLast();
    throw new Error('The team folder used last time no longer holds a fleet');
  }
  if (found.kind === 'damaged' || found.kind === 'unreadable') {
    throw new Error('This folder has Fleet files in it, but its fleet-team.json is missing or damaged. If OneDrive is still syncing it, wait a minute and try again.');
  }
  if (found.kind === 'other' && !(await confirmDialog(`${dir.name} already has other files in it. Fleet works best in a folder of its own. Start a fleet here anyway?`, 'Start here'))) return;
  return startHere(dir, { onOpened });
}

async function startHere(dir, { onOpened, from = null }) {
  const browserFleet = !from && (await browserFleetExists());
  const d = formDialog(`Start a fleet in ${dir.name}`, html`<div class="form-grid">
      <label class="span2">Name of the fleet<input name="fleetName" required maxlength="80" placeholder="e.g. Northshire Fleet" /></label>
      ${nameField()}
      ${browserFleet ? html`<label class="check span2"><input type="checkbox" name="copy" checked /> Copy in the fleet I have kept in this browser</label>` : ''}
      <p class="span2 small muted">You will publish the read-only spreadsheet for viewers to start with. You can hand that to someone else under Team and publishing.</p>
    </div>`, async (f) => {
    let copy = from;
    if (f.copy) copy = await browserState();
    onOpened(await createFolderSession(dir, { fleetName: f.fleetName, myName: f.myName, from: copy }));
  }, { okLabel: 'Start the fleet' });
  return d.closed;
}

async function browserState() {
  const me = await identityFor(BROWSER_TEAM.id);
  const store = new Store(browserBackend(me), me);
  await store.open();
  clearTimeout(store.saveTimer);
  return store.state;
}

async function startFromBackup(root, fleetState, { onOpened }) {
  if (!supportsFolders()) throw new Error('Starting from a backup makes a team folder, which needs Edge or Chrome');
  const ok = await confirmDialog('Choose an empty folder for the fleet in this backup. It starts a new team folder; it does not change any folder already in use.', 'Choose a folder');
  if (!ok) return;
  let dir;
  try { dir = await pickFolder(); } catch (ex) { if (ex.name === 'AbortError') return; throw ex; }
  const found = await inspectFolder(dir);
  if (found.kind === 'team' || found.kind === 'damaged') throw new Error('That folder already holds a fleet. Choose an empty folder.');
  await startHere(dir, { onOpened, from: fleetState });
}
