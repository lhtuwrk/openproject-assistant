// finder.js — Find work: the sidebar that lists unassigned stories and bugs of a sprint and their tasks, loaded lazily.

import { fetchMyUserId, fetchSprintStoriesPage, fetchSprintVersions, fetchUnassignedChildren, patchWorkPackage, searchOpenWorkPackages, sprintCalendar } from '../../shared/api.js';
import { todayStr } from '../../shared/me.js';
import { friendly, toast } from './actions.js';
import { $, BACKLOG_URL, WANTED_TYPE, currentSprintName, esc, isStory, prioRank, state, teamOfVersion } from './core.js';
import { load } from './data.js';

// ─── Find work: a sidebar to pick up work in a sprint ──────────────────────────
// Unassigned stories and bugs of the sprint, with their unassigned tasks; or the stories one
// person holds. One request for the sprint's stories, then one more for the tasks under them.
export const fw = { allVersions: [], extra: [], extraQ: '', noLocal: false, scope: '', who: '__none', q: '', stories: [], tasks: new Map(), loaded: false, tasksLoaded: false, error: '', seq: 0, built: false };

export function buildFinder() {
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

export async function loadFind() {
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
