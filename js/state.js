// What the app knows about the fleet and the person using it, from
// get('/meta'). In the free Fleet everyone who can open the team folder edits
// everything, so the permission checks below all say yes; they are kept so the
// views read the same as Fleet's.

import { get } from './api.js';

export const state = {
  meta: null,
  user: null,
  codeMap: new Map(),
};

export async function loadMeta() {
  const meta = await get('/meta');
  state.meta = meta;
  state.user = meta.user;
  state.codeMap = new Map(meta.codes.map((c) => [c.code.toLowerCase(), c]));
  return meta;
}

const role = () => state.user?.role;
export const isAdmin = () => role() === 'admin';
export const isPlanner = () => role() === 'planner' || role() === 'admin';
/** Sees private codes, notes and restricted vehicles in full. */
export const seesDetail = () => ['planner', 'workshop', 'admin'].includes(role());
export const editsAssets = seesDetail;
export const canPost = (teamId) => isPlanner()
  || (state.user?.ledTeamIds || []).includes(teamId)
  || (role() === 'supervisor' && (state.user?.teamIds || []).includes(teamId));

export const ROLE_LABELS = {
  viewer: 'Viewer',
  supervisor: 'Supervisor',
  workshop: 'Workshop',
  planner: 'Planner',
  admin: 'Administrator',
};

export const CATEGORY_LABELS = {
  duty: 'Allocated to a duty',
  spare: 'Spare',
  offroad: 'Off the road',
  other: 'Other',
};

// What a masked private code looks like to someone who may not see it.
const MASKED = { code: '*', label: 'Unavailable', category: 'other', color: '#e5e7eb' };

export function codeInfo(code) {
  if (code === '*') return MASKED;
  return state.codeMap.get(String(code).toLowerCase())
    || { code, label: code, category: 'other', color: '#e5e7eb' };
}

export const teamName = (teams, id) => teams.find((t) => t.id === id)?.name || 'No team';
export const reasonLabel = (code) => state.meta.offroadReasons.find((r) => r.code === code)?.label || code;
