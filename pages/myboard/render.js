// render.js — Draws the board (list or board), the day bar, the right-hand details panel and keeps the selection in sync.

import { calendarHtml } from './calendar.js';
import { DAILY_TARGET, sprintHours, todayStr } from '../../shared/me.js';
import { $, BACKLOG_URL, CHIP_HOURS, COLS, CURRENT, buildGroups, colOf, currentSprintInfo, currentSprintName, daysBetween, esc, findRow, fmtH, isResolved, prioRank, sprintEnd, sprintOf, state, teamOfVersion, visibleGroups } from './core.js';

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
const TRASH = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="pointer-events:none"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.6 9h6.8l.6-9M6.6 6.5v4.5M9.4 6.5v4.5"/></svg>';
const actions = r => `<span class="acts">${r.deletable ? `<button type="button" class="ab del" data-act="del" title="Delete" aria-label="Delete">${TRASH}</button>` : ''}</span>`;
const addRow = head => (state.adding === head.id
  ? `<div class="addrow"><input class="ctrl" id="add-title" placeholder="New task title" value="${esc(state.addText)}" aria-label="New task title" /><button type="button" class="ctrl primary" data-act="add-ok">Add</button><button type="button" class="ctrl" data-act="add-no">Cancel</button></div>`
  : '<button type="button" class="addbtn" data-act="add" title="Add a task to this story">+ Add task</button>');
function renderTracker() {
  const t = state.tracker, box = $('tracker');
  box.hidden = !t;
  if (!t) return;
  const missing = t.missing ? ` · <span style="color:var(--red)">${t.missing} day${t.missing > 1 ? 's' : ''} missing</span>` : '';
  box.innerHTML = `
    <div class="tk">Sprint time log · ${esc(t.name)} <b>${fmtH(t.logged)}</b> / ${fmtH(t.expected)} h so far${missing}<small>${t.weekdays.length * DAILY_TARGET} h target for the sprint</small></div>
    ${calendarHtml(t, DAILY_TARGET)}`;
}

export async function loadTracker() {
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
      if (state.recent.length >= 30) break;
    }
  } catch { /* the strip below keeps working without it */ }
  if (state.loaded) render(); else renderTracker();
}

/** Grey placeholder rows that shimmer while the first request answers. */
export const skeleton = () => [4, 3].map(n => `
  <div class="lg sk"><div class="lh"><i class="sk-b" style="width:${n === 4 ? 38 : 28}%"></i></div>
    ${Array.from({ length: n }, (_, i) => `<div class="lr"><i class="sk-c"></i><i class="sk-b" style="width:${46 + ((i * 17) % 34)}%"></i><i class="sk-b" style="width:48px;margin-left:auto"></i></div>`).join('')}
  </div>`).join('');
export const busy = on => { $('prog').hidden = !on; $('refresh').disabled = on; $('refresh').classList.toggle('spin', on); $('lanes').setAttribute('aria-busy', String(on)); };

const idLink = (r, cls, text) => `<a class="${cls}" href="${BACKLOG_URL}/work_packages/${r.id}" target="_blank" rel="noopener" title="Open detail page">${text}</a>`;
const who = r => (r.assignee ? esc(r.assignee) : 'Unassigned');

