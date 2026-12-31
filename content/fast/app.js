// app.js — the fast pages of the Jira style and of OpenProject's own look: OpenProject's work-package list, split view and full story
// page, drawn from its API with its own class names, so that its style sheets, jira-skin.js, content.js,
// bulk-select.js and pinned-backlog.js work on them as on the original. See boot.js for how it gets here.
//
//   shell.js   the bar on top, the side menu, pop-up menus     list.js    the table
//   fields.js  values and their editors                        story.js   a story beside the list or alone
//
// Every write is announced by progress-hook.js ('wp-updated'), ours by us; both end in changed(), which
// reads the work package again and puts it on the page.

import { $, get, send, sendStatus, jira, idOf, toast, loadConfig, once } from './kit.js';
import { loadSchema, edit, editorOf, editing, stopEditing, warm } from './fields.js';
import { buildShell, wireShell, loadViews, countUnread, showMenu, closeMenu, menuOpen, shell, listBase } from './shell.js';
import { loadList, pageHtml, paintToolbar, paintTable, propsOf, setPerPage, list, rowOf, missingAncestors, sortable, groupable } from './list.js';
import { story } from './story.js';

const original = globalThis.blmFastOriginal, isOurs = globalThis.__blmFastRoute;

// ─── Where we are ─────────────────────────────────────────────────────────────

function parse(href) {
  const u = new URL(href, location.origin), m = /^(?:\/projects\/([^/]+))?\/work_packages(?:\/(details\/)?(\d+)(?:\/([a-z]+))?)?\/?$/.exec(u.pathname);
  let props = null;
  try { props = JSON.parse(u.searchParams.get('query_props')); } catch { /* not ours to read: boot.js has let it through only when it is */ }
  return { project: m[1] ? decodeURIComponent(m[1]) : null, wp: m[3] ?? null, full: !!m[3] && !m[2], tab: m[4] ?? (m[2] ? 'overview' : 'activity'), query: u.searchParams.get('query_id') || null, props, search: u.search };
}
let at = parse(location.href);
const base = () => `${at.project ? `/projects/${encodeURIComponent(at.project)}` : ''}/work_packages`;
/** An address of ours. how: 'full' (the story alone), 'split' (beside the list), default: as it is now, or beside the list. */
export function url(id, how = at.full ? 'full' : 'split', tab = null) {
  if (!id) return `${base()}${at.search}`;
  return how === 'full' ? `${base()}/${id}/${!tab || tab === 'overview' ? 'activity' : tab}${at.search}` : `${base()}/details/${id}/${tab ?? 'overview'}${at.search}`;
}

// ─── State ────────────────────────────────────────────────────────────────────

export const wps = new Map();   // id -> work package
let view = null, shown = '';    // the list, and the address it was read for
const folded = new Set(), shut = new Set(), picked = new Set();
const key = () => `${at.project}|${at.search}`;

const tableOptions = () => ({ wps, folded, shut, picked, url });
const paintList = () => { if (view && list()) { paintToolbar(view, { open: !!at.wp && !at.full, canCreate: view.canCreate }); paintTable(view, tableOptions()); } };

let reading = null;
/** Reads the list the address names and shows it. `quiet`: what is on screen stays until the answer is in. */
async function load({ quiet = false } = {}) {
  reading?.abort();
  const mine = reading = new AbortController(), want = key(), box = $('.work-packages-partitioned-page--content-left', list());
  if (!quiet) box?.insertAdjacentHTML('beforeend', '<div class="loading-indicator--background"><div class="loading-indicator"><div class="block-1"></div><div class="block-2"></div><div class="block-3"></div><div class="block-4"></div><div class="block-5"></div></div></div>');
  try {
    const got = await loadList(at, mine.signal);
    if (!got.view.plain) { original(); return; }   // a saved Gantt chart or board of cards
    for (const w of got.rows) wps.set(String(w.id), w);
    const more = missingAncestors(got.view, wps);
    if (more.length) {
      const d = await get(`/api/v3/work_packages?pageSize=${more.length}&filters=${encodeURIComponent(JSON.stringify([{ id: { operator: '=', values: more } }]))}`, mine.signal).catch(() => null);
      for (const w of d?._embedded?.elements ?? []) { wps.set(String(w.id), w); await loadSchema(w).catch(() => {}); }
    }
    if (mine.signal.aborted || want !== key()) return;
    view = got.view; shown = want;
    if (!at.full) document.title = `${view.name}${shell.project ? ` | ${shell.project.name}` : ''} | OpenProject`;
    paintList();
  } catch (e) {
    if (mine.signal.aborted) return;
    if (e.status === 401 || e.status === 404) { original(); return; }
    toast(`The list couldn't be loaded: ${e.message}`, 'error');
  } finally { box?.querySelector('.loading-indicator--background')?.remove(); }
}

