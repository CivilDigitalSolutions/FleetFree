// Errors and input checks for the in-browser API (service.js). They keep the
// shape of Fleet's server API, so the views read a refusal the same way:
// error.status and error.message.

export class HttpError extends Error {
  constructor(status, message, body = {}) {
    super(message);
    this.status = status;
    this.body = { error: message, ...body };
  }
}

export const bad = (m) => new HttpError(400, m);
export const forbidden = (m = 'Not permitted') => new HttpError(403, m);
export const notFound = (m = 'Not found') => new HttpError(404, m);
export const conflict = (m) => new HttpError(409, m);

/** A file for the browser to save, returned by a handler in place of JSON. */
export class Download {
  constructor(data, { filename, type }) {
    this.data = data;
    this.filename = String(filename).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 120) || 'fleet-export';
    this.type = type;
  }
}

export const str = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));

/** A whole number, null for blank, NaN for anything else. */
export const optInt = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};

/** A positive record id from a path or body, or a 400. */
export function id(v, what = 'id') {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw bad(`Invalid ${what}`);
  return n;
}

export const HEX = /^#[0-9a-f]{6}$/i;

export function colour(v, fallback = null) {
  if (v == null || v === '') return fallback;
  const c = String(v).trim();
  if (!HEX.test(c)) throw bad('Colour must be #rrggbb');
  return c.toLowerCase();
}
