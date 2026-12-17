// Hash routes: #/view/param/param. The path itself stays "/" (or "/accept"),
// so the server only ever has to serve one page.

const listeners = new Set();
export const currentRoute = () => location.hash || '#/';
export const go = (hash) => {
  if (location.hash === hash) listeners.forEach((fn) => fn());
  else location.hash = hash;
};
export const replaceRoute = (hash) => history.replaceState(null, '', `${location.pathname}${hash}`);
export const onRoute = (fn) => listeners.add(fn);
addEventListener('hashchange', () => listeners.forEach((fn) => fn()));

export function parseRoute() {
  const [name, ...params] = currentRoute().replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  return { name: name || null, params };
}