/** A work package was written, here or by one of our other scripts: read again, with its parent. */
const waiting = new Map();
export async function changed(id, { reload = true } = {}) {
  id = String(id);
  const parent = idOf(wps.get(id)?._links.parent?.href);
  const ask = [id, parent].filter(Boolean), mine = {};
  for (const x of ask) waiting.set(x, mine);
  const got = await Promise.all(ask.map(x => get(`/api/v3/work_packages/${x}`).catch(() => null)));
  await Promise.all(got.filter(Boolean).map(w => loadSchema(w).catch(() => {})));
  ask.forEach((x, i) => { if (got[i] && waiting.get(x) === mine) { waiting.delete(x); show(got[i]); } });
  if (reload) later();
}
/** The new values on the page. */
export function show(wp) {
  const id = String(wp.id);
  wps.set(id, wp);
  if (editing()) return;   // painted once that is over
  if (view && rowOf(id)) paintTable(view, tableOptions());
  story.repaint(id);
}
let again = 0;
/** Order, groups and sums are the server's to say: the list is read again a moment after the last write. */
function later() { clearTimeout(again); again = setTimeout(() => { if (view && !editing()) load({ quiet: true }); else if (view) later(); }, 500); }

const lines = new Map();   // id -> its last write, so two quick changes to one story don't race on its lockVersion
/** Shows new values at once, writes them, and puts the old ones back if OpenProject refuses. */
export function write(id, to) {
  id = String(id);
  const wp = () => wps.get(id), { _links: links = {}, ...props } = to, was = wp();
  show({ ...was, ...props, _links: { ...was._links, ...links } });
  const bare = l => Array.isArray(l) ? l.map(bare) : { href: l.href ?? null };
  const run = async () => {
    try {
      const path = `/api/v3/work_packages/${id}`;
      if (links.status) { await sendStatus(id, links.status.href); const now = await get(path); await loadSchema(now).catch(() => {}); show(now); changed(id); return; }
      const { lockVersion } = await get(path);   // someone else may have changed another field meanwhile
      const saved = await send('PATCH', path, { lockVersion, ...props, ...(Object.keys(links).length ? { _links: Object.fromEntries(Object.entries(links).map(([k, l]) => [k, bare(l)])) } : {}) });
      await loadSchema(saved).catch(() => {});
      show(saved);
      const parent = idOf(saved._links.parent?.href);
      if (parent && (wps.has(parent))) changed(parent, { reload: false });
      later();
    } catch (e) { show(was); changed(id, { reload: false }); toast(e.message, 'error'); throw e; }
  };
  const p = (lines.get(id) ?? Promise.resolve()).catch(() => {}).then(run);
  lines.set(id, p);
  p.catch(() => {});
  return p;
}
addEventListener('message', e => {
  if (e.source !== window || e.data?.source !== 'blm-progress-hook') return;
  if (e.data.type === 'wp-updated') changed(e.data.id);
});

// ─── Going places ─────────────────────────────────────────────────────────────

/** Shows an address of ours without loading a page. */
export function go(href, { replace = false } = {}) {
  const u = new URL(href, location.origin);
  if (!isOurs(u)) { location.assign(u.href); return; }
  if (u.href === location.href) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', u.href);
  arrive();
}
function arrive() {
  const was = at;
  at = parse(location.href);
  if (at.project !== was.project) { location.reload(); return; }   // another project's menus
  stopEditing(); closeMenu();
  draw();
}
addEventListener('popstate', () => { if (isOurs(new URL(location.href))) arrive(); else location.reload(); });

