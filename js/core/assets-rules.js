// The state of an individually tracked item, and what it means for the vehicle.
// Pure functions: the caller supplies today's date, so the rules can be tested at
// any date without touching a clock.

import { daysBetween } from './dates.js';

/**
 * 'expired' — past its expiry date
 * 'due'     — expires within the type's warning window
 * 'ok'      — further out than that
 * null      — no expiry recorded, so nothing to say
 *
 * An item expiring today is still in date today, and expired tomorrow — the
 * same reading a person gives a date on a label.
 */
export function assetStatus(expiresOn, warnDays, today) {
  if (!expiresOn) return null;
  const left = daysBetween(today, expiresOn);
  if (left < 0) return 'expired';
  if (left <= warnDays) return 'due';
  return 'ok';
}

/**
 * Whether a vehicle should be flagged unfit for duty: it carries a
 * safety-critical item that has expired. Removed items do not count — once a
 * tyre is taken off, its expiry stops mattering.
 *
 * This warns; it does not take the vehicle off the road. That remains a person's
 * decision, recorded as an off-road booking, because a flag that silently
 * changed the plan would be wrong exactly when the data was.
 */
export function unfitReasons(assets, today) {
  return assets
    .filter((a) => !a.removedOn && a.safetyCritical)
    .filter((a) => assetStatus(a.expiresOn, a.warnDays, today) === 'expired')
    .map((a) => `${a.typeName}${a.position ? ` (${a.position})` : ''} expired ${a.expiresOn}`);
}
