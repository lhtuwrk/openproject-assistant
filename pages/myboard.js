// myboard.js — "My board": the signed-in user's tasks in lanes by what to do next
// (Now · Next · Later · Ready to close), a strip of today's numbers, and a side panel
// with status, one-tap time logging and subtasks. Reads the API with the session cookie;
// writes only on an explicit action (log time, status, drag to a lane).

import {
  fetchMyBoardWorkPackages, fetchChildrenOf, fetchWorkPackagesByIds, searchOpenWorkPackages, fetchStatuses, patchWorkPackage,
  fetchAvailableAssignees, fetchSprintVersions, fetchSprintStoriesPage, fetchUnassignedChildren, fetchEditForm, createWorkPackage, deleteWorkPackage, fetchTaskTypeHref, fetchMyUserId, boardRow, fetchTimeEntryForm, createTimeEntry, sprintCalendar,
} from '../shared/api.js';
import { todayStr, DAILY_TARGET, sprintHours } from '../shared/me.js';
import { requireHost } from '../shared/config.js';

const BACKLOG_URL = await requireHost();
const CFG_KEY = '__blm_my_board';            // { sprint }
const STATUS_KEY = '__blm_statuses';         // { at, list } — statuses change rarely, so keep them a day
const SOON_DAYS = 2;
const CHIP_HOURS = [0.25, 0.5, 1, 2];
const COLS = [
  { key: 'todo',  label: 'To do' },
  { key: 'doing', label: 'In progress' },
  { key: 'done',  label: 'Done' },
];
// The only statuses the board sets, in flow order. Their ids come from the cached status list,
// so opening a menu asks OpenProject for nothing; a step the workflow forbids is refused on save.
const STATUS_SET = [/^new$/i, /^specified$/i, /^in ?progress$/i, /^resolved$/i, /^rejected$/i];
const COL_STATUS = { todo: STATUS_SET[0], doing: STATUS_SET[2], done: STATUS_SET[3], rejected: STATUS_SET[4] };

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtH = h => String(Math.round(h * 100) / 100);
const dayNum = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const daysBetween = (a, b) => Math.round(dayNum(b) - dayNum(a));

const state = {
  statusList: [], me: null, pending: new Set(), loaded: false, view: 'list', fold: new Set(), dragGid: '', rows: [], kids: [], byId: new Map(), parents: new Map(), closed: new Map(), cfg: {}, panelFor: null, seq: 0,
  todayHours: 0, tracker: null, adding: null, addText: '', recent: [], selected: null, search: '', team: 'Rocket', project: 'Credit Utility', sprint: '', dragging: null, dirty: false,
};

// ─── classification ────────────────────────────────────────────────────────────
// Only tasks, user stories and bugs belong on the board. A task has no sprint of its own:
// it takes the sprint of the story or bug it hangs under (looked up through its parents).
const WANTED_TYPE = /^(task|bug|user stor(y|ies)|story)$/i;
const isStory = r => /^(bug|user stor(y|ies)|story)$/i.test(r.type);
const reindex = () => { state.byId = new Map([...state.parents.values(), ...state.kids, ...state.rows].map(r => [r.id, r])); };
const findRow = id => state.byId.get(id);
const sprintOf = r => {
  for (let x = r, i = 0; x && i < 6; i++, x = state.byId.get(x.parentId)) if (x.version) return x.version;
  return '';
};
/** The story or bug a work package hangs under (itself when it is one), or null. */
const headOf = r => {
  for (let x = r, i = 0; x && i < 6; i++, x = state.byId.get(x.parentId)) if (isStory(x)) return x;
  return null;
};

const isResolved = r => /^resolved/i.test(r.status);
const isClosed = r => !isResolved(r) && (state.closed.has(r.status) ? state.closed.get(r.status) : /^(closed|rejected|done)/i.test(r.status));
const prioRank = n => (/immediate|urgent|critical|blocker/i.test(n) ? 0 : /high/i.test(n) ? 1 : /low|minor/i.test(n) ? 3 : 2);

function sprintEnd(today) {
  return sprintCalendar(today, { past: 0, future: 0 })[0].endDate;
}

const colOf = r => (isResolved(r) ? 'done' : /progress|processing/i.test(r.status) ? 'doing' : 'todo');

const CURRENT = '__current';
const currentSprintInfo = () => sprintCalendar(todayStr(), { past: 0, future: 0 })[0];
const currentSprintName = () => currentSprintInfo().name;

/** "Current sprint" is the work package's own sprint, or for a task the sprint of the story
 *  or bug above it. Due dates play no part: work for a later sprint stays out. */
/** The team in a sprint's name: "Rocket 26.12.B" is Rocket's. */
const teamOfVersion = v => String(v ?? '').replace(/\s*\d{2}\.\d{2}\.[AB]\s*$/i, '').trim();
const inTeam = r => { const t = teamOfVersion(sprintOf(r)); return !state.team || !t || t.toLowerCase() === state.team.toLowerCase(); };
const inCurrentSprint = r => sprintOf(r).endsWith(currentSprintName());
const inSprint = r => !state.sprint || (state.sprint === CURRENT ? inCurrentSprint(r) : sprintOf(r) === state.sprint);

/**
 * The board's groups: a story or bug with the tasks under it, or a task on its own.
 *  - a story or bug assigned to you brings ALL its open tasks, whoever they are assigned to;
 *  - a task assigned to you brings its story or bug along as the container, even when that
 *    belongs to someone else (then only your tasks show in it).
 */