const ROUTES = ['router--work-packages-partitioned-split-view', 'router--work-packages-partitioned-split-view-details', 'router--work-packages-full-view'];
function draw() {
  const content = $('#content');
  const mine = at.full ? [ROUTES[2]] : at.wp ? ROUTES.slice(0, 2) : [ROUTES[0]];
  for (const r of ROUTES) document.body.classList.toggle(r, mine.includes(r));   // only what changes: a class of <body> restyles everything in it
  if (at.full) {
    list()?.closest('openproject-base').setAttribute('hidden', '');   // kept, for the way back
    story.full(content, at.wp, at.tab);
    return;
  }
  story.leaveFull();
  let page = list()?.closest('openproject-base');
  if (!page) {
    const old = content.querySelector('openproject-base');
    const t = document.createElement('template');
    t.innerHTML = pageHtml;
    page = t.content.firstElementChild;
    if (old) old.replaceWith(page); else content.append(page);
    wireList(page);
  }
  page.removeAttribute('hidden');
  list().classList.toggle('-split', !!at.wp);
  list().classList.toggle('-left-only', !at.wp);
  if (at.wp) { picked.clear(); picked.add(at.wp); }
  story.split($('.work-packages-partitioned-page--content-right', list()), at.wp, at.tab);
  if (shown !== key()) load(); else { paintList(); if (view) document.title = `${view.name}${shell.project ? ` | ${shell.project.name}` : ''} | OpenProject`; }
}
/** From a story alone back to where the reader came from: its list, with the story beside it. */
export const back = () => { if (view) go(url(at.wp, 'split', 'overview')); else go(`${listBase()}${at.search}`); };

/** The list with one thing about it changed, under its own address like OpenProject's. */
function change(part, keepPage = false) {
  const p = { ...propsOf(view), ...part }, q = new URLSearchParams();
  if (at.query) q.set('query_id', at.query);
  if (keepPage && view.page > 1) p.pa = view.page;
  q.set('query_props', JSON.stringify(p));
  go(`${location.pathname}?${q}`);
}
function toPage(n, size) {
  const q = new URLSearchParams(at.search), p = at.props ? { ...at.props } : {};
  delete p.pp;
  p.pa = n;
  if (size) p.pp = size;
  q.set('query_props', JSON.stringify(at.props ? p : { ...propsOf(view), ...p }));
  $('.work-package-table--container', list()).scrollTop = 0;
  go(`${location.pathname}?${q}`);
}

// ─── The list, used ───────────────────────────────────────────────────────────

const idAt = t => t.closest?.('tr[data-work-package-id]')?.dataset.workPackageId;
let anchor = null;   // the row a Shift+click counts from
function pick(id, e) {
  const ids = [...document.querySelectorAll('#blm-fast-list .results-tbody > tr[data-work-package-id]')].filter(r => r.offsetHeight).map(r => r.dataset.workPackageId);
  if (e.shiftKey && anchor) { const [a, b] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y); picked.clear(); ids.slice(Math.max(a, 0), b + 1).forEach(x => picked.add(x)); }
  else if (e.ctrlKey || e.metaKey) { if (!picked.delete(id)) picked.add(id); anchor = id; }
  else { picked.clear(); picked.add(id); anchor = id; }
  for (const x of ids) rowOf(x)?.classList.toggle('-checked', picked.has(x));
}

