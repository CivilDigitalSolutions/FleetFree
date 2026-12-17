// The vehicle tracker: service mileage, due dates and weekly mileage.
//
// Each vehicle carries the mileage its next service is due at and a set of due
// dates. Mileage readings are kept one per vehicle per week (the Monday that
// starts it), in the `mileage` collection keyed "vehicleId|monday", so there is
// a history of how much each vehicle is used. The latest reading against the
// service mileage gives the countdown: under SERVICE_WARN_MILES the vehicle is
// flagged amber, and at or past the service mileage it is flagged red.

import { addDays, daysBetween, startOfWeek } from './dates.js';

export const SERVICE_WARN_MILES = 1000;
/** A due date this many days away, or nearer, is flagged amber. */
export const DUE_WARN_DAYS = 30;
export const MAX_MILES = 9_999_999;
/** Weeks of mileage the tracker shows before the current one: about four months. */
export const HISTORY_WEEKS = 17;

/** The tracked dates, in column order: [field, column heading]. */
export const DUE_DATES = [
  ['serviceDueOn', 'Service due'],
  ['brakeFluidDueOn', 'Brake fluid'],
  ['motDueOn', 'MOT'],
  ['charcoalDueOn', 'Charcoal canister'],
  ['redFireDueOn', 'Red fire bottle'],
  ['greenFireDueOn', 'Green fire bottle'],
  ['otherDueOn', 'Other'],
  ['pncDueOn', 'PNC report renewal'],
];
export const DUE_FIELDS = DUE_DATES.map(([f]) => f);

/** 'overdue', 'due' (within DUE_WARN_DAYS) or 'ok'; null with no date. */
export function dueStatus(date, today) {
  if (!date) return null;
  const days = daysBetween(today, date);
  if (days < 0) return 'overdue';
  if (days <= DUE_WARN_DAYS) return 'due';
  return 'ok';
}

/** 'overdue' at or past the service mileage, 'due' under SERVICE_WARN_MILES to go, else 'ok'; null if unknown. */
export function serviceStatus(toGo) {
  if (toGo == null) return null;
  if (toGo <= 0) return 'overdue';
  if (toGo < SERVICE_WARN_MILES) return 'due';
  return 'ok';
}

export const weekOf = (date) => startOfWeek(date);
export const mileageKey = (vehicleId, monday) => `${vehicleId}|${monday}`;

/**
 * Each vehicle's readings, oldest first: Map vehicleId -> [{ week, miles, at, by }].
 */
export function readingsByVehicle(state) {
  const out = new Map();
  for (const [key, r] of state.mileage) {
    if (r.deleted || !Number.isFinite(r.miles)) continue;
    const bar = key.indexOf('|');
    const vid = Number(key.slice(0, bar));
    if (!out.has(vid)) out.set(vid, []);
    out.get(vid).push({ week: key.slice(bar + 1), miles: r.miles, at: r.at ?? null, by: r.by ?? null });
  }
  for (const list of out.values()) list.sort((a, b) => (a.week < b.week ? -1 : 1));
  return out;
}

/**
 * The tracker figures for one vehicle: the latest reading, the countdown to
 * its service and how it stands.
 */
export function serviceFor(vehicle, readings = []) {
  const last = readings.length ? readings[readings.length - 1] : null;
  const serviceMileage = Number.isFinite(vehicle.serviceMileage) ? vehicle.serviceMileage : null;
  const toGo = last && serviceMileage != null ? serviceMileage - last.miles : null;
  return {
    mileage: last?.miles ?? null,
    mileageWeek: last?.week ?? null,
    serviceMileage,
    toGo,
    status: serviceStatus(toGo),
  };
}

/** Readings with the miles done each week: [{ week, miles, used }], newest first. */
export function usageHistory(readings) {
  const out = readings.map((r, i) => {
    const prev = readings[i - 1];
    // Miles per week, spread over any weeks with no reading between.
    const weeks = prev ? Math.max(1, Math.round(daysBetween(prev.week, r.week) / 7)) : null;
    const used = prev ? r.miles - prev.miles : null;
    return { ...r, used, weeks, perWeek: used != null ? Math.round(used / weeks) : null };
  });
  return out.reverse();
}

/** The Mondays of the last `n` weeks up to the one containing `today`, oldest first. */
export function lastWeeks(today, n) {
  const monday = weekOf(today);
  return Array.from({ length: n }, (_, i) => addDays(monday, -7 * (n - 1 - i)));
}
