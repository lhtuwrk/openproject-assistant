// list.js — the work-package table of the fast pages (see boot.js): what the address asks for, the
// query behind it, and its rows, groups, sums and pages in OpenProject's own markup.

import { esc, clean, idOf, icon, get, cfg, put, hours, hoursText, $ } from './kit.js';
import { field, schemas } from './fields.js';

// ─── What to ask for ──────────────────────────────────────────────────────────

const PER_PAGE = 'pagination.perPage';   // OpenProject's own key, so both keep the same page size
export function perPage() {
  let n = 0;
  try { n = Number(localStorage.getItem(PER_PAGE)); } catch { /* storage blocked */ }
  return cfg.perPage.includes(n) ? n : cfg.perPage[0];
}
export const setPerPage = n => { try { localStorage.setItem(PER_PAGE, String(n)); } catch { /* storage blocked */ } };

/** The API's address of a list. `props` is what OpenProject keeps in ?query_props (its short names). */
function queryPath({ project, query, props }) {
  const u = new URLSearchParams(), p = props ?? {};
  u.set('pageSize', p.pp ?? perPage());
  u.set('offset', p.pa ?? 1);
  if (props) {
    for (const c of p.c ?? []) u.append('columns[]', c);
    if (p.s !== undefined) u.set('showSums', p.s);
    if (p.is !== undefined) u.set('includeSubprojects', p.is);
    if (p.hi !== undefined) u.set('showHierarchies', p.hi);
    if (p.hl) u.set('highlightingMode', p.hl);
    if (p.g !== undefined) u.set('groupBy', p.g);
    if (p.f) u.set('filters', JSON.stringify(p.f.map(f => ({ [f.n]: { operator: decodeURIComponent(f.o), values: [f.v ?? []].flat() } }))));
    if (p.t) u.set('sortBy', JSON.stringify(p.t.split(',').map(s => s.split(':'))));
  }
  return `/api/v3${query ? `/queries/${encodeURIComponent(query)}` : `${project ? `/projects/${encodeURIComponent(project)}` : ''}/queries/default`}?${u}`;
}

const NAMES = [   // OpenProject's own views, known by what they ask for
  ['{"c":["id","subject","type","status","assignee","updatedAt"],"hi":false,"g":"","t":"updatedAt:desc","f":[{"n":"status","o":"*","v":[]}]}', 'Latest activity'],
  ['{"c":["id","subject","type","status","assignee","createdAt"],"hi":false,"g":"","t":"createdAt:desc","f":[{"n":"status","o":"o","v":[]}]}', 'Recently created'],
  ['{"c":["id","type","subject","status","startDate","dueDate","duration"],"tv":true,"tzl":"auto","tll":"{\\"left\\":\\"startDate\\",\\"right\\":\\"dueDate\\",\\"farRight\\":\\"subject\\"}","hi":true,"g":"","t":"startDate:asc","f":[{"n":"status","o":"o","v":[]}]}', 'Gantt chart'],
  ['{"c":["id","type","subject","status","startDate","dueDate","duration"],"hi":false,"g":"","t":"createdAt:desc","f":[{"n":"dueDate","o":"<t-","v":["1"]},{"n":"status","o":"o","v":[]}]}', 'Overdue'],
  ['{"c":["id","subject","type","status","assignee","updatedAt"],"hi":false,"g":"","t":"updatedAt:desc,id:asc","f":[{"n":"status","o":"o","v":[]},{"n":"author","o":"=","v":["me"]}]}', 'Created by me'],
  ['{"c":["id","subject","type","status","author","updatedAt"],"hi":false,"g":"","t":"updatedAt:desc,id:asc","f":[{"n":"status","o":"o","v":[]},{"n":"assigneeOrGroup","o":"=","v":["me"]}]}', 'Assigned to me'],
];
export const STATIC = NAMES.map(([props, name]) => ({ name, props }));
function nameFor(q, props) {
  if (q.id && q.name) return clean(q.name);
  if (props) { const { pa, pp, ...rest } = props, own = JSON.stringify(rest), known = NAMES.find(([p]) => p === own); if (known) return known[1]; }
  const f = q.filters ?? [];
  return f.length === 1 && /\/status$/.test(f[0]._links?.filter?.href ?? '') && /\/o$/.test(f[0]._links?.operator?.href ?? '') ? 'All open' : 'Work packages';
}