function columnMenu(th) {
  const c = th.dataset.column, i = view.columns.findIndex(x => x.id === c), ids = view.columns.map(x => x.id);
  const sort = d => change({ t: [[c, d], ...view.sort.filter(([k]) => k !== c)].slice(0, 3).map(s => s.join(':')).join() });
  const swap = d => { [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; change({ c: ids }, true); };
  showMenu([
    sortable(c) && { text: 'Sort descending', icon: 'icon-sort-descending', run: () => sort('desc') },
    sortable(c) && { text: 'Sort ascending', icon: 'icon-sort-ascending', run: () => sort('asc') },
    groupable(c) && view.groupBy !== c && { text: 'Group by', icon: 'icon-group-by', run: () => change({ g: c, hi: false }) },
    i > 0 && { text: 'Move column left', icon: 'icon-column-left', run: () => swap(-1) },
    i < ids.length - 1 && { text: 'Move column right', icon: 'icon-column-right', run: () => swap(1) },
    { text: 'Hide column', icon: 'icon-delete', run: () => change({ c: ids.filter(x => x !== c) }, true) },
    { text: 'Insert columns', icon: 'icon-columns', run: () => original('.wp-table--columns-selection') },
  ], { id: 'column-context-menu', under: $('.generic-table--sort-header-outer', th) });
}

/** What can be done with a work package, as its context menu and the story's More button show it. */
export function wpMenu(id, where, inList = true) {
  const wp = wps.get(id), l = wp?._links ?? {}, many = inList && picked.has(id) && picked.size > 1, ids = [...picked].map(x => `ids[]=${x}`).join('&'), from = encodeURIComponent(location.pathname + location.search);
  const del = () => {   // OpenProject's own page asks, with everything that goes with it
    location.assign(`/work_packages/bulk?${ids}`);
  };
  showMenu(many ? [
    { text: 'Open details view', icon: 'icon-view-split', cls: 'detailsViewMenuItem', href: url(id, 'split') },
    { text: 'Open fullscreen view', icon: 'icon-view-fullscreen', cls: 'openFullScreenView', href: url(id, 'full') },
    { text: 'Bulk edit', icon: 'icon-edit', href: `/work_packages/bulk/edit?${ids}&back_url=${from}` },
    { text: 'Bulk change of project', icon: 'icon-move', href: `/work_packages/move/new?${ids}&back_url=${from}` },
    { text: 'Bulk copy', icon: 'icon-copy', href: `/work_packages/move/new?copy=true&${ids}&back_url=${from}` },
    { text: 'Bulk delete', icon: 'icon-delete', run: () => original(null) },
  ] : [
    inList && { text: 'Open details view', icon: 'icon-view-split', cls: 'detailsViewMenuItem', href: url(id, 'split') },
    inList && { text: 'Open fullscreen view', icon: 'icon-view-fullscreen', cls: 'openFullScreenView', href: url(id, 'full') },
    l.logTime && { text: 'Log time', icon: 'icon-log_time', run: () => story.logTime(id) },
    l.logCosts && { text: 'Log unit costs', icon: 'icon-projects', href: l.logCosts.href },
    l.move && { text: 'Change project', icon: 'icon-move', href: l.move.href },
    l.copy && { text: 'Copy', icon: 'icon-copy', href: `${base()}/${id}/copy` },
    l.copy && { text: 'Copy to other project', icon: 'icon-project-types', href: `/work_packages/move/new?copy=true&ids[]=${id}` },
    l.delete && { text: 'Delete', icon: 'icon-delete', run: () => story.remove(id) },
    l.pdf && { text: 'Download PDF', icon: 'icon-export-pdf', href: l.pdf.href },
    l.atom && { text: 'Download Atom', icon: 'icon-export-atom', href: l.atom.href },
    inList && l.addChild && { text: 'Create new child', icon: 'icon-relation-new-child', href: `${base()}/new?parent_id=${id}` },
  ], { id: 'work-package-context-menu', ...where });
}

async function createMenu(button) {
  const p = shell.project;
  if (!p) { location.assign('/work_packages/new'); return; }
  const types = await once(`/api/v3/projects/${p.id}/types`).then(d => d._embedded.elements, () => []);
  showMenu(types.map(t => ({ text: t.name, cls: `__hl_inline_type_${t.id}`, href: `${base()}/new?type=${t.id}` })), { id: 'types-context-menu', under: button });
}

function wireList(page) {
  const table = $('.work-package-table', page);
  page.addEventListener('click', e => {
    const t = e.target, hit = s => t.closest(s);
    let b;
    if (hit('.work-packages--details')) return;   // story.js
    if ((b = hit('[data-original]'))) { e.preventDefault(); original(b.dataset.original); return; }
    if ((b = hit('[data-page]'))) { toPage(Number(b.dataset.page)); return; }
    if ((b = hit('[data-per]'))) { setPerPage(Number(b.dataset.per)); toPage(1, Number(b.dataset.per)); return; }
    if (hit('#work-packages-details-view-button')) { if (at.wp) go(url(null)); else { const id = [...picked][0] ?? view?.ids[0]; if (id) go(url(id, 'split')); } return; }
    if (hit('#work-packages-zen-mode-toggle-button')) { document.body.classList.toggle('zen-mode'); (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}); return; }
    if ((b = hit('#wp-fold-toggle-button'))) { showMenu([{ text: 'Collapse all', icon: 'icon-minus2', run: () => { view.groups.forEach(g => folded.add(g.key)); paintList(); } }, { text: 'Expand all', icon: 'icon-plus', off: !folded.size, run: () => { folded.clear(); paintList(); } }], { id: 'wp-group-fold-context-menu', under: b }); return; }
    if ((b = hit('#work-packages-settings-button'))) { moreMenu(b); return; }
    if ((b = hit('.add-work-package'))) { createMenu(b); return; }
    if (hit('.hierarchy-header--icon')) { e.preventDefault(); e.stopPropagation(); change({ hi: !view.tree, g: '' }); return; }
    if ((b = hit('thead tr:first-child th[data-column]'))) { e.preventDefault(); columnMenu(b); return; }
    if ((b = hit('.wp-table--group-header .expander'))) { const g = b.closest('tr').dataset.groupIdentifier; if (!folded.delete(g)) folded.add(g); paintTable(view, tableOptions()); return; }
    if ((b = hit('.wp-table--hierarchy-indicator'))) { e.preventDefault(); const id = idAt(b); if (!shut.delete(id)) shut.add(id); paintTable(view, tableOptions()); return; }
    if ((b = hit('.wp-table-context-menu-link'))) { e.preventDefault(); wpMenu(idAt(b), { under: b, right: true }); return; }
    if ((b = hit('[data-log]'))) { e.preventDefault(); story.logTime(idAt(b)); return; }
  });
  table.addEventListener('click', e => {
    const id = idAt(e.target);
    if (!id || e.target.closest('a, .inline-edit--active-field')) return;
    const f = e.target.closest('.inline-edit--display-field.-editable');
    const edits = f && !e.ctrlKey && !e.metaKey && !e.shiftKey && f.dataset.fieldName !== 'subject';
    if (!edits || (f !== e.target && !jira())) pick(id, e);   // a click on a part of a value, such as a name, chooses the row too: as OpenProject has it
    if (edits) startEdit(f, id);
  });
  table.addEventListener('dblclick', e => { const id = idAt(e.target); if (id && !e.target.closest('a, .inline-edit--display-field.-editable, .inline-edit--active-field')) go(url(id, 'full')); });
  table.addEventListener('contextmenu', e => {
    const id = idAt(e.target);
    if (!id || e.target.closest('input, a[href^="http"]')) return;
    e.preventDefault();
    if (!picked.has(id)) pick(id, {});
    wpMenu(id, { x: e.clientX, y: e.clientY });
  });
  table.addEventListener('mousedown', e => { if (e.shiftKey && idAt(e.target)) e.preventDefault(); });   // no text selection between two rows
  table.addEventListener('pointerover', e => { const f = e.target.closest?.('.inline-edit--display-field.-editable'), id = f && idAt(f); if (id && wps.has(id) && editorOf(wps.get(id), f.dataset.fieldName) === 'pick') warm(wps.get(id)); }, { passive: true });
  const title = () => $('.editable-toolbar-title--input', page);
  page.addEventListener('click', e => { if (e.target === title() && !view.id) original('.editable-toolbar-title--input'); });   // a name for a view that isn't saved yet saves it
  page.addEventListener('keydown', e => {
    if (e.target === title() && e.key === 'Enter' && view.id) { e.preventDefault(); rename(e.target.value.trim()); e.target.blur(); }
    if (e.target === title() && e.key === 'Escape') { e.target.value = view.name; e.target.blur(); }
  });
}
async function rename(name) {
  if (!name || name === view.name) return;
  try { await send('PATCH', `/api/v3/queries/${view.id}`, { name }); view.name = name; paintList(); loadViews(); toast('Successful update.'); } catch (e) { toast(e.message, 'error'); }
}
function moreMenu(b) {
  const o = (text, icon_) => ({ text, icon: icon_, run: () => original(`#work-packages-settings-button`) });
  showMenu([
    { text: 'Configure view', icon: 'icon-settings', run: () => original('.wp-table--columns-selection') },
    { text: 'Insert columns', icon: 'icon-columns', run: () => original('.wp-table--columns-selection') },
    { text: 'Sort by', icon: 'icon-sort-by', run: () => original('.wp-table--columns-selection') },
    { text: 'Group by', icon: 'icon-group-by', run: () => original('.wp-table--columns-selection') },
    view.id && { text: 'Rename view', icon: 'icon-edit', run: () => $('.editable-toolbar-title--input', list()).focus() },
    view.id && o('Save', 'icon-save'),
    o('Save as', 'icon-save'),
    view.id && o('Delete', 'icon-delete'),
    o('Export', 'icon-export'),
    view.id && o('Visibility settings', 'icon-watched'),
    view.customFields && { text: 'Custom fields', icon: 'icon-custom-fields', href: view.customFields },
  ], { id: 'settingsDropdown', under: b, right: true });
}

