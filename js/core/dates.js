// Dates are ISO "YYYY-MM-DD" strings, in UTC, throughout. The plan is a grid of
// calendar days; turning them into timestamps in a local time zone is
// how a plan silently shifts by a day.

export const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isoDate = (d) => d.toISOString().slice(0, 10);
/** Today's date where the person is: just after midnight in a UK summer, UTC is still yesterday. */
export const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** A real calendar date in YYYY-MM-DD form. 2026-02-30 is not. */
export function isValidIso(s) {
  if (typeof s !== 'string' || !ISO_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && isoDate(d) === s;
}

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
}

export const daysBetween = (a, b) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

export function eachDate(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Monday of the week containing iso. */
export const startOfWeek = (iso) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
