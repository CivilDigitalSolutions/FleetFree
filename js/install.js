// Reminding people to install Fleet as an app.
//
// Installed, Fleet opens from the Start menu, dock or home screen in its own
// window, works offline, and is less likely to have its browser storage
// cleared. The reminder appears a few seconds after Fleet opens, unless
// Fleet is already installed or the person said "Not now" in the last
// fortnight.
//
//  - Edge and Chrome (computers, Android): they offer to install the site
//    themselves (the beforeinstallprompt event), so "Install" does it there
//    and then.
//  - Safari on iPhone and iPad: there is no such offer, so the reminder says
//    how: Share, then Add to Home Screen.
//  - Other browsers (Firefox on a computer): nothing to offer, so no reminder.
//
// The menu also has "Install Fleet as an app" whenever installing is possible.

import { html, store as prefs } from './util.js';

const SNOOZE_MS = 14 * 24 * 3600_000;
const DELAY_MS = 4000;
const KEY = 'install.snoozedUntil';

let deferred = null; // the browser's own install offer, kept for when the person clicks
let shown = null;
let waited = false; // the first few seconds after loading have passed
const listeners = new Set();

export const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches
  || matchMedia('(display-mode: window-controls-overlay)').matches
  || navigator.standalone === true;

// iPadOS reports itself as a Mac; a touch screen gives it away.
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** How this browser installs Fleet: 'prompt', 'ios', or null for not at all. */
export function installMethod() {
  if (isInstalled()) return null;
  if (deferred) return 'prompt';
  if (isIos()) return 'ios';
  return null;
}

/** Call back whenever installMethod() may have changed (to show or hide the menu item). */
export function onInstallChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });

function snoozed() {
  return Date.now() < Number(prefs.get(KEY, 0));
}

function hide() {
  shown?.remove();
  shown = null;
}

/** Show the reminder now. `force` shows it even if snoozed (from the menu). */
export function showInstallReminder({ force = false } = {}) {
  const how = installMethod();
  if (!how || shown || (!force && snoozed())) return false;
  const card = document.createElement('aside');
  card.className = 'install-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Install Fleet');
  card.innerHTML = html`
    <img src="icons/icon-192.png" alt="" width="44" height="44" />
    <div class="install-text">
      <strong>Install Fleet as an app</strong>
      ${how === 'prompt'
        ? html`<p>Open it from your ${/android/i.test(navigator.userAgent) ? 'home screen' : 'Start menu or dock'} in its own window. It works offline, and your browser is less likely to clear what it keeps.</p>`
        : html`<p>Tap <strong>Share</strong> <span class="ios-share" aria-hidden="true">⎙</span> in Safari, then <strong>Add to Home Screen</strong>. Fleet then opens full screen and works offline.</p>`}
      <div class="install-btns">
        ${how === 'prompt' ? html`<button class="btn btn-primary btn-sm" data-install="yes">Install</button>` : ''}
        <button class="btn btn-sm" data-install="later">${how === 'prompt' ? 'Not now' : 'Got it'}</button>
      </div>
    </div>
    <button class="install-close" data-install="later" aria-label="Close">×</button>`;
  card.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-install]')?.dataset.install;
    if (!act) return;
    if (act === 'later') {
      prefs.set(KEY, Date.now() + SNOOZE_MS);
      hide();
      return;
    }
    const offer = deferred;
    hide();
    if (!offer) return;
    deferred = null; // each offer can be used once
    offer.prompt();
    const { outcome } = await offer.userChoice.catch(() => ({ outcome: 'dismissed' }));
    if (outcome !== 'accepted') prefs.set(KEY, Date.now() + SNOOZE_MS);
    changed();
  });
  document.body.append(card);
  shown = card;
  return true;
}

/** Start listening for the browser's install offer. Call once, as early as possible. */
export function initInstall() {
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // Fleet shows its own reminder instead of the browser's
    deferred = e;
    changed();
    // Edge and Chrome can make their offer well after the page loads; remind
    // then, if the first few seconds have already passed.
    if (waited) setTimeout(() => showInstallReminder(), 800);
  });
  addEventListener('appinstalled', () => {
    deferred = null;
    hide();
    changed();
  });
  setTimeout(() => { waited = true; showInstallReminder(); }, DELAY_MS);
}
