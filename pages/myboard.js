// myboard.js — "My board": the signed-in user's tasks in lanes by what to do next
// (Now · Next · Later · Ready to close), a strip of today's numbers, and a side panel
// with status, one-tap time logging and subtasks. Reads the API with the session cookie;
// writes only on an explicit action (log time, status, drag to a lane).

import {
  fetchMyBoardWorkPackages, fetchChildrenOf, fetchWorkPackagesByIds, fetchStatuses, fetchAllowedStatuses, patchWorkPackage,
  fetchChildWorkPackages, fetchAvailableAssignees, fetchEditForm, createWorkPackage, deleteWorkPackage, fetchTaskTypeHref, fetchMyUserId, boardRow, fetchTimeEntryForm, createTimeEntry, sprintCalendar,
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
// The status a column stands for, tried in order against what the task's workflow allows.
const COL_PICK = {
  todo:  [/^new/i, /^(open|to ?do|specified|confirmed|scheduled)/i],
  doing: [/progress/i],
  done:  [/^resolved/i, /^(done|closed)/i],
  rejected: [/^rejected/i],
};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtH = h => String(Math.round(h * 100) / 100);
const dayNum = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const daysBetween = (a, b) => Math.round(dayNum(b) - dayNum(a));

const state = {
  pending: new Set(), loaded: false, view: 'list', fold: new Set(), dragGid: '', rows: [], kids: [], byId: new Map(), parents: new Map(), closed: new Map(), cfg: {}, panelFor: null, seq: 0,
  todayHours: 0, tracker: null, adding: null, addText: '', recent: [], selected: null, search: '', project: '', sprint: '', dragging: null, dirty: false,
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
      if (inSprint(g.head) && (!state.project || g.head.project === state.project)
        && (!q || [g.head, ...g.tasks].some(r => textOf(r).includes(q)))) out.push(g);
    } else {
      const tasks = g.tasks.filter(t => inSprint(t) && (!state.project || t.project === state.project) && (!q || textOf(t).includes(q)));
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
/** Hover buttons, the same on a task, story and bug: start, done, reject, back to New, delete. */
const actions = r => {
  const c = colOf(r), open = !isResolved(r);
  const b = (act, glyph, title, cls = '') => `<button type="button" class="ab${cls}" data-act="${act}" title="${title}" aria-label="${title}">${glyph}</button>`;
  return `<span class="acts">${c === 'todo' ? b('start', '▶', 'Start (in progress)') : ''}${open ? b('done', '✓', 'Move to done') + b('reject', '⊘', 'Reject') : ''}${c !== 'todo' ? b('reset', '↺', 'Back to New') : ''}${r.deletable ? b('del', '✕', 'Delete', ' del') : ''}</span>`;
};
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
  const circle = r => `<button type="button" class="circ ${colOf(r)}${state.pending.has(r.id) ? ' busy' : ''}" data-act="status" title="${esc(r.status)}. Click to change status" aria-label="Status ${esc(r.status)}, change"></button>`;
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
let panelSeq = 0;
async function renderPanel() {
  const r = findRow(state.selected);
  if (!r) { state.selected = null; state.panelFor = null; $('layout').classList.remove('has-panel'); return; }
  const seq = ++panelSeq;
  state.panelFor = r.id;
  const panel = $('panel');
  panel.innerHTML = `
    <div class="row"><b>#${r.id}</b><span class="hint">${esc(r.project)}</span><button type="button" class="x" id="p-close" aria-label="Close details">✕</button></div>
    <h2>${esc(r.title)}</h2>
    <div class="row"><select class="ctrl" id="p-status" aria-label="Status"><option>${esc(r.status)}</option></select>
      <button type="button" class="ctrl" id="p-resolve" ${isResolved(r) ? 'hidden' : ''}>Done</button></div>
    <div class="row"><select class="ctrl" id="p-assignee" aria-label="Assignee"><option>${esc(r.assignee || 'Unassigned')}</option></select>
      <button type="button" class="ctrl" id="p-me">Assign to me</button></div>
    <div class="sec"><b>Log time</b>
      <input class="ctrl" type="date" id="p-date" value="${todayStr()}" max="${todayStr()}" aria-label="Date" />
      <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
      <input class="ctrl" id="p-hours" placeholder="Hours, e.g. 1.5 or 1:30" aria-label="Hours" />
      <input class="ctrl" id="p-note" placeholder="Comment (optional)" aria-label="Comment" />
      <div class="row"><button type="button" class="ctrl primary" id="p-log">Log time</button><span class="hint" id="p-spent">${r.spent != null ? `${fmtH(r.spent)}${r.estimate ? ` of ${fmtH(r.estimate)}` : ''} h so far` : ''}</span></div>
    </div>
    <div class="sec"><b>Subtasks</b><div id="p-kids" class="hint">Loading…</div></div>
    <a href="${BACKLOG_URL}/work_packages/${r.id}" target="_blank" rel="noopener">Open in OpenProject ↗</a>`;

  fetchAllowedStatuses(r.id).then(list => {
    if (seq !== panelSeq) return;
    const s = $('p-status');
    s.innerHTML = [{ href: '', name: r.status }, ...list.filter(v => v.name !== r.status)]
      .map(v => `<option value="${esc(v.href)}"${v.name === r.status ? ' selected' : ''}>${esc(v.name)}</option>`).join('');
    s.dataset.ready = '1';
  }).catch(() => {});
  fetchAvailableAssignees(r.projectId).then(users => {
    if (seq !== panelSeq) return;
    const s = $('p-assignee');
    const cur = r.assigneeId ? users.find(u => u.href.endsWith(`/${r.assigneeId}`)) : null;
    s.innerHTML = `<option value="__none"${cur ? '' : ' selected'}>${esc(cur ? 'Unassigned' : (r.assignee || 'Unassigned'))}</option>`
      + users.map(u => `<option value="${esc(u.href)}"${cur?.href === u.href ? ' selected' : ''}>${esc(u.name)}</option>`).join('');
    s.dataset.ready = '1';
  }).catch(e => { if (seq === panelSeq) $('p-assignee').title = `Could not load assignees: ${e.message}`; });
  fetchChildWorkPackages(r.id).then(kids => {
    if (seq !== panelSeq) return;
    const done = kids.filter(k => state.closed.get(k._links?.status?.title) || /^resolved/i.test(k._links?.status?.title ?? '')).length;
    $('p-kids').innerHTML = kids.length
      ? `${done} / ${kids.length} done<br>` + kids.slice(0, 8).map(k => `· ${esc(k.subject)} <span class="hint">(${esc(k._links?.status?.title ?? '')})</span>`).join('<br>')
      : 'None.';
  }).catch(() => { if (seq === panelSeq) $('p-kids').textContent = ''; });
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

async function logTime(id, hours, comment, spentOn = todayStr()) {
  const form = await fetchTimeEntryForm(id, spentOn);
  await createTimeEntry({ wpId: id, spentOn, hours, linkKey: form.linkKey, activityHref: form.defaultHref ?? form.activities[0]?.href, comment });
  const r = findRow(id);
  if (r) r.spent = (r.spent ?? 0) + hours;
  if (spentOn === todayStr()) state.todayHours += hours;
  if ($('p-hours')) { $('p-hours').value = ''; $('p-note').value = ''; }
  if ($('p-spent') && r) $('p-spent').textContent = `${fmtH(r.spent)}${r.estimate ? ` of ${fmtH(r.estimate)}` : ''} h so far`;
  const lg = $('p-log'); if (lg) lg.disabled = false;
  if (!state.recent.some(x => x.id === id) && r) state.recent = [{ id, title: r.title }, ...state.recent].slice(0, 5);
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
    const list = await fetchAllowedStatuses(id);
    let target = null;
    for (const re of COL_PICK[col]) { target = list.find(v => re.test(v.name)); if (target) break; }
    if (!target) throw new Error(`"${label}" is not a next step from ${before}. Allowed: ${list.map(v => v.name).join(', ') || 'none'}.`);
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

const resolveWp = id => moveTo(id, 'done');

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
  const cand = [...state.byId.values()].filter(r => isStory(r) && !isClosed(r));   // stories and bugs only, no tasks
  const rank = new Map(state.recent.map((r, i) => [r.id, i]));
  cand.sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99) || a.project.localeCompare(b.project) || a.title.localeCompare(b.title));
  let chosen = null;
  const el = openPop(anchor, `
    <div class="ptitle">Log time · ${esc(date)}</div>
    <input class="ctrl psearch" placeholder="Search a story or bug" aria-label="Search" />
    <div class="plist"></div>
    <div class="pform" hidden>
      <div class="chosen"></div>
      <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
      <input class="ctrl" id="d-hours" placeholder="Hours, e.g. 1.5 or 1:30" aria-label="Hours" />
      <input class="ctrl" id="d-note" placeholder="Comment (optional)" aria-label="Comment" />
      <div class="row"><button type="button" class="ctrl primary" id="d-log">Log time</button><button type="button" class="ctrl" id="d-back">Back</button></div>
    </div>`);
  const paint = () => {
    const q = el.querySelector('.psearch').value.trim().toLowerCase();
    const list = cand.filter(r => !q || `${r.id} ${r.title}`.toLowerCase().includes(q)).slice(0, 40);
    el.querySelector('.plist').innerHTML = list.length
      ? list.map(r => `<button type="button" class="pi" data-id="${r.id}"><span class="type">${esc(r.type)}</span>${esc(r.title)} <span class="hint">#${r.id}${rank.has(r.id) ? ' · recent' : ''}</span></button>`).join('')
      : '<div class="hint">Nothing matches.</div>';
  };
  paint();
  el.querySelector('.psearch').addEventListener('input', paint);
  el.querySelector('.psearch').focus();
  el.addEventListener('click', async e => {
    const pi = e.target.closest('.pi');
    if (pi) {
      chosen = findRow(pi.dataset.id);
      el.querySelector('.chosen').innerHTML = `<span class="type">${esc(chosen.type)}</span>${esc(chosen.title)} <span class="hint">#${chosen.id}</span>`;
      el.querySelector('.pform').hidden = false;
      el.querySelector('.plist').hidden = true; el.querySelector('.psearch').hidden = true;
      $('d-hours').focus();
      return;
    }
    if (e.target.dataset.h) { $('d-hours').value = e.target.dataset.h; $('d-hours').focus(); return; }
    if (e.target.id === 'd-back') { el.querySelector('.pform').hidden = true; el.querySelector('.plist').hidden = false; el.querySelector('.psearch').hidden = false; return; }
    if (e.target.id === 'd-log') {
      const h = parseHours($('d-hours').value);
      if (!h) { toast('Enter hours, like 0.5 or 1:30', true); return; }
      e.target.disabled = true;
      try { const note = $('d-note').value.trim(); await logTime(chosen.id, h, note, date); closePop(); }
      catch (err) { toast(`Could not log time: ${friendly(err)}`, true, chosen.id); e.target.disabled = false; }
    }
  });
  el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'd-hours') $('d-log').click(); });
}

