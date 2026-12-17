// Ring-fencing a vehicle out of service: the workflow that corresponds to
// booking leave for a member of staff.
//
//   pending ──(approved by the owning team)──▶ approved ──(workshop applies)──▶ applied
//      │                                         │                                │
//      ├─(rejected)─▶ rejected                   ├─(declined)─▶ rejected          ├─(cancellation asked for)─▶ cancel_requested
//      └─(withdrawn)─▶ cancelled                 └─(withdrawn)─▶ cancelled        │   ├─(removed)─▶ cancelled
//                                                                                 └───┴─(kept)────▶ applied
//
// Applying writes the off-road code onto the plan and keeps a snapshot of the
// allocations it replaced, so removing the booking later puts them back.

import { OFFROAD_REASONS } from './defaults.js';

export const STATUSES = ['pending', 'approved', 'applied', 'cancel_requested', 'rejected', 'cancelled'];
export const ACTIVE_STATUSES = ['pending', 'approved', 'applied', 'cancel_requested'];
export const STATUS_LABELS = {
  pending: 'Awaiting approval',
  approved: 'Approved - to be booked in',
  applied: 'Booked off the road',
  cancel_requested: 'Cancellation requested',
  rejected: 'Not approved',
  cancelled: 'Cancelled',
};

// A vehicle can be ring-fenced for longer than a person takes leave: a bodyshop
// repair or a recall can run for months.
export const MAX_REQUEST_DAYS = 180;

const REASON = new Map(OFFROAD_REASONS.map((r) => [r.code, r]));
export const reasonFor = (code) => REASON.get(String(code || '').toUpperCase()) || null;

/**
 * Safety and statutory work is never held up by an operational lockdown: a
 * vehicle with a defect comes off the road whatever is happening that week, and
 * an MOT cannot be deferred by choice. Only routine work waits for sign-off.
 */
export const heldByLockdown = (reasonCode) => reasonFor(reasonCode)?.urgency === 'routine';

/** Lockdowns covering any part of start..end for a vehicle in teamId (null team = all teams). */
export function lockdownsFor(lockdowns, teamId, start, end) {
  return lockdowns.filter(
    (l) => l.start <= end && l.end >= start && (l.teamId == null || l.teamId === teamId),
  );
}

/** Routine work inside a lockdown needs someone who supervises the planners. */
export const canBookInLockdown = (viewer) => viewer.role === 'admin' || !!viewer.plannerSupervisor;

/**
 * What the viewer may do with a request.
 *
 * req:    { vehicleId, teamId, reasonCode, status, createdBy, lockdowns: [] }
 * viewer: { id, role, workshop, plannerSupervisor, teamIds: [] }
 *
 * Roles: a team supervisor approves work on their own team's vehicles; workshop
 * staff and planners book approved work in; admins can stand in anywhere.
 */
export function offroadActions(req, viewer) {
  const isAdmin = viewer.role === 'admin';
  const isRequester = viewer.id != null && req.createdBy === viewer.id;
  const ownsVehicle = (viewer.teamIds || []).includes(req.teamId);
  // Whoever decides on behalf of the team the vehicle belongs to.
  const decides = isAdmin || (ownsVehicle && (viewer.role === 'supervisor' || viewer.role === 'planner'));
  // Whoever books approved work onto the plan.
  const books = isAdmin || !!viewer.workshop || viewer.role === 'planner';

  const s = req.status;
  const locked = (req.lockdowns || []).length > 0 && heldByLockdown(req.reasonCode);
  // Nobody signs off their own request, matching the rule that nobody approves
  // their own leave.
  const mayDecide = decides && !isRequester;

  return {
    approve: s === 'pending' && mayDecide,
    reject: s === 'pending' && mayDecide,
    // In a lockdown, routine work waits for a planner supervisor.
    apply: s === 'approved' && (locked ? canBookInLockdown(viewer) && !isRequester : books),
    // Shown to workshop staff so they can see why the button is not there.
    needsSupervisor: s === 'approved' && locked && !(canBookInLockdown(viewer) && !isRequester),
    decline: s === 'approved' && books && !isRequester,
    withdraw: isRequester && (s === 'pending' || s === 'approved'),
    requestCancel: isRequester && s === 'applied',
    remove: books && (s === 'applied' || s === 'cancel_requested'),
    keep: books && s === 'cancel_requested',
  };
}

/** The status a successful action moves the request to. */
export const ACTION_RESULT = {
  approve: 'approved',
  reject: 'rejected',
  apply: 'applied',
  decline: 'rejected',
  withdraw: 'cancelled',
  requestCancel: 'cancel_requested',
  remove: 'cancelled',
  keep: 'applied',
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
