// Checks on the site as GitHub Pages will serve it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const rel = (p) => relative(root, p).replaceAll('\\', '/');
const jsFiles = walk(join(root, 'js')).filter((p) => p.endsWith('.js'));

test('the service worker caches every file the app loads', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const list = JSON.parse(`[${/const SHELL = \[([\s\S]*?)\];/.exec(sw)[1].replaceAll("'", '"').replace(/,\s*$/, '')}]`);
  for (const f of jsFiles.map(rel)) assert.ok(list.includes(f), `${f} is missing from SHELL in sw.js`);
  for (const f of list.filter((x) => x !== './')) assert.ok(existsSync(join(root, f)), `${f} is in sw.js but not on disk`);
});

test('no path is absolute, so the site works under /FleetFree/ on GitHub Pages', () => {
  for (const f of [...jsFiles, join(root, 'index.html'), join(root, 'manifest.webmanifest'), join(root, 'sw.js')]) {
    const text = readFileSync(f, 'utf8');
    const bad = text.match(/(?:src|href)=["']\/(?!\/)|['"`]\/(?:js|css|icons)\//g);
    assert.equal(bad, null, `${rel(f)} has an absolute path: ${bad}`);
  }
});

test('the version shown in the app matches package.json', async () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const { VERSION, BUILD } = await import(pathToFileURL(join(root, 'js/version.js')).href);
  assert.equal(VERSION, pkg.version);
  assert.equal(BUILD, 'dev', 'BUILD is filled in by the publish workflow, not by hand');
});

test('the page may not send or fetch data anywhere', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] || '';
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  for (const f of jsFiles) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource\(/, `${rel(f)} talks to the network`);
  }
});

test('every module loads and every import it names exists', async () => {
  // Just enough of a browser for modules that touch it when they load.
  globalThis.window ??= globalThis;
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  globalThis.location ??= { hash: '', pathname: '/', href: 'http://localhost/' };
  globalThis.history ??= { replaceState() {} };
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  for (const f of jsFiles) {
    if (rel(f) === 'js/app.js') continue; // starts the app as it loads
    await import(pathToFileURL(f).href);
  }
  // app.js imports: checked by reading them, since loading it starts the app.
  const app = readFileSync(join(root, 'js/app.js'), 'utf8');
  for (const [, names, from] of app.matchAll(/import \{([^}]+)\} from '([^']+)'/g)) {
    const mod = await import(pathToFileURL(join(root, 'js', from)).href);
    for (const n of names.split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
      assert.ok(n in mod, `js/app.js imports ${n} from ${from}, which does not export it`);
    }
  }
});