function buildGroups() {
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
function visibleGroups(all) {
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

// ─── rendering ─────────────────────────────────────────────────────────────────
function badges(r, today, inColumn = false) {
  const out = [];
  if (!inColumn) {
    if (isResolved(r)) out.push('<span class="bdg ok">Resolved</span>');
    else if (r.status) out.push(`<span class="bdg">${esc(r.status)}</span>`);
  } else if (inColumn !== 'list' && r.status && !/^(new|resolved)/i.test(r.status) && !/progress/i.test(r.status)) out.push(`<span class="bdg">${esc(r.status)}</span>`);
  if (prioRank(r.priority) <= 1) out.push(`<span class="bdg ${prioRank(r.priority) === 0 ? 'late' : 'soon'}">${esc(r.priority)}</span>`);
  if (r.spent != null && (r.spent > 0 || r.estimate > 0)) out.push(`<span class="bdg">${fmtH(r.spent)}${r.estimate ? ` / ${fmtH(r.estimate)}` : ''} h</span>`);
  return out.join('');
}

/** Hover buttons on a row: mark done, delete. */
/** Hover buttons: only Delete. Every status change goes through the status pill. */
const actions = r => `<span class="acts">${r.deletable ? '<button type="button" class="ab del" data-act="del" title="Delete" aria-label="Delete">✕</button>' : ''}</span>`;
const addRow = head => (state.adding === head.id
  ? `<div class="addrow"><input class="ctrl" id="add-title" placeholder="New task title" value="${esc(state.addText)}" aria-label="New task title" /><button type="button" class="ctrl primary" data-act="add-ok">Add</button><button type="button" class="ctrl" data-act="add-no">Cancel</button></div>`
  : '<button type="button" class="addbtn" data-act="add" title="Add a task to this story">+ Add task</button>');
const DAY_LETTER = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
function renderTracker() {
  const t = state.tracker, box = $('tracker');
  box.hidden = !t;
  if (!t) return;
  const missing = t.missing ? ` · <span style="color:var(--red)">${t.missing} day${t.missing > 1 ? 's' : ''} missing</span>` : '';
  box.innerHTML = `
    <div class="tk">Sprint time log · ${esc(t.name)}<br><b>${fmtH(t.logged)}</b> / ${fmtH(t.expected)} h so far${missing}<small>${t.weekdays.length * DAILY_TARGET} h target for the sprint</small></div>
    <div class="days">${t.weekdays.map(d => `
      <button type="button" class="day ${d.state}${d.today ? ' today' : ''}" data-date="${d.date}" ${d.state === 'future' ? 'disabled' : ''} title="${d.date}: ${fmtH(d.hours)} h. Click to log time on this day."><span>${DAY_LETTER[new Date(d.date + 'T12:00:00Z').getUTCDay()]} ${d.date.slice(8)}</span><b>${d.state === 'future' ? '·' : fmtH(d.hours)}</b></button>`).join('')}
    </div>`;
}

async function loadTracker() {
  try {
    const sp = currentSprintInfo();
    const t = await sprintHours(sp);
    state.tracker = { ...t, name: sp.name };
    state.todayHours = t.todayHours;
    // "Recently worked on" comes from the same entries: newest day first, one chip per item.
    const seen = new Set();
    state.recent = [];
    for (const e of [...t.entries].sort((a, b) => b.spentOn.localeCompare(a.spentOn) || Number(b.id) - Number(a.id))) {
      if (!e.wpId || seen.has(e.wpId)) continue;
      seen.add(e.wpId);
      state.recent.push({ id: e.wpId, title: e.wpTitle.replace(/^#?\d+\s*[:-]?\s*/, '') });
      if (state.recent.length >= 5) break;
    }
  } catch { /* the strip below keeps working without it */ }
  if (state.loaded) render(); else renderTracker();
}

/** Grey placeholder rows that shimmer while the first request answers. */
const skeleton = () => [4, 3].map(n => `
  <div class="lg sk"><div class="lh"><i class="sk-b" style="width:${n === 4 ? 38 : 28}%"></i></div>
    ${Array.from({ length: n }, (_, i) => `<div class="lr"><i class="sk-c"></i><i class="sk-b" style="width:${46 + ((i * 17) % 34)}%"></i><i class="sk-b" style="width:48px;margin-left:auto"></i></div>`).join('')}
  </div>`).join('');
const busy = on => { $('prog').hidden = !on; $('refresh').disabled = on; $('refresh').classList.toggle('spin', on); $('lanes').setAttribute('aria-busy', String(on)); };

const who = r => (r.assignee ? esc(r.assignee) : 'Unassigned');

function render() {
  if (state.dragging) { state.dirty = true; return; }   // a rebuild would cancel the drag
  const today = todayStr(), end = sprintEnd(today);
  const all = buildGroups();
  const groups = visibleGroups(all).sort((a, b) => {
    if (!a.head !== !b.head) return a.head ? -1 : 1;
    const x = a.head ?? a.tasks[0], y = b.head ?? b.tasks[0];
    return prioRank(x.priority) - prioRank(y.priority) || (x.due || '9').localeCompare(y.due || '9');
  });

  $('sub').textContent = `${new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · sprint ends ${end.slice(5)} (${daysBetween(today, end)} days)`;

  const myItems = groups.flatMap(g => [...(g.own ? [g.head] : []), ...g.tasks.filter(t => g.mineIds.has(t.id))]);
  const dueSprint = myItems.filter(r => !isResolved(r) && r.due && r.due >= today && r.due <= end).length;
  const toClose = myItems.filter(isResolved).length;
  const pct = Math.min(100, Math.round(state.todayHours / DAILY_TARGET * 100));
  $('stats').innerHTML = `
    <div class="stat"><div class="k">Logged today</div><div class="v">${fmtH(state.todayHours)} / ${DAILY_TARGET} h</div><div class="meter"><i class="${pct >= 100 ? 'met' : ''}" style="width:${pct}%"></i></div></div>
    <div class="stat"><div class="k">Due this sprint</div><div class="v">${dueSprint}</div></div>
    <div class="stat"><div class="k">To close (resolved)</div><div class="v">${toClose}</div></div>`;

  const taskCard = (g, t) => `
          <div class="tk${state.selected === t.id ? ' sel' : ''}${g.mineIds.has(t.id) ? '' : ' other'}" draggable="true" data-id="${t.id}" data-gid="${g.head?.id ?? ''}" tabindex="0">
            <div class="kt"><span class="type">${esc(t.type)}</span>${esc(t.title)}${actions(t)}</div>
            <div class="meta"><span class="id">#${t.id}</span>${g.mineIds.has(t.id) ? '' : `<span class="bdg who">${who(t)}</span>`}${badges(t, today, 'list')}${pill(t)}</div>
          </div>`;
  const header = g => (g.head ? `
        <div class="ghead card${g.own ? '' : ' ctx'}${state.selected === g.head.id ? ' sel' : ''}" data-id="${g.head.id}" tabindex="0">
          <div class="t"><span class="type">${esc(g.head.type)}</span>${esc(g.head.title)}${actions({ ...g.head, deletable: false })}</div>
          <div class="meta"><span class="id">#${g.head.id}</span><span>${esc(g.head.project)}</span>${g.own ? '' : `<span class="bdg who" title="Assigned to someone else; shown because your tasks are under it">${who(g.head)}</span>`}${badges(g.head, today, 'list')}${pill(g.head)}</div>
          ${addRow(g.head)}
        </div>` : '<div class="ghead card ctx"><div class="t">Tasks without a story or bug</div></div>');

  const counts = Object.fromEntries(COLS.map(c => [c.key, groups.reduce((n, g) => n + g.tasks.filter(t => colOf(t) === c.key).length, 0)]));
  const initials = n => (n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  const circle = r => `<span class="circ ${colOf(r)}${state.pending.has(r.id) ? ' busy' : ''}" role="img" aria-label="${esc(r.status)}" title="${esc(r.status)}"></span>`;
  const pill = r => `<button type="button" class="stp ${colOf(r)}${state.pending.has(r.id) ? ' busy' : ''}" data-act="status" title="Change status" aria-label="Status ${esc(r.status)}, change">${esc(r.status)} <i>▾</i></button>`;
  const avatar = r => `<button type="button" class="av${r.assignee ? '' : ' none'}" data-act="assign" title="${esc(r.assignee || 'Unassigned')}: change assignee" aria-label="Change assignee">${r.assignee ? esc(initials(r.assignee)) : '+'}</button>`;
  const listRow = (g, t) => `
        <div class="lr${state.pending.has(t.id) ? ' wait' : ''}${state.selected === t.id ? ' sel' : ''}${g.mineIds.has(t.id) ? '' : ' other'}${colOf(t) === 'done' ? ' fin' : ''}" data-id="${t.id}" tabindex="0">
          ${circle(t)}<span class="rid">${t.id}</span><span class="rt">${esc(t.title)}</span>
          <span class="rm">${badges(t, today, 'list')}</span>${pill(t)}
          ${avatar(t)}
          ${actions({ ...t, status: colOf(t) === 'done' ? 'Resolved' : t.status })}
        </div>`;
  const listGroup = g => {
    const done = g.tasks.filter(t => colOf(t) === 'done').length;
    const open = !g.head || !state.fold.has(g.head.id);
    const title = g.head
      ? `${circle(g.head)}<span class="lt">${esc(g.head.title)}</span><span class="cnt">${done}/${g.tasks.length}</span><span class="lm">#${g.head.id} · ${esc(g.head.project)}</span>${pill(g.head)}${avatar(g.head)}${actions({ ...g.head, deletable: false })}`
      : '<span class="lt">Tasks without a story or bug</span>';
    return `
      <section class="lg">
        <div class="lh${g.head && state.selected === g.head.id ? ' sel' : ''}" ${g.head ? `data-id="${g.head.id}" tabindex="0"` : ''}>
          ${g.head ? `<button type="button" class="fold" data-act="fold" aria-label="${open ? 'Collapse' : 'Expand'}" aria-expanded="${open}">${open ? '▾' : '▸'}</button>` : ''}${title}
        </div>
        ${open ? g.tasks.map(t => listRow(g, t)).join('') + (g.head ? `<div class="ladd" data-id="${g.head.id}">${addRow(g.head)}</div>` : '') : ''}
      </section>`;
  };

  if (state.view === 'list') $('lanes').innerHTML = groups.length ? groups.map(listGroup).join('') : '<div class="empty"></div>';
  else $('lanes').innerHTML = groups.length
    ? `<div class="bhead">${COLS.map(c => `<div class="ch">${c.label} <span class="n">${counts[c.key]}</span></div>`).join('')}</div>`
      + groups.map(g => `
      <section class="grp" data-gid="${g.head?.id ?? ''}">
        ${header(g)}
        <div class="cells">${COLS.map(c => `
          <div class="cell" data-col="${c.key}" data-gid="${g.head?.id ?? ''}">${g.tasks.filter(t => colOf(t) === c.key).map(t => taskCard(g, t)).join('')}</div>`).join('')}
        </div>
      </section>`).join('')
    : '<div class="empty"></div>';

  document.querySelectorAll('#views [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
  renderTracker();

  const anchors = all.map(g => g.head ?? g.tasks[0]);
  const projects = [...new Set(anchors.map(r => r.project))].sort();
  if (state.project && state.loaded && !projects.includes(state.project)) { state.project = ''; $('proj').value = ''; }
  const teams = [...new Set(anchors.map(r => teamOfVersion(sprintOf(r))).filter(Boolean))].sort();
  if (state.team && state.loaded && !teams.some(t => t.toLowerCase() === state.team.toLowerCase())) { state.team = ''; }
  const tsel = $('team');
  if (tsel.options.length !== teams.length + 1) {
    tsel.innerHTML = '<option value="">All teams</option>' + teams.map(t => `<option>${esc(t)}</option>`).join('');
  }
  tsel.value = teams.find(t => t.toLowerCase() === state.team.toLowerCase()) ?? '';
  const sel = $('proj');
  if (sel.options.length !== projects.length + 1) {
    sel.innerHTML = '<option value="">All projects</option>' + projects.map(p => `<option>${esc(p)}</option>`).join('');
    sel.value = state.project;
  }

  const versions = [...new Set(anchors.map(sprintOf).filter(Boolean))].sort().reverse();
  const sp = $('sprint');
  if (sp.options.length !== versions.length + 2) {
    sp.innerHTML = '<option value="">All sprints</option>'
      + `<option value="${CURRENT}">Current sprint (${esc(currentSprintName())})</option>`
      + versions.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    sp.value = state.sprint;
  }

  const rec = $('recent');
  rec.hidden = !state.recent.length;
  rec.innerHTML = state.recent.length
    ? 'Recently worked on ' + state.recent.map(r => `<button type="button" class="rchip" data-recent="${r.id}" title="Log time on #${r.id}">#${r.id} ${esc(r.title)}</button>`).join('')
    : '';

  const empty = $('lanes').querySelector(':scope > .empty');
  if (empty && all.length) empty.innerHTML = `${all.length} group${all.length > 1 ? 's' : ''} hidden by the sprint, project or search filter. <button type="button" class="chipbtn" id="clear-filters">Show all</button>`;
  else if (empty) empty.textContent = 'Nothing is assigned to you right now.';

  $('layout').classList.toggle('has-panel', !!state.selected);
  if (state.selected && state.panelFor !== state.selected) renderPanel();
}

// ─── side panel ────────────────────────────────────────────────────────────────
async function renderPanel() {
  const r = findRow(state.selected);
  if (!r) { state.selected = null; state.panelFor = null; $('layout').classList.remove('has-panel'); return; }
  state.panelFor = r.id;
  const panel = $('panel');
  panel.innerHTML = `
    <div class="row"><b>#${r.id}</b><span class="hint">${esc(r.project)}</span><button type="button" class="x" id="p-close" aria-label="Close details">✕</button></div>
    <h2>${esc(r.title)}</h2>
    <div class="sec"><b>Log time</b>
      <input class="ctrl" type="date" id="p-date" value="${todayStr()}" max="${todayStr()}" aria-label="Date" />
      <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
      <input class="ctrl" id="p-hours" placeholder="Hours, e.g. 1.5 or 1:30" aria-label="Hours" />
      <input class="ctrl" id="p-note" placeholder="Comment (optional)" aria-label="Comment" />
      <div class="row"><button type="button" class="ctrl primary" id="p-log">Log time</button><span class="hint" id="p-spent">${r.spent != null ? `${fmtH(r.spent)}${r.estimate ? ` of ${fmtH(r.estimate)}` : ''} h so far` : ''}</span></div>
    </div>
    <a href="${BACKLOG_URL}/work_packages/${r.id}" target="_blank" rel="noopener">Open in OpenProject ↗</a>`;

}

function syncSelection() {
  document.querySelectorAll('#lanes .sel').forEach(n => n.classList.remove('sel'));
  if (state.selected) document.querySelectorAll(`#lanes [data-id="${state.selected}"]`).forEach(n => n.classList.add('sel'));
  $('layout').classList.toggle('has-panel', !!state.selected);
  if (state.selected && state.panelFor !== state.selected) renderPanel();
}

// ─── popover (menus and the day's log form) ────────────────────────────────────
let popEl = null, popOff = null;
function closePop() { popEl?.remove(); popEl = null; popOff?.(); popOff = null; }
function openPop(anchor, html) {
  closePop();
  const el = document.createElement('div');
  el.className = 'pop'; el.innerHTML = html;
  document.body.append(el);
  const a = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, a.left))}px`;
  el.style.top = `${a.bottom + h + 8 > innerHeight && a.top > h ? a.top - h - 4 : a.bottom + 4}px`;
  const away = e => { if (!el.contains(e.target)) closePop(); };
  const esc2 = e => { if (e.key === 'Escape') { closePop(); e.stopPropagation(); } };
  setTimeout(() => document.addEventListener('mousedown', away), 0);
  document.addEventListener('keydown', esc2, true);
  popOff = () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc2, true); };
  popEl = el;
  return el;
}

/** A pick list under `anchor`; `load()` resolves to [{value, label, on}]. */
async function pickMenu(anchor, load, onPick, { search = false } = {}) {
  const el = openPop(anchor, `${search ? '<input class="ctrl psearch" placeholder="Search" aria-label="Search" />' : ''}<div class="plist"><div class="hint">Loading…</div></div>`);
  let items = [];
  const paint = () => {
    const q = (el.querySelector('.psearch')?.value ?? '').trim().toLowerCase();
    const list = items.filter(i => !q || i.label.toLowerCase().includes(q));
    el.querySelector('.plist').innerHTML = list.length
      ? list.map((i, n) => `<button type="button" class="pi${i.on ? ' on' : ''}" data-n="${items.indexOf(i)}">${esc(i.label)}${i.on ? ' ✓' : ''}</button>`).join('')
      : '<div class="hint">Nothing to pick.</div>';
  };
  try { items = await load(); } catch (e) { el.querySelector('.plist').innerHTML = `<div class="hint">${esc(friendly(e))}</div>`; return; }
  if (popEl !== el) return;
  paint();
  el.querySelector('.psearch')?.addEventListener('input', paint);
  el.querySelector('.psearch')?.focus();
  el.addEventListener('click', e => {
    const b = e.target.closest('.pi');
    if (!b) return;
    closePop();
    onPick(items[Number(b.dataset.n)]);
  });
}

// ─── Fixed in version (asked when a story or bug is resolved) ─────────────────
const FIXED_FIELD = 'customField7';   // "Fixed in version", e.g. "2.47, 2.48"
const FIXED_KEY = '__blm_fixed_version_cfg';
const releaseList = text => [...new Set(String(text ?? '').split(',').map(x => x.trim()).filter(Boolean))];
function sprintIndex(name) {
  const m = /(?:^|\D)(\d{4}|\d{2})\.(\d{1,2})\.([AB])(?![A-Za-z0-9])/i.exec(String(name ?? ''));
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return ((+m[1] % 100) * 12 + +m[2] - 1) * 2 + (m[3].toUpperCase() === 'B' ? 1 : 0);
}
/** The release a sprint ships ("2.48"), counted from the Settings anchor; '' when unknown. */
function releaseFor(sprint, cfg) {
  const at = sprintIndex(sprint), base = sprintIndex(cfg?.sprint);
  const m = /^\s*(\d+)\.(\d+)\s*$/.exec(String(cfg?.version ?? ''));
  if (at == null || base == null || !m || +m[2] + at - base < 0) return '';
  return `${m[1]}.${String(+m[2] + at - base).padStart(m[2].length, '0')}`;
}

/** The modal that asks for the release; resolves to the text, or null when cancelled. */
function askFixed(r, info) {
  return new Promise(resolve => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="fx-h">
      <b id="fx-h">Resolve #${esc(r.id)}: set ${esc(info.label)}</b>
      <div class="hint">${info.release ? `Sprint ${esc(info.sprint)} ships ${esc(info.release)}.` : `No release is known for ${info.sprint ? `sprint ${esc(info.sprint)}` : 'this item (no sprint)'}.`} A ${esc(r.type)} needs it before it can be resolved.</div>
      <input class="ctrl" id="fx-val" value="${esc(info.value)}" spellcheck="false" autocomplete="off" aria-label="${esc(info.label)}" />
      <div class="hint bad" id="fx-err" hidden>Enter the release, like 2.48.</div>
      <div class="row"><button type="button" class="ctrl primary" id="fx-ok">Resolve</button><button type="button" class="ctrl" id="fx-no">Cancel</button></div></div>`;
    document.body.append(bg);
    const input = bg.querySelector('#fx-val');
    input.focus(); input.select();
    const done = v => { bg.remove(); resolve(v); };
    const ok = () => { const v = releaseList(input.value).join(', '); if (!v) { bg.querySelector('#fx-err').hidden = false; input.focus(); return; } done(v); };
    bg.addEventListener('click', e => { if (e.target.id === 'fx-ok') ok(); else if (e.target.id === 'fx-no' || e.target === bg) done(null); });
    bg.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') done(null); e.stopPropagation(); });
  });
}

/**
 * Before a story, bug or configured type is resolved: the extra fields to save with the status
 * ({} when none is needed), or null when the person cancelled. Fixed in version is required
 * there, so it is asked for whenever the item's form has the field and it lacks the sprint's release.
 */
async function fixedForResolve(r) {
  const cfg = (await chrome.storage.local.get(FIXED_KEY))[FIXED_KEY] ?? { sprint: '26.10.B', version: '2.47', types: 'Bug' };
  const types = new Set(String(cfg.types ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  if (!isStory(r) && !types.has(String(r.type).toLowerCase())) return {};
  const { schema, payload } = await fetchEditForm(r.id);
  const field = schema[FIXED_FIELD];
  if (!field?.writable) return {};
  const formattable = field.type === 'Formattable';
  const have = releaseList(formattable ? payload[FIXED_FIELD]?.raw : payload[FIXED_FIELD]);
  const sprint = sprintOf(r);
  const release = releaseFor(sprint, cfg);
  if (release ? have.includes(release) : have.length) return {};
  const value = await askFixed(r, { label: field.name || 'Fixed in version', sprint, release, value: releaseList([...have, release].filter(Boolean).join(',')).join(', ') });
  if (value == null) return null;
  return { [FIXED_FIELD]: formattable ? { raw: value } : value };
}
const resolving = target => /^resolved/i.test(target?.name ?? '');

// ─── actions ───────────────────────────────────────────────────────────────────
let toastTimer;
function toast(text, bad = false, wpId = null) {
  const t = $('toast');
  t.textContent = text; t.className = bad ? 'bad' : ''; t.hidden = false;
  if (wpId) {
    const a = document.createElement('a');
    a.href = `${BACKLOG_URL}/work_packages/${wpId}`; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = ' Open it in OpenProject ↗'; a.style.color = 'inherit'; a.style.textDecoration = 'underline';
    t.append(a);
  }
  if (bad) console.error('[My board]', text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 15000 : 4500);
}

function parseHours(s) {
  const t = (s ?? '').trim().toLowerCase().replace(',', '.');
  let m = /^(\d+):(\d{1,2})$/.exec(t);
  if (m) return Number(m[1]) + Number(m[2]) / 60;
  m = /^(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+)m)?$/.exec(t);
  if (m && (m[1] || m[2])) return Number(m[1] ?? 0) + Number(m[2] ?? 0) / 60;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 24 ? n : 0;
}

async function logTime(id, hours, comment, spentOn = todayStr(), quiet = false) {
  const form = await fetchTimeEntryForm(id, spentOn);
  await createTimeEntry({ wpId: id, spentOn, hours, linkKey: form.linkKey, activityHref: form.defaultHref ?? form.activities[0]?.href, comment });
  const r = findRow(id);
  if (r) r.spent = (r.spent ?? 0) + hours;
  if (spentOn === todayStr()) state.todayHours += hours;
  if ($('p-hours')) { $('p-hours').value = ''; $('p-note').value = ''; }
  if ($('p-spent') && r) $('p-spent').textContent = `${fmtH(r.spent)}${r.estimate ? ` of ${fmtH(r.estimate)}` : ''} h so far`;
  const lg = $('p-log'); if (lg) lg.disabled = false;
  if (!state.recent.some(x => x.id === id) && r) state.recent = [{ id, title: r.title }, ...state.recent].slice(0, 5);
  if (quiet) return;
  toast(`Logged ${fmtH(hours)} h on #${id}${spentOn === todayStr() ? '' : ` for ${spentOn}`}`);
  render();
  loadTracker();
}

/** OpenProject's refusal, with the likely reason when it is about dates it works out itself. */
const friendly = e => (/(start|finish|due) date.*not writable/i.test(e.message)
  ? `${e.message} OpenProject works that date out from the subtasks or relations of this item, so it refuses the save from here. Change it in OpenProject, where you can also fix the dates.`
  : e.message);

/** Moves a work package to the status a column stands for, when its workflow allows it.
 *  The card moves at once and goes back if OpenProject refuses. */
async function moveTo(id, col) {
  const r = findRow(id);
  if (!r || colOf(r) === col || state.pending.has(id)) return;
  const before = r.status;
  const label = COLS.find(c => c.key === col)?.label ?? col;
  state.pending.add(id); render();   // the status circle spins until OpenProject answers
  try {
    const target = (await settingStatuses()).find(v => COL_STATUS[col].test(v.name));
    if (!target) throw new Error(`The "${label}" status was not found in OpenProject.`);
    const extra = resolving(target) ? await fixedForResolve(r) : {};
    if (!extra) return;   // cancelled
    await patchWorkPackage(id, { ...extra, _links: { status: { href: target.href } } });
    r.status = target.name;
    state.panelFor = null;
    toast(`#${id} moved to ${target.name}`);
  } finally {
    state.pending.delete(id); render();
  }
}

/** Sets the assignee (href '' or '__none' clears it), then reloads: the item may leave or join your board. */
async function assignTo(id, href) {
  await patchWorkPackage(id, { _links: { assignee: { href: href && href !== '__none' ? href : null } } });
  state.panelFor = null;
  await load(true);
  toast(`#${id} assigned`);
}

/** Applies a status chosen from the allowed list: the row changes now and goes back if refused. */
async function applyStatus(id, target) {
  const r = findRow(id);
  if (!r || r.status === target.name) return;
  state.pending.add(id); render();
  let moved = false;
  try {
    const extra = resolving(target) ? await fixedForResolve(r) : {};
    if (extra) { await patchWorkPackage(id, { ...extra, _links: { status: { href: target.href } } }); r.status = target.name; state.panelFor = null; moved = true; }
  } finally { state.pending.delete(id); render(); }
  if (moved) toast(`#${id} moved to ${target.name}`);
}

async function renameWp(id, subject) {
  const r = findRow(id);
  if (!r || !subject || subject === r.title) return;
  const before = r.title;
  r.title = subject; render();
  try { await patchWorkPackage(id, { subject }); toast(`#${id} renamed`); }
  catch (e) { r.title = before; render(); throw e; }
}

/** The day's log form: pick a story or task, then hours and a comment. */
function openDayLog(anchor, date) {
  // What the board shows, and nothing fetched: the stories and bugs of the groups on screen.
  const cand = visibleGroups(buildGroups()).map(g => g.head).filter(h => h && !isClosed(h));
  let found = [], searchSeq = 0, timer;
  const rank = new Map(state.recent.map((r, i) => [r.id, i]));
  cand.sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99) || a.project.localeCompare(b.project) || a.title.localeCompare(b.title));
  const picked = new Map();   // id → row, in the order they were ticked
  const el = openPop(anchor, `
    <div class="ptitle">Log time · ${esc(date)}</div>
    <input class="ctrl psearch" placeholder="Search a story or bug" aria-label="Search" />
    <div class="plist"></div>
    <div class="pform" hidden>
      <div class="chosen"></div>
      <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
      <input class="ctrl" id="d-note" placeholder="Comment for all (optional)" aria-label="Comment" />
      <div class="row"><button type="button" class="ctrl primary" id="d-log">Log time</button><button type="button" class="ctrl" id="d-clear">Clear</button></div>
    </div>`);
  const row = (r, tag = '') => `<button type="button" class="pi${picked.has(r.id) ? ' on' : ''}" aria-pressed="${picked.has(r.id)}" data-id="${r.id}"><span class="type">${esc(r.type)}</span>${esc(r.title)} <span class="hint">#${r.id}${tag}</span></button>`;
  let lastHours = null;
  const paintPicked = () => {
    const form = el.querySelector('.pform');
    form.hidden = !picked.size;
    const keep = new Map([...form.querySelectorAll('.d-h')].map(i => [i.dataset.id, i.value]));
    el.querySelector('.chosen').innerHTML = [...picked.values()].map(r => `<div class="prow"><span class="pt"><span class="type">${esc(r.type)}</span>${esc(r.title)} <span class="hint">#${r.id}</span></span><input class="ctrl d-h" data-id="${r.id}" value="${esc(keep.get(r.id) ?? '')}" placeholder="h" aria-label="Hours for #${r.id}" /><button type="button" class="x" data-drop="${r.id}" aria-label="Remove">✕</button></div>`).join('');
    const total = [...form.querySelectorAll('.d-h')].reduce((n, i) => n + (parseHours(i.value) || 0), 0);
    $('d-log').textContent = picked.size > 1 ? `Log time on ${picked.size} items${total ? ` · ${fmtH(total)} h` : ''}` : 'Log time';
  };
  const paint = () => {
    const q = el.querySelector('.psearch').value.trim().toLowerCase();
    const onBoard = cand.filter(r => !q || `${r.id} ${r.title}`.toLowerCase().includes(q)).slice(0, 40);
    const have = new Set(onBoard.map(r => r.id));
    const more = found.filter(r => !have.has(r.id));
    el.querySelector('.plist').innerHTML = (onBoard.map(r => row(r, rank.has(r.id) ? ' · recent' : '')).join('')
      + (more.length ? `<div class="hint">Other matches</div>${more.map(r => row(r)).join('')}` : ''))
      || `<div class="hint">${q.length >= 2 ? 'Searching…' : 'Nothing on the board. Type to search OpenProject.'}</div>`;
  };
  // Other stories and bugs are fetched only once the person types, after a short pause.
  const search = () => {
    const q = el.querySelector('.psearch').value.trim();
    clearTimeout(timer); found = [];
    if (q.length < 2) { paint(); return; }
    paint();
    const mine = ++searchSeq;
    timer = setTimeout(async () => {
      try { const rows = (await searchOpenWorkPackages(q)).filter(r => isStory(r) && !isClosed(r)); if (mine === searchSeq && popEl === el) { found = rows; paint(); } }
      catch { if (mine === searchSeq && popEl === el) el.querySelector('.plist').innerHTML = '<div class="hint">Search failed. Try again.</div>'; }
    }, 350);
  };
  paint();
  el.querySelector('.psearch').addEventListener('input', () => { paint(); search(); });
  el.querySelector('.psearch').focus();
  el.addEventListener('click', async e => {
    const pi = e.target.closest('.pi');
    if (pi) {
      const r = findRow(pi.dataset.id) ?? found.find(x => x.id === pi.dataset.id);
      if (picked.has(r.id)) picked.delete(r.id); else picked.set(r.id, r);
      paint(); paintPicked();
      if (picked.has(r.id)) el.querySelector(`.d-h[data-id="${r.id}"]`)?.focus();
      return;
    }
    if (e.target.dataset.drop) { picked.delete(e.target.dataset.drop); paint(); paintPicked(); return; }
    if (e.target.id === 'd-clear') { picked.clear(); paint(); paintPicked(); return; }
    if (e.target.dataset.h) {
      const t = lastHours && el.contains(lastHours) ? lastHours : el.querySelector('.d-h');
      if (t) { t.value = e.target.dataset.h; t.focus(); paintPicked(); }
      return;
    }
    if (e.target.id === 'd-log') {
      const jobs = [...el.querySelectorAll('.d-h')].map(i => ({ id: i.dataset.id, h: parseHours(i.value), input: i }));
      const bad = jobs.find(x => !x.h);
      if (bad) { bad.input.setAttribute('aria-invalid', 'true'); bad.input.focus(); toast('Enter hours for every item, like 0.5 or 1:30', true); return; }
      e.target.disabled = true;
      const note = $('d-note').value.trim(), failed = [];
      let done = 0, sum = 0;
      for (const x of jobs) {
        try { await logTime(x.id, x.h, note, date, true); done++; sum += x.h; picked.delete(x.id); }
        catch (err) { failed.push(`#${x.id}: ${friendly(err)}`); }
      }
      e.target.disabled = false;
      if (done) { toast(`Logged ${fmtH(sum)} h on ${done} item${done > 1 ? 's' : ''}${date === todayStr() ? '' : ` for ${date}`}`); render(); loadTracker(); }
      if (failed.length) { toast(`Could not log ${failed.join('; ')}`, true); paint(); paintPicked(); }
      else closePop();
    }
  });
  el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('d-h')) $('d-log').click(); });
  el.addEventListener('focusin', e => { if (e.target.classList.contains('d-h')) lastHours = e.target; });
  el.addEventListener('input', e => { if (e.target.classList.contains('d-h')) paintPicked(); });
}

