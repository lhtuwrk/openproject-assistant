// data.js — Loads the board: statuses, your work packages, their parents and tasks.

import { fetchChildrenOf, fetchMyBoardWorkPackages, fetchStatuses, fetchWorkPackagesByIds } from '../../shared/api.js';
import { $, STATUS_KEY, STATUS_SET, WANTED_TYPE, esc, isStory, reindex, state } from './core.js';
import { buildFinder, loadFind } from './finder.js';
import { busy, loadTracker, render, skeleton } from './render.js';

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
export async function settingStatuses() {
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
export async function load(afterWrite = false) {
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
