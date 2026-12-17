// Reference data a new fleet starts with. All of it is editable afterwards.

// Availability codes. Categories: duty (allocated and in service), spare
// (serviceable, not allocated), offroad (ring-fenced), other.
//
// The combined SP-* codes exist for the same reason RD-AL does in Duty
// Planning: when a ring-fenced period covers a day the vehicle was not going to
// be used anyway, the day is marked as both, so cancelling the booking restores
// the right thing.
export const DEFAULT_AVAILABILITY_CODES = [
  { code: 'T1', label: 'Team 1', category: 'duty', color: '#8ecae6' },
  { code: 'T2', label: 'Team 2', category: 'duty', color: '#a3d9a5' },
  { code: 'T3', label: 'Team 3', category: 'duty', color: '#ffd166' },
  { code: 'T4', label: 'Team 4', category: 'duty', color: '#f4a3c4' },
  { code: 'SP', label: 'Spare', category: 'spare', color: '#eef1f4' },
  { code: 'SVC', label: 'Scheduled service', category: 'offroad', color: '#c3b1e1' },
  { code: 'MOT', label: 'MOT / safety inspection', category: 'offroad', color: '#b8a5dd' },
  { code: 'REP', label: 'Repair', category: 'offroad', color: '#f4a261' },
  { code: 'BODY', label: 'Bodyshop', category: 'offroad', color: '#e9a178' },
  { code: 'VOR', label: 'Vehicle off road', category: 'offroad', color: '#f28482' },
  { code: 'RECALL', label: 'Manufacturer recall', category: 'offroad', color: '#d8a7b1' },
  // Collision and investigation are restricted: colleagues see "unavailable".
  { code: 'RTC', label: 'Collision - under assessment', category: 'offroad', color: '#e07a5f', private: true },
  { code: 'SP-SVC', label: 'Spare - service', category: 'spare', color: '#ddd3ee' },
  { code: 'SP-REP', label: 'Spare - repair', category: 'spare', color: '#f6d3bd' },
  { code: 'SP-VOR', label: 'Spare - off road', category: 'spare', color: '#f7c4c3' },
  { code: 'SP-MOT', label: 'Spare - MOT', category: 'spare', color: '#e2d6f2' },
  { code: 'SP-BODY', label: 'Spare - bodyshop', category: 'spare', color: '#f4ddd0' },
  { code: 'SP-RECALL', label: 'Spare - recall', category: 'spare', color: '#ecd4da' },
  { code: 'SP-RTC', label: 'Spare - collision', category: 'spare', color: '#f2cabe', private: true },
];

// Reasons a vehicle is ring-fenced, and the code each one writes onto the plan.
// Urgency decides whether an operational lockdown can hold the booking up:
// safety work goes ahead, routine work waits for sign-off.
export const OFFROAD_REASONS = [
  { code: 'SVC', label: 'Scheduled service', urgency: 'routine' },
  { code: 'MOT', label: 'MOT / safety inspection', urgency: 'statutory' },
  { code: 'REP', label: 'Repair', urgency: 'routine' },
  { code: 'BODY', label: 'Bodyshop', urgency: 'routine' },
  { code: 'VOR', label: 'Vehicle off road - defect', urgency: 'safety' },
  { code: 'RECALL', label: 'Manufacturer recall', urgency: 'safety' },
  { code: 'RTC', label: 'Collision - under assessment', urgency: 'safety' },
];

export const DEFAULT_POSTING_TYPES = [
  { name: 'Patrol', short: 'PAT', color: '#8ecae6' },
  { name: 'Response', short: 'RESP', color: '#f4a261' },
  { name: 'Transport', short: 'TRAN', color: '#a3d9a5' },
  { name: 'Scheduled run', short: 'RUN', color: '#ffd166' },
  { name: 'Standby', short: 'STBY', color: '#cdb4db' },
  { name: 'Training', short: 'TRG', color: '#d0d7de' },
  { name: 'Workshop shuttle', short: 'SHTL', color: '#b8c0c8' },
];

// Individually tracked items. warn_days is how far ahead the item is flagged;
// safety_critical items make the vehicle unfit for duty when expired.
export const DEFAULT_ASSET_TYPES = [
  { code: 'EXT', name: 'Fire extinguisher', warn_days: 60, safety_critical: true },
  { code: 'TYRE', name: 'Tyre', warn_days: 30, safety_critical: true },
  { code: 'SCREEN', name: 'Specialist windscreen', warn_days: 90, safety_critical: false },
  { code: 'FAK', name: 'First aid kit', warn_days: 60, safety_critical: true },
  { code: 'AED', name: 'Defibrillator', warn_days: 60, safety_critical: true },
  { code: 'LIFT', name: 'Lifting / recovery equipment', warn_days: 180, safety_critical: true },
  { code: 'CALIB', name: 'Calibrated device', warn_days: 90, safety_critical: false },
  { code: 'TACHO', name: 'Tachograph', warn_days: 180, safety_critical: false },
];

/** Short code shown in plan cells: the type's own, or made from its name. */
export function shortCode(t) {
  if (t.short) return t.short;
  const words = String(t.name || '').trim().split(/\s+/);
  const base = words.length > 1 ? words.map((w) => w[0]).join('') : words[0].slice(0, 4);
  return base.toUpperCase().slice(0, 4);
}