async function removeWp(id) {
  const r = findRow(id);
  if (!r) return;
  if (!confirm(`Delete #${id} "${r.title}" from OpenProject?\nThis cannot be undone.`)) return;
  try {
    await deleteWorkPackage(id);
    state.rows = state.rows.filter(x => x.id !== id);
    state.kids = state.kids.filter(x => x.id !== id);
    if (state.selected === id) { state.selected = null; state.panelFor = null; }
    reindex(); render();
    toast(`#${id} deleted`);
  } catch (e) { toast(`Could not delete #${id}: ${e.message}`, true); }
}

async function addTask(headId) {
  const title = ($('add-title')?.value ?? '').trim();
  if (!title) { toast('Type a title for the new task', true); $('add-title')?.focus(); return; }
  const head = findRow(headId);
  if (!head) return;
  try {
    const [typeHref, me] = await Promise.all([fetchTaskTypeHref(head.projectId), fetchMyUserId()]);
    const links = { project: { href: `/api/v3/projects/${head.projectId}` }, parent: { href: `/api/v3/work_packages/${headId}` } };
    if (typeHref) links.type = { href: typeHref };
    if (me) links.assignee = { href: `/api/v3/users/${me}` };
    const wp = await createWorkPackage({ subject: title, _links: links });
    const row = boardRow(wp);
    state.rows = [row, ...state.rows];          // assigned to you, so it is yours on the board
    state.adding = null; state.addText = '';
    reindex(); render();
    toast(`Created #${row.id}`);
  } catch (e) { toast(`Could not create the task: ${e.message}`, true); }
}

