// core.js — Shared constants, the page state and the pure helpers that classify and group work packages.

import { sprintCalendar } from '../../shared/api.js';
import { todayStr } from '../../shared/me.js';
import { requireHost } from '../../shared/config.js';

export const BACKLOG_URL = await requireHost();
export const CFG_KEY = '__blm_my_board';            // { sprint }
export const STATUS_KEY = '__blm_statuses';         // { at, list } — statuses change rarely, so keep them a day
const SOON_DAYS = 2;
export const CHIP_HOURS = [0.25, 0.5, 1, 2];
export const COLS = [
  { key: 'todo',  label: 'To do' },
  { key: 'doing', label: 'In progress' },
  { key: 'done',  label: 'Done' },
];
// The only statuses the board sets, in flow order. Their ids come from the cached status list,
// so opening a menu asks OpenProject for nothing; a step the workflow forbids is refused on save.
export const STATUS_SET = [/^new$/i, /^specified$/i, /^in ?progress$/i, /^resolved$/i, /^rejected$/i];
export const COL_STATUS = { todo: STATUS_SET[0], doing: STATUS_SET[2], done: STATUS_SET[3], rejected: STATUS_SET[4] };

export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtH = h => String(Math.round(h * 100) / 100);
const dayNum = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
export const daysBetween = (a, b) => Math.round(dayNum(b) - dayNum(a));

export const state = {
  statusList: [], me: null, pending: new Set(), loaded: false, view: 'list', fold: new Set(), dragGid: '', rows: [], kids: [], byId: new Map(), parents: new Map(), closed: new Map(), cfg: {}, panelFor: null, seq: 0,
  todayHours: 0, tracker: null, adding: null, addText: '', recent: [], selected: null, search: '', team: 'Rocket', project: 'Credit Utility', sprint: '', dragging: null, dirty: false,
};

// ─── classification ────────────────────────────────────────────────────────────
// Only tasks, user stories and bugs belong on the board. A task has no sprint of its own:
// it takes the sprint of the story or bug it hangs under (looked up through its parents).
export const WANTED_TYPE = /^(task|bug|user stor(y|ies)|story)$/i;
export const isStory = r => /^(bug|user stor(y|ies)|story)$/i.test(r.type);
export const reindex = () => { state.byId = new Map([...state.parents.values(), ...state.kids, ...state.rows].map(r => [r.id, r])); };
export const findRow = id => state.byId.get(id);
export const sprintOf = r => {
  for (let x = r, i = 0; x && i < 6; i++, x = state.byId.get(x.parentId)) if (x.version) return x.version;
  return '';
};
/** The story or bug a work package hangs under (itself when it is one), or null. */
const headOf = r => {
  for (let x = r, i = 0; x && i < 6; i++, x = state.byId.get(x.parentId)) if (isStory(x)) return x;
  return null;
};

export const isResolved = r => /^resolved/i.test(r.status);
export const isClosed = r => !isResolved(r) && (state.closed.has(r.status) ? state.closed.get(r.status) : /^(closed|rejected|done)/i.test(r.status));
export const prioRank = n => (/immediate|urgent|critical|blocker/i.test(n) ? 0 : /high/i.test(n) ? 1 : /low|minor/i.test(n) ? 3 : 2);

export function sprintEnd(today) {
  return sprintCalendar(today, { past: 0, future: 0 })[0].endDate;
}

export const colOf = r => (isResolved(r) ? 'done' : /progress|processing/i.test(r.status) ? 'doing' : 'todo');

export const CURRENT = '__current';
export const currentSprintInfo = () => sprintCalendar(todayStr(), { past: 0, future: 0 })[0];
export const currentSprintName = () => currentSprintInfo().name;

/** "Current sprint" is the work package's own sprint, or for a task the sprint of the story
 *  or bug above it. Due dates play no part: work for a later sprint stays out. */
/** The team in a sprint's name: "Rocket 26.12.B" is Rocket's. */
export const teamOfVersion = v => String(v ?? '').replace(/\s*\d{2}\.\d{2}\.[ABC]\s*$/i, '').trim();
const inTeam = r => { const t = teamOfVersion(sprintOf(r)); return !state.team || !t || t.toLowerCase() === state.team.toLowerCase(); };
const inCurrentSprint = r => sprintOf(r).endsWith(currentSprintName());
const inSprint = r => !state.sprint || (state.sprint === CURRENT ? inCurrentSprint(r) : sprintOf(r) === state.sprint);

/**
 * The board's groups: a story or bug with the tasks under it, or a task on its own.
 *  - a story or bug assigned to you brings ALL its open tasks, whoever they are assigned to;
 *  - a task assigned to you brings its story or bug along as the container, even when that
 *    belongs to someone else (then only your tasks show in it).
 */
export function buildGroups() {
  const mine = new Set(state.rows.map(r => r.id));
  const groups = new Map();
  const add = (head, task) => {
    const key = head ? head.id : '';
    let g = groups.get(key);
    if (!g) { g = { head, tasks: new Map() }; groups.set(key, g); }
    if (task) g.tasks.set(task.id, task);
  };
  const open = r => WANTED_TYPE.test(r.type) && !isClosed(r);
  for (const r of state.rows) {
    if (!open(r)) continue;
    if (isStory(r)) add(r, null);
    else add(headOf(r), r);              // a task with no story or bug above it goes in the "no story" group
  }
  for (const k of state.kids) {
    if (!open(k)) continue;
    const h = headOf(k);
    if (h && mine.has(h.id)) add(h, k);
  }
  return [...groups.values()].map(g => {
    const own = !!g.head && mine.has(g.head.id);
    const tasks = [...g.tasks.values()].sort((a, b) => prioRank(a.priority) - prioRank(b.priority) || (a.due || '9').localeCompare(b.due || '9'));
    return { head: g.head, own, tasks, mineIds: new Set([...(own ? [g.head.id] : []), ...tasks.filter(t => mine.has(t.id)).map(t => t.id)]) };
  });
}

const textOf = r => `${r.id} ${r.title} ${r.project}`.toLowerCase();

/** Groups inside the project, sprint and search filters (the "no story" group is filtered task by task). */
export function visibleGroups(all) {
  const q = state.search.trim().toLowerCase();
  const out = [];
  for (const g of all) {
    if (g.head) {
      if (inSprint(g.head) && inTeam(g.head) && (!state.project || g.head.project === state.project)
        && (!q || [g.head, ...g.tasks].some(r => textOf(r).includes(q)))) out.push(g);
    } else {
      const tasks = g.tasks.filter(t => inSprint(t) && inTeam(t) && (!state.project || t.project === state.project) && (!q || textOf(t).includes(q)));
      if (tasks.length) out.push({ ...g, tasks });
    }
  }
  return out;
}