/** Reads a list: { view, rows }. The rows are whole work packages, their schemas are kept in fields.js. */
export async function loadList(where, signal) {
  const q = await get(queryPath(where), signal), r = q._embedded.results, rows = r._embedded.elements, ids = rows.map(w => String(w.id));
  for (const s of r._embedded.schemas?._embedded?.elements ?? []) schemas.set(s._links.self.href, s);
  const groupBy = q._links.groupBy?.href ? idOf(q._links.groupBy.href) : '';
  let from = 0;   // rows come sorted by group, so each group is simply the next of them. The first one may have begun on the page before.
  const same = (g, w) => { const l = w._links[groupBy]; const want = [g._links?.valueLink ?? []].flat().map(x => x.href).join(); return want ? [l ?? []].flat().map(x => x.href).join() === want : g.value === null ? !(l?.href) && (w[groupBy] ?? null) === null : clean(l?.title ?? w[groupBy]) === clean(g.value); };
  const groups = (r.groups ?? []).map((g, i) => {
    const start = from;
    while (from < rows.length && same(g, rows[from])) from++;
    const href = [g._links?.valueLink ?? []].flat().map(x => x.href).join('-');
    return { i, key: `${groupBy}-${String(g.value ?? 'nullValue')}-${href}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), label: groupLabel(g, groupBy), count: g.count, sums: g.sums ?? null, ids: ids.slice(start, from) };
  });
  const lost = groupBy && from < rows.length;   // a value we couldn't match (several versions, a duration): its rows still have to be shown
  return {
    rows,
    view: {
      id: q.id ?? null, name: nameFor(q, where.props), starred: q.starred, changed: !!where.props && !!q.id,
      columns: q._links.columns.map(c => ({ id: idOf(c.href), name: clean(c.title) })),
      sort: (q._links.sortBy ?? []).map(l => /^(.+)-(asc|desc)$/.exec(idOf(l.href))?.slice(1)).filter(Boolean),
      // Colours by status, priority or type come with the Enterprise edition; without it OpenProject shows none.
      hl: document.body.classList.contains('ee-banners-visible') ? 'none' : q.highlightingMode ?? 'inline', hla: (q._links.highlightedAttributes ?? []).map(l => idOf(l.href)),
      groupBy, groups: lost ? null : groups, ids, sums: q.sums === true, totals: r.totalSums ?? null, tree: q.showHierarchies === true && !groupBy,
      filters: (q.filters ?? []).map(f => ({ n: idOf(f._links.filter.href), o: idOf(f._links.operator.href), v: f._links.values?.map(v => idOf(v.href)) ?? f.values ?? [] })),
      total: r.total, page: r.offset, size: r.pageSize, subs: q.includeSubprojects, plain: !q.timelineVisible && (!q.displayRepresentation || q.displayRepresentation === 'list'),
      customFields: r._links?.customFields?.href ?? null,
      canCreate: !!(q._links.results && (r._links?.createWorkPackage || r._links?.createWorkPackageImmediate)),
    },
  };
}
function groupLabel(g, key) {
  if (g.value === null || g.value === undefined || g.value === '') return '-';
  if (g.value === true || g.value === false) return g.value ? 'Yes' : 'No';
  if (/Time$/.test(key) && /^P/.test(g.value)) return hoursText(g.value);
  return clean(g.value) || '-';
}

/** The list as it is, in OpenProject's short names, for an address with one thing changed. */
export function propsOf(v) {
  return { c: v.columns.map(c => c.id), hi: !!v.tree, g: v.groupBy ?? '', ...(v.sums ? { s: true } : {}), ...(v.sort.length ? { t: v.sort.map(s => s.join(':')).join() } : {}), ...(v.subs !== undefined ? { is: v.subs } : {}), f: v.filters.map(f => ({ n: f.n, o: decodeURIComponent(f.o), v: f.v })) };
}

// ─── Around the table ─────────────────────────────────────────────────────────

const item = (html, cls = '') => `<li class="toolbar-item${cls}">${html}</li>`;
export const createButton = '<div class="wp-create-button"><button class="button -alt-highlight add-work-package" title="New work package" aria-label="Create new work package" aria-haspopup="true"><span class="spot-icon spot-icon_add"></span><span aria-hidden="true" class="button--text">Create</span>' + icon('button--icon icon-small icon-pulldown hidden-for-mobile') + '</button></div>';

export const pageHtml = `<openproject-base><div class="openproject-base--ui-view"><ui-view><work-packages-base><div class="work-packages-page--ui-view"><ui-view><wp-view-page>
  <div class="work-packages-partitioned-query-space--container -left-only" id="blm-fast-list">
    <div class="toolbar-container -editable"><div class="toolbar"><editable-toolbar-title class="title-container title-container_editable"></editable-toolbar-title><ul class="toolbar-items hide-when-print"></ul></div></div>
    <div class="work-packages-partitioned-query-space--filter-area"></div>
    <div class="work-packages-partitioned-page--content-container">
      <div class="work-packages-partitioned-page--content-left loading-indicator--location"><wp-list-view class="op-wp-list-view work-packages-split-view--tabletimeline-side"><wp-table class="work-packages-split-view--tabletimeline-content"><div class="work-packages-split-view--tabletimeline-content"><div class="work-packages-tabletimeline--table-side work-package-table--container __hidden_overflow_container">
        <table class="keyboard-accessible-list generic-table work-package-table"><colgroup></colgroup><caption class="hidden-for-sighted"><span>Table with rows of work package and columns of work package attributes.</span></caption><thead class="-sticky"></thead><tbody class="results-tbody work-package--results-tbody"></tbody></table>
      </div></div></wp-table><div class="work-packages-split-view--tabletimeline-footer hide-when-print"><wp-table-pagination></wp-table-pagination></div></wp-list-view></div>
      <div class="work-packages-partitioned-page--content-right"></div>
    </div>
  </div></wp-view-page></ui-view></div></work-packages-base></ui-view></div></openproject-base>`;

export function paintToolbar(v, { open, canCreate }) {
  put($('.title-container', list()), `<div class="editable-toolbar-title--container">${v.changed ? `<button type="button" class="spot-link editable-toolbar-title--save" title="This view has unsaved changes. Click to save them." data-original=".editable-toolbar-title--save">${icon('icon icon-save icon-no-color')}</button>` : ''}<input size="1" type="text" class="editable-toolbar-title--input -border-on-hover-only toolbar--editable-toolbar ellipsis${v.changed ? ' -changed' : ''}" name="editable-toolbar-title" value="${esc(v.name)}" title="${v.id ? 'Click to edit title of this view. Press enter to save.' : ''}"><input-shim class="editable-toolbar-title--input editable-toolbar-title--input-shim toolbar--editable-toolbar"> ${esc(v.name)} </input-shim></div>`);
  const badge = n => `<span class="badge -secondary">${n}</span>`;
  // Kept in place, not rewritten: content.js puts the burndown button among these.
  const bar = $('.toolbar-items', list());
  for (const [key, html, cls = ''] of [
    ['create', canCreate ? createButton : ''],
    ['include', `<op-project-include class="op-project-include"><spot-drop-modal class="op-project-list-modal spot-drop-modal"><button type="button" data-qa-selector="project-include-button" class="button" title="Include projects" data-original="[data-qa-selector=project-include-button]">Include projects ${badge(1 + v.filters.filter(f => f.n === 'project').reduce((n, f) => n + f.v.length, 0))}</button></spot-drop-modal></op-project-include>`],
    ['filter', `<button class="button" id="work-packages-filter-toggle-button" title="Filter work packages" aria-label="Activate Filter" data-original="#work-packages-filter-toggle-button">${icon('icon-filter button--icon')}<span class="button--text"> Filter ${badge(v.filters.filter(f => f.n !== 'project').length)}</span></button>`],
    ['view', `<button id="wp-view-toggle-button" class="button" data-original="#wp-view-toggle-button">${icon('button--icon icon-view-list')}<span aria-hidden="true" class="button--text">Table</span>${icon('button--icon icon-small icon-pulldown')}</button>`, ' hidden-for-mobile'],
    ['fold', v.groupBy && v.groups ? `<button id="wp-fold-toggle-button" class="button" aria-haspopup="true">${icon('button--icon icon-outline')}<span class="button--text"></span>${icon('button--icon icon-small icon-pulldown')}</button>` : ''],
    ['details', `<button type="button" class="button toolbar-icon" id="work-packages-details-view-button" title="${open ? 'Close' : 'Open'} details view">${icon('icon-info2 button--icon')}</button>`, ' hidden-for-mobile'],
    ['zen', `<button type="button" class="button toolbar-icon" id="work-packages-zen-mode-toggle-button" title="Activate zen mode">${icon('icon-zen-mode button--icon')}</button>`, ' hidden-for-mobile'],
    ['more', `<button id="work-packages-settings-button" class="button last work-packages-settings-button toolbar-icon" title="More actions" aria-haspopup="true">${icon('button--icon icon-show-more')}</button>`],
  ]) {
    let li = bar.querySelector(`:scope > [data-part="${key}"]`);
    if (!li) { li = document.createElement('li'); li.className = `toolbar-item${cls}`; li.dataset.part = key; bar.append(li); }
    put(li, html);
    li.hidden = !html;
  }
}
export const list = () => $('#blm-fast-list');

// ─── The table ────────────────────────────────────────────────────────────────

const MENU = icon('dropdown-indicator icon-small icon-pulldown', 'Open menu').replace('</i>', '</i><span class="hidden-for-sighted">Open menu</span>');
const NOT_SORTED = /^(spentTime|overallCosts|laborCosts|materialCosts|costsByType|relation.*|bcf.*)$/;
export const sortable = c => !NOT_SORTED.test(c);
const GROUPED = /^(assignee|author|category|priority|project|responsible|status|type|version|budget|percentageDone|estimatedTime|customField\d+)$/;
export const groupable = c => GROUPED.test(c);

function headHtml(v) {
  const dir = Object.fromEntries(v.sort.slice(0, 1));
  return `<tr><th class="wp-table--manual-sort-th -short hide-when-print"><div class="generic-table--empty-header">${byHand(v) ? icon('icon-sort-by') : ''}</div></th>${v.columns.map(c => {
    const d = dir[c.id], tree = c.id === 'subject' ? `<span tabindex="-1" aria-hidden="true" class="hierarchy-header--icon" title="${v.tree ? 'Hide' : 'Show'} hierarchy mode">${icon(`icon ${v.tree ? 'icon-hierarchy' : 'icon-no-hierarchy'}`)}</span>` : '';
    return `<th class="wp-table--table-header${c.id === 'subject' ? ' -max' : ''}" data-column="${esc(c.id)}"><sortheader${d ? ' class="active-column"' : ''}><div class="generic-table--sort-header-outer"><span class="generic-table--sort-header">${tree}${sortable(c.id) ? `<a href="#" lang="en" id="${esc(c.id)}"${d ? ` class="sort ${d}"` : ''}>${esc(c.name)}</a>` : `<a>${esc(c.name)}</a>`}${MENU}</span></div></sortheader></th>`;
  }).join('')}<th class="wp-table--configuration-modal--trigger wp-table--context-menu-th -short hide-when-print"><div class="generic-table--sort-header-outer"><wp-table-config-menu><button type="button" class="spot-link wp-table--columns-selection" title="Configure view" data-original=".wp-table--columns-selection">${icon('icon-button icon-small icon-no-color icon-settings')}</button></wp-table-config-menu></div></th></tr>`;
}

const PERSON = /^(assignee|responsible|author)$/;
/** A row's cells. `level`: how deep it stands in the hierarchy, or null when that isn't shown. */
function cellsHtml(wp, v, { level, parent, shut, url }) {
  return `<td class="wp-table--cell-td __internal-sorthandle wp-table--sort-td hide-when-print"><span class="wp-table--drag-and-drop-handle icon-drag-handle"></span></td>${v.columns.map(c => {
    let inner = field(wp, c.id, v.hl === 'inline' && (!v.hla.length || v.hla.includes(c.id)) ? 'colour' : true), before = '', style = '';
    if (c.id === 'id') inner = inner.replace(/>(\d+)<\/span>$/, `><a href="${esc(url(wp.id, 'full'))}" class="__ui-state-link" data-work-package-id="${wp.id}" data-wp-state="show" title="${wp.id}">$1</a></span>`);
    if (c.id === 'subject' && level !== null) {
      const w = 25 + 20 * level;
      style = ` style="width: calc(100% - ${w}px)"`;
      before = `<span class="wp-table--hierarchy-span" data-indentation="${w}px" style="width: ${w}px">${parent
        ? `<a href="" tabindex="0" role="button" class="wp-table--hierarchy-indicator${shut ? ' -hierarchy-collapsed' : ''}"><span class="wp-table--hierarchy-indicator-icon" aria-hidden="true"></span><span class="wp-table--hierarchy-indicator-expanded hidden-for-sighted">Hierarchy level ${level}, expanded. Click to filter the hierarchy to only show this element and its children.</span></a>`
        : `<span tabindex="0" class="wp-table--leaf-indicator"><span class="hidden-for-sighted">Work package leaf at level ${level}.</span></span>`}</span>`;
    }
    return `<td class="wp-table--cell-td ${esc(c.id)}${c.id === 'subject' ? ' -max' : ''}${before ? ' -with-hierarchy' : ''}${PERSON.test(c.id) && wp._links[c.id]?.href ? ' -contains-avatar' : ''}"${before ? ` style="min-width: ${125 + 20 * level}px"` : ''}>${before}<span class="wp-table--cell-container inline-edit--container ${esc(c.id)}"${style}>${inner}</span></td>`;
  }).join('')}<td class="wp-table--cell-td wp-table--context-menu-td __internal-contextMenu hide-when-print"><span class="wp-table--context-menu-span"><a href="${esc(url(wp.id))}" class="__ui-state-link wp-table--details-link wp-table-context-menu-icon hidden-for-mobile" data-work-package-id="${wp.id}" data-wp-state="split" title="Open details view"><i aria-hidden="true" class="icon icon-info2"></i></a><a href="#" class="wp-table-context-menu-link wp-table-context-menu-icon" title="Open context menu"><i aria-hidden="true" class="icon icon-show-more-horizontal"></i></a></span></td>`;
}

const sumText = (sums, id) => { const s = sums?.[id]; return s == null || (typeof s === 'string' && /^P/.test(s) && !hours(s)) ? '' : typeof s === 'string' && /^P/.test(s) ? `<span title="${hoursText(s)}" class="-actual-value">${hoursText(s)}</span>` : /^0\.00 /.test(s) ? '' : esc(s); };
const sumCells = (v, sums, label) => `<td><div class="wp-table--sum-container __internal-sorthandle"><span title="${label}">${label}</span></div></td>${v.columns.map(c => { const s = sumText(sums, c.id); return `<td><div class="wp-table--sum-container ${esc(c.id)}${s.startsWith('<') ? ' split-time-field' : ''}">${s}</div></td>`; }).join('')}<td><div class="wp-table--sum-container __internal-contextMenu"></div></td>`;

/**
 * The rows of the hierarchy: each work package under its ancestors, those outside the list too.
 * @returns {Array<{ id, level, parent, up, extra }>} up: its ancestors' ids; extra: only there for its children
 */
function treeOf(ids, wps) {
  const inList = new Set(ids), nodes = new Map(), top = [];
  const node = id => { let n = nodes.get(id); if (!n) nodes.set(id, n = { id, kids: [], up: [], placed: false }); return n; };
  for (const id of ids) {
    const chain = [...(wps.get(id)?._links.ancestors ?? []).map(a => idOf(a.href)).filter(a => wps.has(a)), id];
    chain.forEach((x, i) => {
      const n = node(x);
      if (n.placed) return;
      n.placed = true;
      n.up = chain.slice(0, i);
      (i ? node(chain[i - 1]).kids : top).push(n);
    });
  }
  const out = [], walk = n => { out.push({ id: n.id, level: n.up.length, parent: n.kids.length > 0, up: n.up, extra: !inList.has(n.id) }); n.kids.forEach(walk); };
  top.forEach(walk);
  return out;
}

const trs = new Map();   // key -> row element, kept for as long as the list is shown
function tr(key, cls, html, data) {
  let el = trs.get(key);
  if (!el) { el = document.createElement('tr'); trs.set(key, el); }
  // The selection, and marks other scripts of ours have put there, survive a new paint.
  const mine = (el._cls ?? '').split(' ').filter(Boolean), next = cls.split(' ').filter(Boolean);
  if (el._cls !== cls) { el.classList.remove(...mine); el.classList.add(...next); el._cls = cls; }
  if (put(el, html)) { el.className = [cls, ...(el.classList.contains('-checked') ? ['-checked'] : [])].join(' '); Object.assign(el.dataset, data); }
  return el;
}
/** Makes parent's children exactly `want`, moving as few as it can. */
export function arrange(parent, want) {
  const keep = new Set(want);
  for (const c of [...parent.children]) if (!keep.has(c)) c.remove();
  want.forEach((c, i) => { if (parent.children[i] !== c) parent.insertBefore(c, parent.children[i] ?? null); });
}

/**
 * Paints the table for a view.
 * @param {Object} v    from loadList()
 * @param {Object} o    { wps, folded: Set of group keys, shut: Set of ids, picked: Set of ids, url(id, 'full'?) }
 */
export function paintTable(v, { wps, folded, shut, picked, url }) {
  const table = $('.work-package-table', list()), body = table.tBodies[0], n = v.columns.length + 2;
  put(table.querySelector('colgroup'), '<col>'.repeat(n));
  // The filter row of content.js lives in the head too: only the heading row is ours.
  const head = table.tHead, html = headHtml(v);
  if (head._html !== html) { head.innerHTML = html; head._html = html; }
  const out = [];
  const row = (id, { cls = '', level = null, parent = false, hidden = false } = {}) => {
    const wp = wps.get(id);
    if (!wp) return;
    const el = tr(`wp${id}`, `wp-table--row wp--row wp-row-${id} wp-row-${id}-table issue${cls}${/^(status|priority|type)$/.test(v.hl) && wp._links[v.hl]?.href ? ` __hl_background_${v.hl}_${idOf(wp._links[v.hl].href)}` : ''}`, cellsHtml(wp, v, { level, parent, shut: shut.has(id), url }), { workPackageId: id, classIdentifier: `wp-row-${id}` });
    el.tabIndex = 0;
    el.classList.toggle('-checked', picked.has(id));
    el.classList.toggle('-collapsed', hidden);
    out.push(el);
  };
  if (!v.total) out.push(tr('none', '', `<td colspan="${n}"><div class="generic-table--no-results-container"><i class="icon-info1"></i><span class="generic-table--no-results-title">No work packages to display</span><p class="generic-table--no-results-description">Either none have been created or all work packages are filtered out.</p></div></td>`));
  else if (v.groupBy && v.groups) for (const g of v.groups) {
    if (!g.ids.length) continue;   // on another page
    const off = folded.has(g.key), own = `group-${g.key}`;
    const h = tr(`g${g.key}`, `wp-table--group-header ${own}`, `<td colspan="${n}" class="-no-highlighting"><div class="expander icon-context ${off ? 'icon-plus' : 'icon-minus2'}"><span class="hidden-for-sighted">${off ? 'Expand' : 'Collapse'}</span></div><div class="group--value">${esc(g.label)} <span class="count"> (${g.count}) </span> </div></td>`, { groupIndex: g.i, groupIdentifier: g.key });
    h.id = `wp-table-rowgroup-${g.i}`;
    out.push(h);
    for (const id of g.ids) row(id, { cls: ` __row-group-${g.i}`, hidden: off });
    if (v.sums && g.sums) { const s = tr(`s${g.key}`, `wp-table--sums-row wp-table--row __row-group-${g.i} ${own}`, sumCells(v, g.sums, 'Sum'), {}); s.classList.toggle('-collapsed', off); out.push(s); }
  }
  else if (v.tree) for (const x of treeOf(v.ids, wps)) row(x.id, { level: x.level, parent: x.parent, hidden: x.up.some(u => shut.has(u)), cls: `${x.parent ? ` __hierarchy-root-${x.id}` : ''}${x.up.map(u => ` __hierarchy-group-${u}`).join('')}${x.extra ? ' wp-table--hierarchy-aditional-row' : ''}` });
  else for (const id of v.ids) row(id);
  arrange(body, out);
  const keep = new Set(out);
  for (const [k, el] of trs) if (!keep.has(el)) trs.delete(k);

  let foot = table.querySelector(':scope > tbody.blm-fast-foot');
  if (!foot) { foot = document.createElement('tbody'); foot.className = 'blm-fast-foot'; table.append(foot); }
  put(foot, `${v.sums && v.totals ? `<tr class="wp-table--sums-row wp-table--row">${sumCells(v, v.totals, 'Total sum')}</tr>` : ''}${v.canCreate ? `<tr class="wp-inline-create-button-row hide-when-print"><td class="wp-inline-create-button-td" colspan="${n}"><button type="button" class="spot-link" aria-label="Create new work package" data-original=".wp-inline-create-button-td button"><span class="spot-icon spot-icon_add"></span><span>Create new work package</span></button></td></tr>` : ''}`);
  put($('wp-table-pagination', list()), pagesHtml(v));
}
export const rowOf = id => trs.get(`wp${id}`);

/** The work packages a hierarchy names above its rows and that the list doesn't hold itself. */
export const missingAncestors = (v, wps) => !v.tree ? [] : [...new Set(v.ids.flatMap(id => (wps.get(id)?._links.ancestors ?? []).map(a => idOf(a.href))))].filter(id => !wps.has(id));

// ─── Pages ────────────────────────────────────────────────────────────────────

/** Which page numbers are named, as OpenProject does it: up to seven around the current one, the first and the last. */
function pagesOf(all, now) {
  const cut = (list, from, count, keepFirst) => { const gone = list.splice(from, count); return gone.length < 2 ? gone : [keepFirst ? gone[0] : gone.at(-1)]; };
  const mid = Array.from({ length: all }, (_, i) => i + 1);
  let pre = [], post = [];
  if (now === 2 || now === 3) { if (mid.length >= 8) post = cut(mid, 7, mid.length, false); }
  else {
    if (now >= 6) pre = cut(mid, 0, Math.max(0, Math.min(now - 3, all - 6)), true);
    if (mid.length >= 8) post = cut(mid, 6, mid.length, false);
  }
  return { pre, mid, post };
}
/** In the order someone dragged the rows to: OpenProject then gives one long page. */
const byHand = v => v.sort[0]?.[0] === 'manualSorting';
function pagesHtml(v) {
  if (!v.total) return '';
  if (byHand(v)) return `<div class="op-pagination"><nav class="op-pagination--pages"><ul class="op-pagination--items op-pagination--items_start"><li class="op-pagination--range"><span>(1 - ${v.ids.length}/${v.total})</span></li>${v.ids.length < v.total ? `<li class="op-pagination--info">${icon('icon-info1 icon-context')}<span>Only ${v.ids.length} work packages can be shown in manual sorting mode. Please reduce the results by filtering, or switch to automatic sorting.</span></li>` : ''}</ul></nav></div>`;
  const all = Math.ceil(v.total / v.size), { pre, mid, post } = pagesOf(all, v.page), space = '<li class="op-pagination--space">…</li>';
  const go = (p, text = p, cls = '', label = '') => `<button class="op-pagination--item-link${cls}" type="button" data-page="${p}"${label ? ` aria-label="${label}"` : ''}>${text}</button>`;
  const li = x => `<li class="op-pagination--item">${x}</li>`;
  return `<div class="op-pagination"><nav class="op-pagination--pages"><ul class="op-pagination--items op-pagination--items_start">${v.page > 1 ? li(go(v.page - 1, '&lt;', ' op-pagination--item-link_prev', 'Back to the previous page')) : ''}${pre.length ? pre.map(p => li(go(p))).join('') + space : ''}${mid.length > 1 ? mid.map(p => p === v.page ? `<li class="op-pagination--item op-pagination--item_current"><em>${p}</em></li>` : li(go(p))).join('') : ''}${post.length ? space + post.map(p => li(go(p))).join('') : ''}${v.page < all ? li(go(v.page + 1, '&gt;', ' op-pagination--item-link_next', 'Forward to the next page')) : ''}<li class="op-pagination--range"><span>(${(v.page - 1) * v.size + 1} - ${Math.min(v.total, v.page * v.size)}/${v.total})</span></li></ul></nav>${v.total > cfg.perPage[0] ? `<div class="op-pagination--options"><ul class="op-pagination--items op-pagination--items_end"><li class="op-pagination--label" title="Per page:">Per page:</li>${cfg.perPage.map(p => p === v.size ? `<li class="op-pagination--item op-pagination--item_current"><span>${p}</span></li>` : `<li class="op-pagination--item"><span><button class="op-pagination--item-link" type="button" data-per="${p}">${p}</button></span></li>`).join('')}</ul></div>` : ''}</div>`;
}