// ─── Find work: a sidebar to pick up work in a sprint ──────────────────────────
// Unassigned stories and bugs of the sprint, with their unassigned tasks; or the stories one
// person holds. One request for the sprint's stories, then one more for the tasks under them.
const fw = { allVersions: [], extra: [], extraQ: '', noLocal: false, scope: '', who: '__none', q: '', stories: [], tasks: new Map(), loaded: false, tasksLoaded: false, error: '', seq: 0, built: false };

function buildFinder() {
  if (fw.built) return;
  fw.built = true;
  $('finder').innerHTML = `
    <div class="row"><b>Find work</b><span class="hint">Unassigned in the sprint</span></div>
    <div class="row"><select class="ctrl" id="fw-sprint" aria-label="Sprint version"><option>Loading…</option></select>
      <select class="ctrl" id="fw-who" aria-label="Assigned to"><option value="__none">Unassigned</option></select></div>
    <input class="ctrl" id="fw-q" type="search" placeholder="Filter by title" aria-label="Filter by title" />
    <div id="fw-list"></div>`;
}

/** The sprint versions of the last, current and next sprint, as the team named them ("Rocket 26.12.B"). */
async function pickVersions() {
  const names = sprintCalendar(todayStr(), { past: 1, future: 1 }).map(x => x.name);
  const all = await fetchSprintVersions(names);
  const mineOnly = v => !state.team || teamOfVersion(v.name).toLowerCase() === state.team.toLowerCase();
  fw.allVersions = all.filter(mineOnly);
  const labels = [...new Set(fw.allVersions.map(v => v.name))].sort().reverse();
  const cur = currentSprintName();
  if (!labels.includes(fw.scope)) fw.scope = labels.find(n => n.endsWith(cur)) ?? labels[0] ?? '';
  const sel = $('fw-sprint');
  sel.innerHTML = labels.length ? labels.map(n => `<option value="${esc(n)}"${n === fw.scope ? ' selected' : ''}>${esc(n)}${n.endsWith(cur) ? ' (current)' : ''}</option>`).join('') : '<option value="">No version found</option>';
}