export function render() {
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
            <div class="meta">${idLink(t, 'id', `#${t.id}`)}${g.mineIds.has(t.id) ? '' : `<span class="bdg who">${who(t)}</span>`}${badges(t, today, 'list')}${pill(t)}</div>
          </div>`;
  const header = g => (g.head ? `
        <div class="ghead card${g.own ? '' : ' ctx'}${state.selected === g.head.id ? ' sel' : ''}" data-id="${g.head.id}" tabindex="0">
          <div class="t"><span class="type">${esc(g.head.type)}</span>${esc(g.head.title)}${actions({ ...g.head, deletable: false })}</div>
          <div class="meta">${idLink(g.head, 'id', `#${g.head.id}`)}<span>${esc(g.head.project)}</span>${g.own ? '' : `<span class="bdg who" title="Assigned to someone else; shown because your tasks are under it">${who(g.head)}</span>`}${badges(g.head, today, 'list')}${pill(g.head)}</div>
          ${addRow(g.head)}
        </div>` : '<div class="ghead card ctx"><div class="t">Tasks without a story or bug</div></div>');

  const counts = Object.fromEntries(COLS.map(c => [c.key, groups.reduce((n, g) => n + g.tasks.filter(t => colOf(t) === c.key).length, 0)]));
  const initials = n => (n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  const circle = r => `<span class="circ ${colOf(r)}${state.pending.has(r.id) ? ' busy' : ''}" role="img" aria-label="${esc(r.status)}" title="${esc(r.status)}"></span>`;
  const pill = r => `<button type="button" class="stp ${colOf(r)}${state.pending.has(r.id) ? ' busy' : ''}" data-act="status" title="Change status" aria-label="Status ${esc(r.status)}, change">${esc(r.status)} <i>▾</i></button>`;
  const avatar = r => `<button type="button" class="av${r.assignee ? '' : ' none'}" data-act="assign" title="${esc(r.assignee || 'Unassigned')}: change assignee" aria-label="Change assignee">${r.assignee ? esc(initials(r.assignee)) : '+'}</button>`;
  const listRow = (g, t) => `
        <div class="lr${state.pending.has(t.id) ? ' wait' : ''}${state.selected === t.id ? ' sel' : ''}${g.mineIds.has(t.id) ? '' : ' other'}${colOf(t) === 'done' ? ' fin' : ''}" data-id="${t.id}" tabindex="0">
          ${circle(t)}${idLink(t, 'rid', t.id)}<span class="rt">${esc(t.title)}</span>
          <span class="rm">${badges(t, today, 'list')}</span>${pill(t)}
          ${avatar(t)}${actions(t)}
        </div>`;
  const listGroup = g => {
    const done = g.tasks.filter(t => colOf(t) === 'done').length;
    const open = !g.head || !state.fold.has(g.head.id);
    const title = g.head
      ? `${circle(g.head)}<span class="lt">${esc(g.head.title)}</span><span class="cnt">${done}/${g.tasks.length}</span><span class="lm">${idLink(g.head, 'id', `#${g.head.id}`)} · ${esc(g.head.project)}</span>${pill(g.head)}${avatar(g.head)}${actions({ ...g.head, deletable: false })}`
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

  // Only stories and bugs shown on the board now (same sprint, team and project), so an item from
  // another sprint or a task never appears here.
  const onBoard = new Set(visibleGroups(all).map(g => g.head?.id).filter(Boolean));
  const recent = state.recent.filter(r => onBoard.has(r.id)).slice(0, 5);
  const rec = $('recent');
  rec.hidden = !recent.length;
  rec.innerHTML = recent.length
    ? 'Recently worked on ' + recent.map(r => `<button type="button" class="rchip" data-recent="${r.id}" title="Log time on #${r.id}">#${r.id} ${esc(r.title)}</button>`).join('')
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
    <a href="${BACKLOG_URL}/work_packages/${r.id}" target="_blank" rel="noopener">Open detail page ↗</a>
    <div class="meta">${[r.type, r.status, r.assignee || 'Unassigned', r.priority, r.due && `due ${r.due}`, sprintOf(r)].filter(Boolean).map(x => `<span class="bdg">${esc(x)}</span>`).join('')}</div>
    <div class="sec"><b>Log time</b>
      <input class="ctrl" type="date" id="p-date" value="${todayStr()}" max="${todayStr()}" aria-label="Date" />
      <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
      <input class="ctrl" id="p-hours" placeholder="Hours, e.g. 1.5 or 1:30" aria-label="Hours" />
      <input class="ctrl" id="p-note" placeholder="Comment (optional)" aria-label="Comment" />
      <div class="row"><button type="button" class="ctrl primary" id="p-log">Log time</button><span class="hint" id="p-spent">${r.spent != null ? `${fmtH(r.spent)}${r.estimate ? ` of ${fmtH(r.estimate)}` : ''} h so far` : ''}</span></div>
    </div>`;
}

export function syncSelection() {
  document.querySelectorAll('#lanes .sel').forEach(n => n.classList.remove('sel'));
  if (state.selected) document.querySelectorAll(`#lanes [data-id="${state.selected}"]`).forEach(n => n.classList.add('sel'));
  $('layout').classList.toggle('has-panel', !!state.selected);
  if (state.selected && state.panelFor !== state.selected) renderPanel();
}
