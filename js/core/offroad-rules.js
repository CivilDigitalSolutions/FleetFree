// Taking a vehicle off the road for servicing, MOT, repair and defects.
//
// Fleet is open to everyone in the team, so there is no approval: marking a
// vehicle off the road puts it on the plan straight away.
//
//   applied (off the road) ──(back on the road)──▶ cancelled
//
// Putting it on the plan keeps a snapshot of the days it replaced, so taking
// it off again puts them back (only the days nobody has changed since).
//
// Bookings made by earlier versions may still be 'pending' or 'approved' (not
// yet on the plan) or 'cancel_requested' (on the plan). They can be put on the
// plan or cancelled; nothing new is made in those states.

import { OFFROAD_REASONS } from './defaults.js';

export const STATUSES = ['pending', 'approved', 'applied', 'cancel_requested', 'rejected', 'cancelled'];
export const ACTIVE_STATUSES = ['pending', 'approved', 'applied', 'cancel_requested'];
export const STATUS_LABELS = {
  pending: 'Not on the plan yet',
  approved: 'Not on the plan yet',
  applied: 'Off the road',
  cancel_requested: 'Off the road',
  rejected: 'Not approved',
  cancelled: 'Back on the road',
};
/** On the plan now. */
export const ON_PLAN = ['applied', 'cancel_requested'];

// A vehicle can be ring-fenced for longer than a person takes leave: a bodyshop
// repair or a recall can run for months.
export const MAX_REQUEST_DAYS = 180;

const REASON = new Map(OFFROAD_REASONS.map((r) => [r.code, r]));
export const reasonFor = (code) => REASON.get(String(code || '').toUpperCase()) || null;

/**
 * Safety and statutory work goes ahead in an operational lockdown; routine
 * work in one is flagged so whoever marks it can check the vehicle is spared.
 */
export const heldByLockdown = (reasonCode) => reasonFor(reasonCode)?.urgency === 'routine';

/** Lockdowns covering any part of start..end for a vehicle in teamId (null team = all teams). */
export function lockdownsFor(lockdowns, teamId, start, end) {
  return lockdowns.filter(
    (l) => l.start <= end && l.end >= start && (l.teamId == null || l.teamId === teamId),
  );
}

/** What can be done with a booking. Everyone can do everything. */
export function offroadActions(req) {
  const s = req.status;
  return {
    // Bookings from earlier versions that never reached the plan.
    apply: s === 'pending' || s === 'approved',
    withdraw: s === 'pending' || s === 'approved',
    remove: ON_PLAN.includes(s),
  };
}

/** The status a successful action moves the booking to. */
export const ACTION_RESULT = {
  apply: 'applied',
  withdraw: 'cancelled',
  remove: 'cancelled',
};

/**
 * Day-by-day view of a ring-fenced period against the plan.
 *
 * A day "costs" availability when the vehicle was allocated to a team that day.
 * A day the vehicle was already spare costs nothing, which is why a workshop
 * books servicing into spare days where it can.
 *
 * @param dates      ISO dates in the request
 * @param codeAt     (date) => the vehicle's current plan code, or null
 * @param info       (code) => { category, label }
 * @param teamAvailable (date) => how many of the team's vehicles are allocated that day, including this one
 * @param minAvailable  the team's minimum, or null
 * @param holidayAt  (date) => public holiday name or null
 * @param lockdownAt (date) => lockdown name or null
 */
export function offroadBreakdown({ dates, codeAt, info, teamAvailable, minAvailable, holidayAt, lockdownAt }) {
  const days = dates.map((date) => {
    const code = codeAt(date) || null;
    const category = code ? info(code)?.category || 'other' : null;
    // With nothing planned, a vehicle is assumed available: unlike a person, it
    // has no rest days and no weekend. That is the substantive difference
    // between this and the staff leave calculation.
    const allocated = category == null ? true : category === 'duty';
    const alreadyOff = category === 'offroad';
    const available = teamAvailable ? teamAvailable(date) : null;
    const coverLow = allocated && minAvailable != null && available != null
      && available - 1 < minAvailable;
    return {
      date,
      code,
      category,
      publicHoliday: (holidayAt && holidayAt(date)) || null,
      lockdown: (lockdownAt && lockdownAt(date)) || null,
      allocated,
      alreadyOff,
      teamAvailable: available,
      teamAfter: allocated && available != null ? available - 1 : available,
      coverLow,
    };
  });
  return {
    days,
    // How many days of team availability the booking actually costs.
    allocatedDays: days.filter((d) => d.allocated).length,
    coverWarnings: days.filter((d) => d.coverLow).length,
    alreadyOffDays: days.filter((d) => d.alreadyOff).length,
  };
}

/**
 * What each day becomes when the booking is applied to the plan.
 *
 *   allocated day  -> the off-road code (SVC, MOT, REP …)
 *   spare day      -> "SP-<code>" where that code exists, otherwise left alone
 *
 * A day already showing other off-road work is never overwritten: a vehicle
 * already in the bodyshop does not also go in for a service, and the earlier
 * booking keeps its snapshot.
 *
 * @returns [{ date, code }]
 */
export function offroadPlan(days, code, hasCode) {
  const out = [];
  for (const d of days) {
    if (d.alreadyOff) continue;
    if (d.allocated) out.push({ date: d.date, code });
    else if (hasCode(`SP-${code}`)) out.push({ date: d.date, code: `SP-${code}` });
  }
  return out;
}

export function validateRequestDates(start, end, isValidIso, daysBetween) {
  if (!isValidIso(start) || !isValidIso(end)) return 'Choose a first and last day';
  if (end < start) return 'The last day must be on or after the first day';
  if (daysBetween(start, end) + 1 > MAX_REQUEST_DAYS) {
    return `A single booking can cover up to ${MAX_REQUEST_DAYS} days - split longer work into separate bookings`;
  }
  return null;
}