async function loadFind() {
  const mine = ++fw.seq;
  Object.assign(fw, { more: false, page: 1, versions: [], stories: [], tasks: new Map(), open: new Set(), loading: new Set(), loaded: false, tasksLoaded: true, error: '' });
  paintFind();
  try {
    await pickVersions();
    fw.versions = fw.allVersions.filter(v => v.name === fw.scope);
    fw.page = 0; fw.more = fw.versions.length > 0;
    await pullStories(mine);
    if (mine !== fw.seq) return;
    fw.loaded = true;
    paintFind();
  } catch (e) { if (mine === fw.seq) { fw.error = `Could not load the sprint's work. ${String(friendly(e)).slice(0, 80)}`; fw.loaded = fw.tasksLoaded = true; paintFind(); } }
}

/** Pages of 20 hold mostly tasks, so read on until a few more stories turned up (or there is no more). */
async function pullStories(mine, want = 8) {
  let added = 0;
  for (let n = 0; n < 6 && fw.more && added < want; n++) {
    const got = await fetchSprintStoriesPage(fw.versions, { page: fw.page + 1, assigneeId: fw.who === '__none' ? null : fw.who });
    if (mine !== fw.seq) return;
    fw.page++; fw.more = got.more;
    const fresh = got.rows.filter(r => isStory(r) && !fw.stories.some(s => s.id === r.id));
    fw.stories.push(...fresh); added += fresh.length;
  }
}