async function setStatus(id, href, name = '') {
  const extra = resolving({ name }) ? await fixedForResolve(findRow(id)) : {};
  if (!extra) { state.panelFor = null; renderPanel(); return; }   // cancelled: put the old status back
  await patchWorkPackage(id, { ...extra, _links: { status: { href } } });
  await load(true);
  toast(`#${id} updated`);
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
        const list = await fetchAllowedStatuses(id);
        return [{ value: '', label: r.status, on: true }, ...list.filter(v => v.name !== r.status).map(v => ({ value: v.href, label: v.name, href: v.href, name: v.name }))];
      }, async it => {
        if (!it.href) return;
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
    if (act === 'reset') {
      try { await moveTo(id, 'todo'); } catch (err) { toast(`Could not reopen #${id}: ${friendly(err)}`, true, id); }
      return;
    }
    if (act === 'start') {
      try { await moveTo(id, 'doing'); } catch (err) { toast(`Could not start #${id}: ${friendly(err)}`, true, id); }
      return;
    }
    if (act === 'reject') {
      btn.disabled = true;
      try { await moveTo(id, 'rejected'); } catch (err) { btn.disabled = false; toast(`Could not reject #${id}: ${friendly(err)}`, true, id); }
      return;
    }
    if (act === 'fold') { const k = btn.closest('[data-id]').dataset.id; state.fold.has(k) ? state.fold.delete(k) : state.fold.add(k); render(); return; }
    if (act === 'cycle') {
      const r = findRow(id);
      if (r) try { await moveTo(id, { todo: 'doing', doing: 'done', done: 'todo' }[colOf(r)]); } catch (err) { toast(`Could not move #${id}: ${friendly(err)}`, true, id); }
      return;
    }
    if (act === 'done') { btn.disabled = true; try { await resolveWp(id); } catch (err) { btn.disabled = false; toast(`Could not move #${id} to done: ${friendly(err)}`, true, id); } }
    else if (act === 'del') await removeWp(id);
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
$('lanes').addEventListener('contextmenu', e => {
  const c = e.target.closest('.circ');
  if (!c) return;
  e.preventDefault();
  const orig = c.dataset.act;
  c.dataset.act = 'status'; c.click(); c.dataset.act = orig;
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
  if (t.id === 'p-me') {
    t.disabled = true;
    try { const me = await fetchMyUserId(); await assignTo(id, `/api/v3/users/${me}`); }
    catch (err) { toast(`Could not assign #${id}: ${friendly(err)}`, true, id); t.disabled = false; }
    return;
  }
  if (t.id === 'p-resolve') {
    t.disabled = true;
    try { await resolveWp(id); } catch (err) { toast(`Could not resolve #${id}: ${friendly(err)}`, true, id); t.disabled = false; }
  }
});
$('panel').addEventListener('change', async e => {
  if (e.target.id === 'p-assignee') {
    try { await assignTo(state.selected, e.target.value); }
    catch (err) { toast(`Could not assign #${state.selected}: ${friendly(err)}`, true, state.selected); state.panelFor = null; renderPanel(); }
    return;
  }
  if (e.target.id !== 'p-status' || !e.target.value) return;
  try { await setStatus(state.selected, e.target.value, e.target.selectedOptions[0]?.text ?? ''); }
  catch (err) { toast(`Could not change the status: ${err.message}`, true); renderPanel(); }
});
$('panel').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'p-hours') $('p-log').click(); });

$('q').addEventListener('input', e => { state.search = e.target.value; render(); });
$('lanes').addEventListener('click', e => {
  if (e.target.id !== 'clear-filters') return;
  state.sprint = ''; state.project = ''; state.search = '';
  $('q').value = ''; $('proj').value = ''; $('sprint').value = '';
  state.cfg = { ...state.cfg, sprint: '' }; chrome.storage.local.set({ [CFG_KEY]: state.cfg });
  render();
});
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
  else if (e.key === 'r' && state.selected) $('p-resolve')?.click();
});

const stored = (await chrome.storage.local.get(CFG_KEY))[CFG_KEY];
state.cfg = { ...stored };
state.view = state.cfg.view === 'board' ? 'board' : 'list';
state.sprint = state.cfg.sprint ?? CURRENT;   // an explicit "All sprints" is saved as '' and kept
load();
