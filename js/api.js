// The API the views call, answered inside this browser.
//
// Fleet's views were written against a server: get('/plan?from=…'),
// put('/allocations', …). They still are. Here those calls go to
// data/service.js, which answers from the fleet held in this browser and
// records changes to the team folder. Nothing is sent over the network.

import { HttpError, Download } from './data/http.js';

export class ApiError extends Error {
  constructor(status, message, body = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

let service = null;
export const setService = (s) => { service = s; };

const listeners = new Set();
export const onApiEvent = (fn) => listeners.add(fn);
export const emitApiEvent = (e) => listeners.forEach((fn) => fn(e));

export async function request(path, { method = 'GET', body, file } = {}) {
  if (!service) throw new ApiError(503, 'No fleet is open');
  try {
    return await service.handle(method, path, { body, file });
  } catch (e) {
    if (e instanceof HttpError) throw new ApiError(e.status, e.message, e.body);
    // A mistake in Fleet itself: say so plainly, and keep the detail for the console.
    console.error(e);
    throw new ApiError(500, `Something went wrong: ${e.message}`);
  }
}

export const get = (p) => request(p);
export const post = (p, body) => request(p, { method: 'POST', body: body ?? {} });
export const put = (p, body) => request(p, { method: 'PUT', body });
export const patch = (p, body) => request(p, { method: 'PATCH', body });
export const del = (p) => request(p, { method: 'DELETE' });
export const upload = (p, file) => request(p, { method: 'POST', file });

/** Hand a file to the browser to save. */
export function saveFile(name, data, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Make a file (an export or a template) and hand it to the browser to save. */
export async function download(p) {
  const result = await request(p);
  if (!(result instanceof Download)) throw new ApiError(500, 'That is not a file');
  saveFile(result.filename, result.data, result.type);
  return result.filename;
}

/** Query string from an object, leaving out empty values. */
export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v != null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};