/** Opens the editor of a display field, in the list or in a story. */
export function startEdit(span, id) {
  const wp = wps.get(id), name = span.dataset.fieldName;
  if (!wp || (jira() && /^(status|assignee|responsible)$/.test(name))) return;   // jira-skin.js opens its picker for these
  if (!editorOf(wp, name)) { if (span.classList.contains('-editable')) original(null); return; }
  edit(span, wp, to => write(id, to).catch(() => {}));
}

// ─── Everywhere ───────────────────────────────────────────────────────────────

document.addEventListener('click', e => {
  if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href]');
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  const raw = a.getAttribute('href');
  if (raw === '#' || raw === '') { e.preventDefault(); return; }
  if (raw.startsWith('#')) return;
  const u = new URL(a.href);
  if (u.origin !== location.origin || !isOurs(u)) return;
  e.preventDefault();
  const to = parse(u.href);
  // A number in the list opens the story alone; elsewhere a story of another project keeps this project's page.
  if (to.wp && !to.project && at.project) go(url(to.wp, a.closest('.work-packages--details') ? 'split' : 'full', to.full && to.tab === 'activity' ? null : to.tab)); else go(u.href);
});
// The column under the pointer is shaded while its head is pointed at.
document.addEventListener('pointerover', e => {
  const th = e.target.closest?.('.work-package-table thead th'), col = th && th.closest('table').querySelectorAll('colgroup > col')[th.cellIndex], was = document.querySelector('.work-package-table col.hover');
  if (was !== (col ?? null)) { was?.classList.remove('hover'); col?.classList.add('hover'); }
});
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable="true"], dialog')) return;
  const id = idAt(document.activeElement ?? document.body) ?? [...picked][0];
  if (!list() || at.full) return;
  const d = { ArrowDown: 1, ArrowUp: -1, j: 1, k: -1 }[e.key];
  if (d && document.activeElement?.closest?.('.work-package-table')) {
    const rows = [...document.querySelectorAll('#blm-fast-list .results-tbody > tr[data-work-package-id]')].filter(r => r.offsetHeight), n = rows[rows.findIndex(r => r.dataset.workPackageId === id) + d];
    if (n) { e.preventDefault(); pick(n.dataset.workPackageId, e.shiftKey ? { shiftKey: true } : {}); n.focus({ preventScroll: true }); n.scrollIntoView({ block: 'nearest' }); if (at.wp) go(url(n.dataset.workPackageId, 'split', at.tab), { replace: true }); }
  } else if (e.key === 'Enter' && document.activeElement?.matches?.('tr[data-work-package-id]')) go(url(id, 'split'));
  else if ((e.key === 'Enter' || e.key === ' ') && document.activeElement?.matches?.('.inline-edit--display-field.-editable')) { e.preventDefault(); document.activeElement.click(); }
  else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) { /* the browser's own */ }
});
document.addEventListener('keydown', e => {   // Ctrl+D empties the selection, as in OpenProject (bulk-select.js counts on it)
  if ((e.ctrlKey || e.metaKey) && e.key === 'd' && picked.size) { e.preventDefault(); picked.clear(); document.querySelectorAll('#blm-fast-list tr.-checked').forEach(r => r.classList.remove('-checked')); }
});

const context = { wps, go, url, back, write, changed, show, startEdit, wpMenu, createMenu, original, load: () => view && load({ quiet: true }), get at() { return at; }, get view() { return view; } };
story.init(context);

const ready = loadConfig();   // page sizes and date formats decide what is shown
await buildShell();
document.body.classList.add('router--work-packages-base');
wireShell();
await ready;
draw();
loadViews();
countUnread();