let fwBusy = false;
async function loadMoreStories() {
  if (fwBusy || !fw.more || !fw.loaded) return;
  fwBusy = true;
  const mine = fw.seq;
  try { await pullStories(mine); } catch (e) { fw.more = false; toast(`Could not load more: ${friendly(e)}`, true); }
  fwBusy = false;
  if (mine === fw.seq) paintFind();
}

// Load the next page when the end of the list scrolls into view.
const fwObserver = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) loadMoreStories(); }, { root: $('side'), rootMargin: '120px' });

// Tasks are fetched only when a story is opened, one request for that story.
async function openStory(id) {
  if (fw.open.has(id)) { fw.open.delete(id); paintFind(); return; }
  fw.open.add(id);
  if (!fw.tasks.has(id)) {
    fw.loading.add(id); paintFind();
    const mine = fw.seq;
    try {
      const kids = await fetchUnassignedChildren([id]);
      if (mine !== fw.seq) return;
      fw.tasks.set(id, kids.filter(t => WANTED_TYPE.test(t.type) && !isStory(t)));
    } catch (e) { fw.open.delete(id); toast(`Could not load tasks: ${friendly(e)}`, true); }
    fw.loading.delete(id);
  }
  paintFind();
}

function paintFind() {
  if (!fw.built) return;
  // The people who hold stories in this sprint (from the one request, nothing extra).
  const people = new Map([...state.rows, ...state.kids].filter(r => r.assigneeId && r.assigneeId !== state.me).map(r => [r.assigneeId, r.assignee]));
  const who = $('fw-who');
  const opts = ['<option value="__none">Unassigned</option>', ...[...people].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`)].join('');
  if (who.dataset.sig !== opts) { who.innerHTML = opts; who.dataset.sig = opts; }
  who.value = people.has(fw.who) || fw.who === '__none' ? fw.who : '__none';
  fw.who = who.value;

  const list = $('fw-list'), q = fw.q.trim().toLowerCase();
  const hit = r => !q || `${r.id} ${r.title}`.toLowerCase().includes(q);
  const take = (r, label = 'Assign to me') => `<button type="button" class="ctrl" data-take="${r.id}">${label}</button>`;
  const head = (r, extra) => `<div class="fw-h"><div class="fw-t"><span class="type">${esc(r.type)}</span><a class="fw-a" href="${BACKLOG_URL}/work_packages/${r.id}" target="_blank" rel="noopener">${esc(r.title)}</a><div class="hint">#${r.id} · ${esc(r.project)} · ${esc(r.status)}${r.assignee ? ` · ${esc(r.assignee)}` : ' · Unassigned'}</div></div>${extra}</div>`;
  const myId = state.me;
  let html = '';
  if (fw.who === '__none') {
    for (const s of [...fw.stories].sort((a, b) => prioRank(a.priority) - prioRank(b.priority))) {
      if (q && !hit(s)) continue;
      const isOpen = fw.open.has(s.id);
      const tasks = (fw.tasks.get(s.id) ?? []).filter(t => !state.byId.has(t.id) || state.byId.get(t.id).assigneeId !== myId);
      const body = !isOpen ? '' : fw.loading.has(s.id) ? '<div class="fw-k"><span class="fw-spin"></span> <span class="hint">Loading tasks…</span></div>'
        : tasks.length ? tasks.map(t => `<div class="fw-k"><div class="fw-t"><span class="type">${esc(t.type)}</span><a class="fw-a" href="${BACKLOG_URL}/work_packages/${t.id}" target="_blank" rel="noopener">${esc(t.title)}</a><div class="hint">#${t.id}</div></div>${take(t)}</div>`).join('')
        : '<div class="fw-k"><span class="hint">No unassigned tasks.</span></div>';
      html += `<div class="fw-g"><div class="fw-h"><button type="button" class="fold" data-open="${s.id}" aria-expanded="${isOpen}" aria-label="Show tasks">${isOpen ? '▾' : '▸'}</button><div class="fw-t"><span class="type">${esc(s.type)}</span><a class="fw-a" href="${BACKLOG_URL}/work_packages/${s.id}" target="_blank" rel="noopener">${esc(s.title)}</a><div class="hint">#${s.id} · ${esc(s.project)} · ${esc(s.status)}${s.assignee ? ` · ${esc(s.assignee)}` : ' · Unassigned'}</div></div>${!s.assigneeId ? take(s) : ''}</div>${body}</div>`;
    }
  } else {
    for (const s of fw.stories.filter(r => r.assigneeId === fw.who && hit(r)).sort((a, b) => prioRank(a.priority) - prioRank(b.priority))) html += `<div class="fw-g">${head(s, take(s, 'Take over'))}</div>`;
  }
  // Nothing preloaded matches: ask OpenProject once the person has stopped typing.
  fw.noLocal = fw.who === '__none' && q.length >= 2 && fw.loaded && !html;
  const more = fw.who === '__none' && fw.extraQ === q ? fw.extra.filter(r => !fw.stories.some(s => s.id === r.id) && !state.byId.has(r.id)) : [];
  if (more.length) html += `<div class="hint">More from OpenProject</div>` + more.map(s => `<div class="fw-g">${head(s, take(s))}</div>`).join('');
  const skel = '<div class="fw-sk">' + [60, 80, 45].map(w => `<div class="fw-g"><div class="fw-h"><i class="sk-b" style="width:${w}%"></i></div><div class="fw-k"><i class="sk-b" style="width:${w - 15}%"></i></div></div>`).join('') + '</div>';
  const foot = !fw.loaded ? skel
    : fw.error ? `<div class="hint bad">${esc(fw.error)}</div>`
    : fw.more ? '<div id="fw-more" class="hint"><span class="fw-spin"></span> Loading more…</div>' : '';
  fwObserver.disconnect();
  list.innerHTML = (html || (fw.loaded && !fw.error && !fw.more ? '<div class="hint">Nothing here.</div>' : '')) + foot;
  const end = $('fw-more');
  if (end) fwObserver.observe(end);
}

$('finder').addEventListener('click', async e => {
  const op = e.target.closest?.('[data-open]');
  if (op) { openStory(op.dataset.open); return; }
  const id = e.target.dataset?.take;
  if (!id) return;
  e.target.disabled = true;
  try {
    state.me ??= await fetchMyUserId();
    await patchWorkPackage(id, { _links: { assignee: { href: `/api/v3/users/${state.me}` } } });
    const story = fw.stories.find(r => r.id === id);
    if (story) { story.assigneeId = state.me; story.assignee = 'You'; }
    for (const [p, list] of fw.tasks) fw.tasks.set(p, list.filter(t => t.id !== id));
    paintFind();
    toast(`#${id} is yours now`);
    load(true);
  } catch (err) { e.target.disabled = false; toast(`Could not assign #${id}: ${friendly(err)}`, true, id); }
});
$('finder').addEventListener('change', e => {
  if (e.target.id === 'fw-who') { fw.who = e.target.value; loadFind(); }
  if (e.target.id === 'fw-sprint') { fw.scope = e.target.value; loadFind(); }
});
let fwTimer;
$('finder').addEventListener('input', e => {
  if (e.target.id !== 'fw-q') return;
  fw.q = e.target.value; paintFind();
  clearTimeout(fwTimer);
  const q = fw.q.trim().toLowerCase();
  if (!fw.noLocal) return;
  fwTimer = setTimeout(async () => {
    try {
      const rows = (await searchOpenWorkPackages(fw.q.trim())).filter(r => isStory(r) && !r.assigneeId);
      if (fw.q.trim().toLowerCase() !== q) return;
      fw.extra = rows; fw.extraQ = q; paintFind();
    } catch (err) { toast(`Search failed: ${friendly(err)}`, true); }
  }, 400);
});
$('finder').addEventListener('keydown', e => e.stopPropagation());

// ─── data ──────────────────────────────────────────────────────────────────────
/** The parents of the board's tasks that aren't on the board themselves (a story someone
 *  else owns), up to three levels, so a task can take its story's or bug's sprint. */
async function loadParents(rows) {
  const known = new Map(state.rows.map(r => [r.id, r]));   // already on the board: no fetch needed
  const parents = new Map();
  let want = [...new Set(rows.map(r => r.parentId).filter(Boolean))].filter(id => !known.has(id));
  for (let depth = 0; depth < 3 && want.length; depth++) {
    const got = [];
    for (let i = 0; i < want.length; i += 50) got.push(...await fetchWorkPackagesByIds(want.slice(i, i + 50)).catch(() => []));
    for (const p of got) parents.set(p.id, p);
    want = [...new Set(got.filter(p => !isStory(p)).map(p => p.parentId).filter(Boolean))].filter(id => !known.has(id) && !parents.has(id));
  }
  return parents;
}

/** The five statuses the board sets, with hrefs, from the cached list (no request once loaded). */
async function settingStatuses() {
  if (!state.statusList.length) state.statusList = await getStatuses();
  return STATUS_SET.map(re => state.statusList.find(x => re.test(x.name.trim()))).filter(Boolean)
    .map(x => ({ href: `/api/v3/statuses/${x.id}`, name: x.name }));
}

/** Statuses with ids, from storage when under a day old. */
async function getStatuses() {
  const hit = (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY];
  if (hit?.list?.length && Date.now() - hit.at < 864e5) return hit.list;
  const list = await fetchStatuses();
  chrome.storage.local.set({ [STATUS_KEY]: { at: Date.now(), list } });
  return list;
}

/** Loads in stages so the cards appear as soon as the one narrow request answers; the
 *  hours, the recent strip and the sprint of tasks (from their parents) fill in after. */
async function load(afterWrite = false) {
  const seq = ++state.seq;
  if (afterWrite) state.panelFor = null;
  else { state.loaded = false; $('lanes').innerHTML = skeleton(); }
  busy(true);
  // The hours strip needs nothing from the work packages, so it loads alongside them.
  const trackerP = afterWrite && state.tracker ? Promise.resolve() : loadTracker();
  try {
    const statuses = await getStatuses().catch(() => []);
    state.statusList = statuses;
    state.closed = new Map(statuses.map(s => [s.name, s.isClosed]));
    // Open statuses plus Resolved (which may count as closed in OpenProject but still needs closing).
    const ids = statuses.filter(s => !s.isClosed || /^resolved/i.test(s.name)).map(s => s.id);
    const rows = await fetchMyBoardWorkPackages(ids);
    if (seq !== state.seq) return;
    state.rows = rows;
    // The tasks' parents (for grouping and sprint) and the tasks under the stories and bugs that are yours.
    const storyIds = rows.filter(isStory).map(r => r.id);
    const [parents, kids] = await Promise.all([
      loadParents(rows.filter(r => WANTED_TYPE.test(r.type) && !isStory(r))),
      storyIds.length ? fetchChildrenOf(storyIds, ids).catch(() => []) : [],
    ]);
    if (seq !== state.seq) return;
    // A task of yours under your own story comes back twice (as yours and as a child). Keep one
    // object for it, or an edit to one copy never reaches the row that is drawn.
    const mineById = new Map(rows.map(r => [r.id, r]));
    state.parents = parents; state.kids = kids.map(k => mineById.get(k.id) ?? k);
    reindex();
    state.loaded = true;
    render();
    if (!afterWrite) { buildFinder(); loadFind(); }   // unassigned work of the sprint, for the sidebar
    await trackerP;
    if (seq === state.seq) render();
  } catch (e) {
    if (seq === state.seq) $('lanes').innerHTML = `<div class="empty">Could not load your tasks: ${esc(e.message)}</div>`;
  } finally {
    if (seq === state.seq) busy(false);
  }
}

// ─── events ────────────────────────────────────────────────────────────────────
$('lanes').addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]');
  if (btn) {
    e.stopPropagation();
    const act = btn.dataset.act;
    const id = btn.closest('[data-id]')?.dataset.id;
    if (act === 'status') {
      pickMenu(btn, async () => {
        const r = findRow(id);
        const list = await settingStatuses();
        const cur = list.some(v => v.name === r.status) ? [] : [{ label: r.status, on: true }];
        return [...cur, ...list.map(v => ({ label: v.name, href: v.href, name: v.name, on: v.name === r.status }))];
      }, async it => {
        if (!it.href || it.on) return;
        try { await applyStatus(id, it); } catch (err) { toast(`Could not move #${id}: ${friendly(err)}`, true, id); }
      });
      return;
    }
    if (act === 'assign') {
      pickMenu(btn, async () => {
        const r = findRow(id);
        const users = await fetchAvailableAssignees(r.projectId);
        return [{ href: '__none', label: 'Unassigned', on: !r.assigneeId },
          ...users.map(u => ({ href: u.href, label: u.name, on: !!r.assigneeId && u.href.endsWith(`/${r.assigneeId}`) }))];
      }, async it => {
        if (it.on) return;
        try { await assignTo(id, it.href); } catch (err) { toast(`Could not assign #${id}: ${friendly(err)}`, true, id); }
      }, { search: true });
      return;
    }
    if (act === 'fold') { const k = btn.closest('[data-id]').dataset.id; state.fold.has(k) ? state.fold.delete(k) : state.fold.add(k); render(); return; }
    if (act === 'del') await removeWp(id);
    else if (act === 'add') { state.adding = id; state.addText = ''; render(); $('add-title')?.focus(); }
    else if (act === 'add-no') { state.adding = null; state.addText = ''; render(); }
    else if (act === 'add-ok') await addTask(id);
    return;
  }
  if (e.target.closest('input, select, textarea')) return;
  const pick = e.target.closest('[data-id]');
  if (!pick) return;
  state.selected = state.selected === pick.dataset.id ? null : pick.dataset.id;
  syncSelection();
});
$('lanes').addEventListener('keydown', e => {
  if (e.target.id === 'add-title') {
    if (e.key === 'Enter') addTask(e.target.closest('[data-id]').dataset.id);
    if (e.key === 'Escape') { state.adding = null; state.addText = ''; render(); }
    e.stopPropagation();
    return;
  }
  if (e.key === 'Enter' && e.target.matches('.card, .tk, .lr, .lh')) e.target.click();
});
$('lanes').addEventListener('input', e => { if (e.target.id === 'add-title') state.addText = e.target.value; });
$('lanes').addEventListener('dblclick', e => {
  const el = e.target.closest('.rt, .lt');
  const id = el?.closest('[data-id]')?.dataset.id;
  const r = id && findRow(id);
  if (!r) return;
  const inp = document.createElement('input');
  inp.className = 'ctrl rename'; inp.value = r.title; inp.setAttribute('aria-label', 'Title');
  el.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = async save => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (save && v) { try { await renameWp(id, v); } catch (err) { toast(`Could not rename #${id}: ${friendly(err)}`, true, id); } } else render();
  };
  inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); ev.stopPropagation(); });
  inp.addEventListener('blur', () => finish(true));
});
$('tracker').addEventListener('click', e => {
  const d = e.target.closest('.day[data-date]');
  if (d && !d.disabled) openDayLog(d, d.dataset.date);
});
$('recent').addEventListener('click', e => {
  const id = e.target.closest('[data-recent]')?.dataset.recent;
  if (!id) return;
  if (!findRow(id)) { toast(`#${id} is not on your board; open it in OpenProject to log time.`, true); return; }
  state.selected = id; render();
  $('p-hours')?.focus();
});

$('lanes').addEventListener('dragstart', e => {
  const tk = e.target.closest?.('.tk');
  if (!tk) return;
  state.dragging = tk.dataset.id;
  state.dragGid = tk.dataset.gid;
  tk.classList.add('moving');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', tk.dataset.id);
});
const endDrag = () => {
  state.dragging = null;
  document.querySelectorAll('.moving, .over').forEach(n => n.classList.remove('moving', 'over'));
  if (state.dirty) { state.dirty = false; render(); }
};
$('lanes').addEventListener('dragend', endDrag);
$('lanes').addEventListener('dragover', e => {
  const cell = e.target.closest?.('.cell');
  if (!cell || !state.dragging || cell.dataset.gid !== state.dragGid) return;   // a task moves between columns of its own story
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.cell.over').forEach(n => { if (n !== cell) n.classList.remove('over'); });
  cell.classList.add('over');
});
$('lanes').addEventListener('drop', async e => {
  const cell = e.target.closest?.('.cell');
  if (!cell || !state.dragging || cell.dataset.gid !== state.dragGid) return;
  e.preventDefault();
  const id = state.dragging, col = cell.dataset.col;
  endDrag();
  try { await moveTo(id, col); }
  catch (err) { toast(`Could not move #${id}: ${friendly(err)}`, true, id); }
});

$('panel').addEventListener('click', async e => {
  const t = e.target;
  if (t.id === 'p-close') { state.selected = null; render(); return; }
  const id = state.selected;
  if (!id) return;
  if (t.dataset.h) { $('p-hours').value = t.dataset.h; $('p-hours').focus(); return; }
  if (t.id === 'p-log') {
    const h = parseHours($('p-hours').value);
    if (!h) { $('p-hours').setAttribute('aria-invalid', 'true'); toast('Enter hours, like 0.5 or 1:30', true); return; }
    t.disabled = true;
    try { const d = $('p-date').value || todayStr();
    if (d > todayStr()) { toast('Pick today or an earlier day', true); t.disabled = false; return; }
    await logTime(id, h, $('p-note').value.trim(), d); }
    catch (err) { toast(`Could not log time: ${err.message}`, true); t.disabled = false; }
  }
});
$('panel').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'p-hours') $('p-log').click(); });

$('q').addEventListener('input', e => { state.search = e.target.value; render(); });
$('lanes').addEventListener('click', e => {
  if (e.target.id !== 'clear-filters') return;
  state.sprint = ''; state.project = ''; state.team = ''; state.search = '';
  $('q').value = ''; $('proj').value = ''; $('sprint').value = '';
  state.cfg = { ...state.cfg, sprint: '' }; chrome.storage.local.set({ [CFG_KEY]: state.cfg });
  render();
});
$('team').addEventListener('change', e => { state.team = e.target.value; render(); if (fw.built) loadFind(); });
$('proj').addEventListener('change', e => { state.project = e.target.value; render(); });
$('sprint').addEventListener('change', e => { state.sprint = e.target.value; state.cfg = { ...state.cfg, sprint: state.sprint }; chrome.storage.local.set({ [CFG_KEY]: state.cfg }); render(); });
$('refresh').addEventListener('click', () => load());
$('views').addEventListener('click', e => {
  const v = e.target.closest('[data-view]')?.dataset.view;
  if (!v || v === state.view) return;
  state.view = v; state.cfg = { ...state.cfg, view: v };
  chrome.storage.local.set({ [CFG_KEY]: state.cfg });
  render();
});

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = e.target.matches?.('input, textarea, select');
  if (e.key === 'Escape') { if (typing) e.target.blur(); else if (state.selected) { state.selected = null; render(); } return; }
  if (typing) return;
  const cards = [...document.querySelectorAll('#lanes [data-id]')];
  const i = cards.findIndex(c => c.dataset.id === state.selected);
  if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  else if (e.key === 'j' || e.key === 'k') {
    const next = cards[Math.max(0, Math.min(cards.length - 1, i + (e.key === 'j' ? 1 : -1)))];
    if (next) { state.selected = next.dataset.id; render(); document.querySelector(`[data-id="${state.selected}"]`)?.scrollIntoView({ block: 'nearest' }); }
  } else if (e.key === 'l' && state.selected) { e.preventDefault(); $('p-hours')?.focus(); }
});

const stored = (await chrome.storage.local.get(CFG_KEY))[CFG_KEY];
state.cfg = { ...stored };
state.view = state.cfg.view === 'board' ? 'board' : 'list';
state.sprint = state.cfg.sprint ?? CURRENT;   // an explicit "All sprints" is saved as '' and kept
load();
