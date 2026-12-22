// content.js — Backlog Monitor content script
//
// Runs on: <backlog host>/projects/<slug>/work_packages (registered by background.js)
//
// Responsibility (Plan A — single canonical pipeline):
//   When the user opens a work-package LIST view, silently ask the background
//   service worker to run its API-based sync (the same job the viewer's
//   "Sync Now" button triggers).  Background only syncs the versions the user
//   has chosen to track, so nothing else is touched.
//
// It does NOT scrape the DOM, write snapshots, or show any UI — the sync runs
// in the background with no toast.

'use strict';

// ─── Constants ──────────────────────────────────────────────────────────────

/** Debounce after a URL change before reacting (let Angular settle). */
const NAVIGATION_DEBOUNCE_MS = 800;
/** Don't kick off more than one auto-sync per tab within this window. */
const SYNC_THROTTLE_MS = 60_000;

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Returns false when the chrome extension context has been invalidated
 * (e.g. the extension was reloaded while this tab stayed open).
 * Calling chrome.* APIs in an invalidated context throws — guard against that.
 */
function isContextValid() {
  try {
    return !!chrome.runtime.id;
  } catch {
    return false;
  }
}

/**
 * True only on the work-packages LIST view of a saved query.
 * Detail pages (/work_packages/18233/activity) have no backlog to sync.
 */
function isListPage(url) {
  try {
    const parsed = url ? new URL(url) : new URL(location.href);
    const isList = /\/work_packages\/?$/.test(parsed.pathname);
    return isList && parsed.searchParams.has('query_id');
  } catch {
    return false;
  }
}

// ─── Sync trigger ──────────────────────────────────────────────────────────────

let lastSyncTriggerAt = 0;

/** Throttled entry point: silently ask background to sync on a list page. */
function maybeSync() {
  if (!isListPage()) {
    console.log('[BacklogMonitor] Not a backlog list page — skipping sync.');
    return;
  }
  const now = Date.now();
  if (now - lastSyncTriggerAt < SYNC_THROTTLE_MS) {
    console.log('[BacklogMonitor] Sync throttled (ran recently).');
    return;
  }
  lastSyncTriggerAt = now;
  if (!isContextValid()) return;
  try { chrome.runtime.sendMessage({ type: 'sync-now' }); } catch { /* sw may be asleep */ }
  console.log('[BacklogMonitor] Background sync triggered.');
}

// ─── SPA navigation detection ────────────────────────────────────────────────
//
// OpenProject is an Angular SPA: switching saved queries changes the URL and
// re-renders without a full reload, so the content script is never re-injected.
// We watch for URL changes and re-trigger (throttled) on each query switch.

let debounceTimer = null;

function onNavigationDetected() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    maybeSync();
    // Re-scan the (usually replaced) table for the new query. ensureRowObserver
    // rebinds on the new tbody and forces a decorate; scheduleDecorate here is a
    // safety net in case the tbody element was NOT replaced (only its rows were).
    if (typeof ensureRowObserver === 'function') ensureRowObserver();
    if (typeof scheduleDecorate   === 'function') scheduleDecorate();
  }, NAVIGATION_DEBOUNCE_MS);
}

// Method 1: Navigation API (Chrome 102+)
if (typeof window.navigation !== 'undefined') {
  window.navigation.addEventListener('navigate', (event) => {
    if (isListPage(event.destination.url)) onNavigationDetected();
  });
}

// Method 2: Patch history API (fallback for older Chrome builds / edge cases)
(function patchHistory() {
  const _push = history.pushState.bind(history);
  const _replace = history.replaceState.bind(history);

  history.pushState = function (...args) {
    _push(...args);
    if (isListPage()) onNavigationDetected();
  };

  history.replaceState = function (...args) {
    _replace(...args);
    if (isListPage()) onNavigationDetected();
  };
})();

// ═══════════════════════════════════════════════════════════════════════════════
//  Subtask progress on OpenProject's native Progress (%) column
// ───────────────────────────────────────────────────────────────────────────────
//  For every parent work package visible in the table, fetch its direct children
//  and decorate the row's native Progress bar (display only, nothing is written):
//     yellow segment = share of in-progress subtasks, drawn after the native fill
//     hover          = bar lifts, then after a short delay a popover lists the
//                      subtasks (done / in progress / to do)
//  When the list's columns leave Progress out, the same bar and count are drawn as
//  a small meter at the right end of the Subject cell instead (never both).
//  Results are cached per work-package id and re-applied as OpenProject virtualises
//  rows on scroll / group expand / query switch.
// ═══════════════════════════════════════════════════════════════════════════════

const API_BASE = location.origin;   // only ever injected on the configured backlog host

/** Child status → segment colour bucket. */
const DONE_STATUSES        = new Set(['resolved', 'closed', 'done', 'rejected']);
const IN_PROGRESS_STATUSES = new Set(['in progress']);

/** id -> { total, done, inProgress, other } | null while a fetch is in flight. */
const childStatsCache = new Map();
let statsFailAt = 0;                 // last failed children fetch; retries wait STATS_RETRY_MS
const STATS_RETRY_MS = 8000;

// Feature flag — toggled from the popup ("Show subtask progress"). Defaults to true so
// first-run users see the bars immediately; the popup writes an explicit boolean
// when the user changes the checkbox.
const CFG_SHOW_SUBTASK_BAR = '__blm_show_subtask_bar';
let subtaskBarEnabled = true;

/** Removes every decoration the feature has left on native progress bars. */
function tearDownBars() {
  for (const bar of document.querySelectorAll('.blm-native-bar')) unhostBar(bar);
  for (const meter of document.querySelectorAll('.blm-meter')) removeMeter(meter);
  markMeterTables();
  clearTimeout(popShowTimer);
  popPinned = false;
  document.querySelector('.blm-pop')?.classList.remove('show');
}

// Load initial state, then react live to popup toggles.
chrome.storage.local.get(CFG_SHOW_SUBTASK_BAR).then(s => {
  subtaskBarEnabled = s[CFG_SHOW_SUBTASK_BAR] ?? true;
  if (subtaskBarEnabled) scheduleDecorate?.();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(CFG_SHOW_SUBTASK_BAR in changes)) return;
  subtaskBarEnabled = changes[CFG_SHOW_SUBTASK_BAR].newValue ?? true;
  if (subtaskBarEnabled) scheduleDecorate?.();
  else                   tearDownBars();
});

// ─── "Show burndown chart" toolbar button ─────────────────────────────────────
// Sits left of + Create on list pages and opens the Burndown page in the drawer
// from quick-settings-host.js (same isolated world, so its global is reachable).
const CFG_BURNDOWN_BUTTON = '__blm_burndown_button';
let burndownButtonEnabled = true;

/** Query string for the drawer: which version's burndown this list is about. The page
 *  gives up to three hints (viewer.js picks the version from them): the project's
 *  identifier in the path, the version ids of the list's own filter, and the list's title. */
function burndownDrawerParams() {
  const params = new URLSearchParams({ embedded: '1' });
  const project = /\/projects\/([^/]+)\/work_packages/.exec(location.pathname)?.[1];
  if (project) params.set('project', decodeURIComponent(project));
  try {
    const filters = JSON.parse(new URLSearchParams(location.search).get('query_props') ?? '{}').f ?? [];
    const ids = filters.filter(f => /^(version|fixedVersion|version_id)$/i.test(f.n)).flatMap(f => f.v ?? []);
    if (ids.length) params.set('versions', ids.join(','));
  } catch { /* no usable filter in the URL */ }
  const title = document.querySelector('.toolbar-container input.editable-toolbar-title--input')?.value
    ?? document.querySelector('.toolbar-container .title-container h2, .toolbar-container .editable-toolbar-title')?.textContent;
  if (title?.trim()) params.set('title', title.trim());
  return params.toString();
}

function ensureBurndownButton() {
  const existing = document.querySelector('.blm-burndown-item');
  if (!burndownButtonEnabled || !/\/work_packages\/?$/.test(location.pathname)) { existing?.remove(); return; }
  const create = document.querySelector('.toolbar-items wp-create-button, .toolbar-items .add-work-package');
  const anchor = create?.closest('.toolbar-items > li') ?? create;
  if (!anchor) return;
  if (existing?.nextElementSibling === anchor) return;
  existing?.remove();
  const item = document.createElement(anchor.tagName === 'LI' ? 'li' : 'span');
  item.className = 'toolbar-item blm-burndown-item';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'button';
  btn.textContent = 'Show burndown chart';
  btn.addEventListener('click', () => {
    // The extension was reloaded or updated while this tab stayed open: this script is
    // orphaned and chrome.* throws. Reloading the page brings in the current script.
    if (!chrome.runtime?.id) { location.reload(); return; }
    globalThis.blmOpenDrawer?.(
      chrome.runtime.getURL('pages/viewer.html') + '?' + burndownDrawerParams(), 'Burndown chart', '1100px');
  });
  item.append(btn);
  anchor.before(item);
}

chrome.storage.local.get(CFG_BURNDOWN_BUTTON).then(s => {
  burndownButtonEnabled = s[CFG_BURNDOWN_BUTTON] ?? true;
  ensureBurndownButton();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(CFG_BURNDOWN_BUTTON in changes)) return;
  burndownButtonEnabled = changes[CFG_BURNDOWN_BUTTON].newValue ?? true;
  ensureBurndownButton();
});

/** Extracts the trailing numeric id from a HAL href ("/api/v3/work_packages/20469"). */
function idFromHref(href) {
  const m = /(\d+)\s*$/.exec(href ?? '');
  return m ? m[1] : null;
}

/**
 * Fetches direct children for the given parent ids and returns
 * Map(parentId -> { total, done, inProgress, other }).
 * OpenProject's `parent` filter with `=` accepts many values at once, so all
 * children come back in one query (chunked + paginated for safety). Uses the
 * global work_packages endpoint since a child may live in another project.
 */
async function fetchChildStats(parentIds) {
  const ids   = [...new Set(parentIds.map(String))].filter(Boolean);
  const stats = new Map();
  const CHUNK = 100;

  for (let c = 0; c < ids.length; c += CHUNK) {
    const chunk  = ids.slice(c, c + CHUNK);
    const filter = encodeURIComponent(
      JSON.stringify([{ parent: { operator: '=', values: chunk } }])
    );

    let offset = 1;
    while (true) {
      const res = await fetch(
        `${API_BASE}/api/v3/work_packages?filters=${filter}&pageSize=200&offset=${offset}`,
        // no-store: re-fetches after an edit must not be answered from HTTP cache
        { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/hal+json' } }
      );
      if (!res.ok) throw new Error(`children fetch failed: ${res.status}`);
      const data     = await res.json();
      const elements = data._embedded?.elements ?? [];

      for (const kid of elements) {
        const pid = idFromHref(kid._links?.parent?.href);
        if (!pid) continue;
        if (!stats.has(pid)) stats.set(pid, { total: 0, done: 0, inProgress: 0, other: 0, children: [] });
        const e         = stats.get(pid);
        const statusRaw = kid._links?.status?.title ?? 'Unknown';
        const st        = statusRaw.toLowerCase();
        e.total++;
        if      (DONE_STATUSES.has(st))        e.done++;
        else if (IN_PROGRESS_STATUSES.has(st)) e.inProgress++;
        else                                   e.other++;
        e.children.push({
          id:      kid.id,
          subject: kid.subject ?? `#${kid.id}`,
          type:    kid._links?.type?.title ?? '',
          status:  statusRaw,
          pct:     kid.percentageDone ?? 0,
          bucket:  DONE_STATUSES.has(st) ? 'done'
                  : IN_PROGRESS_STATUSES.has(st) ? 'prog'
                  : 'other',
        });
      }

      // the server may cap pageSize below 200, so trust its own page size and total
      const pageSize = data.pageSize ?? 200;
      if (!elements.length || offset * pageSize >= (data.total ?? 0)) break;
      offset += 1;   // OpenProject's offset is a 1-based page number
    }
  }
  return stats;
}

// ─── DOM helpers (defensive — OpenProject markup varies across versions) ────────

/** Every rendered work-package row in the table. */
function wpRows() {
  return document.querySelectorAll(
    'tr[data-work-package-id], tr[id^="wp-row-"], tr.wp-table--row'
  );
}

/** The work-package id for a row, from its data attribute or its `wp-row-<id>-table` id. */
function rowWpId(row) {
  const attr = row.getAttribute('data-work-package-id');
  if (attr) return attr;
  const m = /wp-row-(\d+)/.exec(row.id || '');
  return m ? m[1] : null;
}

/** The row's type text ("Task", "Bug", "User story", …), lower-cased, if present. */
function rowType(row) {
  const cell = row.querySelector('td.type, td[class*="type"]');
  return (cell?.textContent || '').trim().toLowerCase();
}

// ─── Rendering ──────────────────────────────────────────────────────────────────

function ensureBarStyles() {
  if (document.getElementById('__blm-subtask-style')) return;
  const s = document.createElement('style');
  s.id = '__blm-subtask-style';
  s.textContent = `
    /* Hover target is the whole component (bar + %); feedback is a focus-style
       blue border + soft ring on the bar, no movement. */
    .blm-native-host, .blm-native-cell, .blm-native-cell * { cursor:default !important; }
    .blm-native-host:hover > .blm-native-bar { border-color:#1a67a3 !important;
      box-shadow:0 0 0 3px rgba(26,103,163,.18); }
    /* Taller than native so the count inside stays readable.
       OpenProject styles every span inside .progress-bar (inline/float), which
       would push ours after the fill — pin their positioning with !important. */
    .blm-native-bar { position:relative !important; box-sizing:border-box;
      height:12px !important; min-height:12px; overflow:hidden !important;
      transition:border-color .15s ease, box-shadow .15s ease; }
    /* The bar is drawn from subtask statuses; the native fill is hidden (its %
       text next to the bar stays OpenProject's own number). */
    .blm-native-bar > .inner-progress { visibility:hidden !important; }
    .blm-native-bar > .blm-native-done,
    .blm-native-bar > .blm-native-prog,
    .blm-native-bar > .blm-count { position:absolute !important; float:none !important;
      margin:0 !important; padding:0 !important; pointer-events:none; }
    .blm-native-bar > .blm-native-done,
    .blm-native-bar > .blm-native-prog { top:0 !important; bottom:0 !important;
      height:auto !important; }
    .blm-native-bar > .blm-native-done { left:0 !important; background:#b8dfb4; }
    .blm-native-bar > .blm-native-prog { background:#f2c94c; }
    @media (prefers-reduced-motion: no-preference) {
      .blm-native-bar > .blm-native-done, .blm-native-bar > .blm-native-prog {
        transition: width .45s cubic-bezier(.2,0,0,1), left .45s cubic-bezier(.2,0,0,1); }
    }
    /* Shown next to the % when OpenProject's number disagrees with the bar. */
    .blm-warn { display:inline-flex; align-items:center; justify-content:center;
      width:11px; height:11px; margin-left:4px; border-radius:50%; flex:none;
      box-sizing:border-box; border:1px solid #e2b977; background:#fffaf2;
      color:#c28a3a; font-size:8px; font-weight:700; line-height:1;
      vertical-align:middle; }
    .blm-native-bar > .blm-count { inset:0 !important; width:auto !important;
      height:auto !important; background:none !important; display:flex !important;
      align-items:center; justify-content:center; line-height:12px;
      text-box:trim-both cap alphabetic;   /* optical centre for the digits */
      font-size:9px; font-weight:700; letter-spacing:.02em; color:#24292f;
      font-variant-numeric:tabular-nums; white-space:nowrap; }

    /* Meter in the Subject cell, used when the list has no Progress column. A fixed
       slot on the cell's right edge, so the bars line up from row to row. Colours
       derive from the cell's text colour, so every skin and dark mode fits. The
       html + button prefix outranks the skins' "td.subject *" colour/weight rules. */
    td.blm-meter-cell { position:relative !important; }
    /* Every row leaves that slot free, not only those with a meter, so all names end
       at one line and the bars read as a column (table marked by markMeterTables). */
    table.blm-meter-list tr[data-work-package-id] > td.subject { padding-right:112px !important; }
    html td.subject > button.blm-meter { position:absolute; top:0; bottom:0; right:8px;
      margin:auto 0; box-sizing:border-box; width:96px; height:22px; padding:0 6px;
      display:inline-flex; align-items:center; gap:6px; border:0; border-radius:4px;
      background:transparent; color:inherit; font:inherit; font-size:11px; font-weight:600;
      line-height:1; cursor:pointer; transition:background-color .14s ease-out; }
    html td.subject > button.blm-meter:hover,
    html td.subject > button.blm-meter[aria-expanded="true"] {
      background:color-mix(in srgb, currentColor 8%, transparent); }
    html td.subject > button.blm-meter:active { translate:0 1px; }
    html td.subject > button.blm-meter:focus-visible {
      outline:2px solid var(--jx-focus, var(--g-focus, #1a67a3)); outline-offset:0; }
    html td.subject > button.blm-meter > .blm-meter-track { position:relative; flex:none;
      width:36px; height:6px; border-radius:3px; overflow:hidden;
      background:color-mix(in srgb, currentColor 14%, transparent); }
    html td.subject > button.blm-meter > .blm-meter-track > span { position:absolute; top:0; bottom:0; }
    html td.subject > button.blm-meter .blm-meter-done { left:0; background:#2ea44f; }
    html td.subject > button.blm-meter .blm-meter-prog { background:#f2c94c; }
    html td.subject > button.blm-meter > .blm-meter-n { opacity:.75; font-weight:600;
      font-variant-numeric:tabular-nums; white-space:nowrap; }
    html td.subject > button.blm-meter[data-state="done"] > .blm-meter-n { opacity:1;
      color:var(--jx-done-fg, var(--g-chip-done-fg, #116329)); }
    html td.subject > button.blm-meter > .blm-warn { margin-left:-2px; font-weight:700; color:#c28a3a; }
    html td.subject > button.blm-meter > .blm-warn[hidden] { display:none; }
    @media (prefers-reduced-motion: reduce) { html td.subject > button.blm-meter { transition:none; } }

    .blm-pop { position:fixed; z-index:2147483647; max-width:420px; min-width:260px;
      background:#ffffff; color:#1f2328; border:1px solid #d0d7de; border-radius:8px;
      box-shadow:0 6px 20px rgba(0,0,0,.15); padding:10px 12px; font-size:12px;
      line-height:1.4; pointer-events:none; opacity:0; transform:translateY(4px);
      transition:opacity .15s ease-out, transform .15s ease-out; }
    .blm-pop.show { opacity:1; transform:none; pointer-events:auto; }
    .blm-pop-head { display:flex; gap:10px; font-weight:700; font-size:11px;
      color:#57606a; letter-spacing:.03em; text-transform:uppercase;
      border-bottom:1px solid #eaeef2; padding-bottom:6px; margin-bottom:8px; }
    .blm-pop-head .b { display:inline-flex; align-items:center; gap:4px; }
    .blm-pop-head .dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
    .blm-pop-head .dot.done { background:#2ea44f; }
    .blm-pop-head .dot.prog { background:#f2c94c; }
    .blm-pop-head .dot.other { background:#c6cdd6; }
    .blm-pop-note { background:#fff4e5; color:#7a4100; border-radius:6px;
      padding:6px 8px; margin-bottom:8px; font-size:11px; line-height:1.45; }
    .blm-pop-note b { font-weight:700; }
    .blm-fix { display:flex; align-items:center; gap:8px; margin-top:6px; }
    .blm-fix-btn { font:inherit; font-size:11px; font-weight:700; cursor:pointer;
      padding:3px 10px; border-radius:4px; border:1px solid #1a67a3;
      background:#1a67a3; color:#fff; }
    .blm-fix-btn:hover { background:#155a8f; }
    .blm-fix-btn:disabled { opacity:.6; cursor:default; }
    .blm-fix-msg a { color:#1a67a3; }
    .blm-pop .pop-pct { font-size:10px; font-weight:700; color:#b35c00;
      font-variant-numeric:tabular-nums; white-space:nowrap; }
    .blm-pop ul { list-style:none; margin:0; padding:0; max-height:280px; overflow:auto; }
    .blm-pop li { display:flex; align-items:center; gap:8px; padding:3px 0; }
    .blm-pop li + li { border-top:1px solid #f4f6f8; }
    .blm-pop .pop-id:hover { color:#1a67a3; text-decoration:underline; }
    .blm-pop .pop-id { color:#57606a; text-decoration:none; font-variant-numeric:tabular-nums;
      font-weight:600; min-width:44px; }
    .blm-pop .pop-status { font-size:10px; font-weight:700; padding:1px 6px;
      border-radius:3px; background:#eaeef2; color:#57606a; white-space:nowrap; }
    .blm-pop .pop-status.done { background:#dcffe4; color:#116329; }
    .blm-pop .pop-status.prog { background:#fff5cf; color:#7d4e00; }
    .blm-pop .pop-subject { flex:1; min-width:0; overflow:hidden;
      text-overflow:ellipsis; white-space:nowrap; }
  `;
  document.head.appendChild(s);
}

/** OpenProject's own Progress (%) bar in the row, if that column is shown. */
function nativeProgressBar(row) {
  return row.querySelector(
    'td.percentageDone .progress-bar, td[class*="percentageDone"] .progress-bar'
  );
}

/** The table cell / detail field that owns a Progress bar (OpenProject's inline-edit target). */
function progressCell(bar) {
  const td = bar.closest('td');
  if (td) return td;
  // Detail view: the outermost percentageDone wrapper, so its padding is covered too.
  let cell = null;
  for (let el = bar.parentElement; el; el = el.parentElement) {
    if (el.matches('[class*="percentageDone"]')) cell = el;
  }
  return cell;
}

// A work package with subtasks has derived Progress — clicking it opens inline edit
// and OpenProject answers "Editing Progress (%) is blocked for this resource".
// Swallow the clicks before Angular sees them (window capture runs first); hover
// still works since only click-type events are blocked.
for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
  window.addEventListener(type, (e) => {
    if (!e.target.closest?.('.blm-native-cell')) return;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

/** Hides a native tooltip while decorated (it would pop up over ours). */
function parkTitle(el) {
  if (el.dataset.blmTitle !== undefined || !el.hasAttribute('title')) return;
  el.dataset.blmTitle = el.getAttribute('title');
  el.removeAttribute('title');
}
function restoreTitle(el) {
  if (el.dataset.blmTitle === undefined) return;
  el.title = el.dataset.blmTitle;
  delete el.dataset.blmTitle;
}

/** Undoes paintBar's changes to a bar and its host component. */
function unhostBar(bar) {
  const host = bar.parentElement;
  for (const el of bar.querySelectorAll(':scope > .blm-native-done, :scope > .blm-native-prog, :scope > .blm-count')) el.remove();
  bar.classList.remove('blm-native-bar');
  restoreTitle(bar);
  progressCell(bar)?.classList.remove('blm-native-cell');
  if (host) {
    host.querySelector(':scope > .blm-warn')?.remove();
    host.classList.remove('blm-native-host');
    delete host._nativePct;
    restoreTitle(host);
    delete host._stats;
  }
}

/**
 * Display-only decoration of OpenProject's native Progress component (bar + "50%"):
 *   - the bar is redrawn from subtask statuses: green = done share, yellow =
 *     in-progress share (the native fill is hidden; the % text stays native)
 *   - an orange "!" next to the % when OpenProject's number disagrees with it
 *   - a "<done>/<total>" subtask count centred inside the bar
 *   - the whole component becomes the hover target for the subtask popover
 * Nothing is written to the work package.
 */
function paintRowProgress(row, stats) {
  const bar = nativeProgressBar(row);
  if (bar) paintBar(bar, stats);
  paintMeter(row, stats);
}

/** The row's Progress (%) cell; present whenever the list shows that column. */
const PCT_CELL_SEL = ':scope > td.percentageDone, :scope > td[class*="percentageDone"]';

/** Done subtasks still below 100% — they keep OpenProject's own Progress low. */
const staleDone = (stats) => (stats.children ?? []).filter(k => k.bucket === 'done' && k.pct < 100);

/**
 * The Subject-cell meter for lists without a Progress column: status bar, a
 * "<done>/<total>" count and the orange "!" when done subtasks are still below 100%.
 * A real button, so it opens the same popover from the keyboard. Removed again when
 * the row has a Progress cell (the bar is drawn there) or no subtasks.
 */
function paintMeter(row, stats) {
  const cell  = row.querySelector(':scope > td.subject');
  const meter = cell?.querySelector(':scope > .blm-meter');
  if (!cell || !stats?.total || row.querySelector(PCT_CELL_SEL)) {
    if (meter) removeMeter(meter);
    return;
  }

  ensureBarStyles();
  const m = meter ?? buildMeter();
  cell.classList.add('blm-meter-cell');
  if (m.parentElement !== cell || cell.lastElementChild !== m) cell.appendChild(m);
  m._stats = stats;

  const stale = staleDone(stats).length;
  const sig = [stats.done, stats.inProgress, stats.total, stale].join('|');
  if (m.dataset.sig === sig) return;
  m.dataset.sig = sig;

  const donePct = (stats.done / stats.total) * 100;
  m.querySelector('.blm-meter-done').style.width = `${donePct}%`;
  const prog = m.querySelector('.blm-meter-prog');
  prog.style.left  = `${donePct}%`;
  prog.style.width = `${(stats.inProgress / stats.total) * 100}%`;
  m.querySelector('.blm-meter-n').textContent = `${stats.done}/${stats.total}`;
  m.querySelector('.blm-warn').hidden = !stale;
  m.dataset.state = stats.done === stats.total ? 'done' : '';

  const n = stats.total;
  m.setAttribute('aria-label', `${stats.done} of ${n} subtask${n === 1 ? '' : 's'} done`
    + (stats.inProgress ? `, ${stats.inProgress} in progress` : '')
    + (stale ? `. ${stale} done subtask${stale === 1 ? ' is' : 's are'} still below 100%` : ''));

  if (popEl?._anchor === m && popEl.classList.contains('show') && popEl._stats !== stats) {
    popEl.innerHTML = renderPopover(stats, undefined);
    popEl._stats = stats;
  }
}

function buildMeter() {
  const m = document.createElement('button');
  m.type = 'button';
  m.className = 'blm-meter';
  m.setAttribute('aria-expanded', 'false');
  m.innerHTML = '<span class="blm-meter-track"><span class="blm-meter-done"></span>'
    + '<span class="blm-meter-prog"></span></span><span class="blm-meter-n"></span>'
    + '<span class="blm-warn" aria-hidden="true" hidden>!</span>';
  // OpenProject's table reacts to clicks and keys on its rows (select, open, inline
  // edit); the meter keeps them to itself.
  m.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (popPinned && popEl?._anchor === m) { closePopover(); return; }
    showPopoverFor(m);
    popPinned = true;
  });
  m.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' && popEl?._anchor === m) { e.preventDefault(); closePopover(); }
  });
  for (const type of ['mousedown', 'dblclick', 'keyup']) m.addEventListener(type, e => e.stopPropagation());
  m.addEventListener('focusin', () => { if (m.matches(':focus-visible')) showPopoverFor(m); });
  m.addEventListener('focusout', (e) => {
    if (!popPinned && !popEl?.contains(e.relatedTarget)) hidePopover();
  });
  return m;
}

function removeMeter(meter) {
  if (popEl?._anchor === meter) closePopover();
  meter.parentElement?.classList.remove('blm-meter-cell');
  meter.remove();
}

/** Marks the lists that show a meter; ones without any keep the full width for names. */
function markMeterTables() {
  for (const t of document.querySelectorAll('table')) {
    t.classList.toggle('blm-meter-list', !!t.querySelector('td.subject > .blm-meter'));
  }
}

function paintBar(bar, stats) {
  const host = bar.parentElement;
  if (!host) return;
  if (!stats?.total) { unhostBar(bar); return; }

  ensureBarStyles();
  bar.classList.add('blm-native-bar');
  host.classList.add('blm-native-host');
  progressCell(bar)?.classList.add('blm-native-cell');
  host._stats = stats;   // read by the shared hover popover
  parkTitle(bar);
  parkTitle(host);

  const nativePct = [...bar.querySelectorAll(':scope > .inner-progress')]
    .reduce((sum, el) => sum + (parseFloat(el.style.width) || 0), 0);
  host._nativePct = nativePct;
  paintSegments(bar, stats);
  paintMismatch(host, stats, nativePct);

  let count = bar.querySelector(':scope > .blm-count');
  if (!count) {
    count = document.createElement('span');
    count.className = 'blm-count';
  }
  if (bar.lastElementChild !== count) bar.appendChild(count);   // stay above the segment
  const label = `${stats.done}/${stats.total}`;
  if (count.textContent !== label) count.textContent = label;

  // Popover open on this bar while its stats were refreshed — show the new list.
  if (popEl?._anchor === host && popEl.classList.contains('show') && popEl._stats !== stats) {
    popEl.innerHTML = renderPopover(stats, host._nativePct);
    popEl._stats = stats;
  }
}

/** Status-based fill: green done share, then the yellow in-progress share. */
function paintSegments(bar, stats) {
  const donePct = (stats.done / stats.total) * 100;
  const progPct = (stats.inProgress / stats.total) * 100;
  const seg = (cls) => {
    let el = bar.querySelector(`:scope > .${cls}`);
    if (!el) {
      el = document.createElement('span');
      el.className = cls;
      bar.appendChild(el);
    }
    return el;
  };
  seg('blm-native-done').style.width = `${donePct}%`;
  const prog = seg('blm-native-prog');
  prog.style.left  = `${donePct}%`;
  prog.style.width = `${progPct}%`;
}

/** Points differing by at least this much count as a mismatch worth flagging. */
const MISMATCH_TOLERANCE = 5;

function paintMismatch(host, stats, nativePct) {
  const statusPct = (stats.done / stats.total) * 100;
  let warn = host.querySelector(':scope > .blm-warn');
  if (Math.abs(statusPct - nativePct) < MISMATCH_TOLERANCE) { warn?.remove(); return; }
  if (!warn) {
    warn = document.createElement('span');
    warn.className = 'blm-warn';
    warn.textContent = '!';
    host.appendChild(warn);
  }
}


// ─── Hover popover (single reused node, delegated events) ───────────────────────

const escapeHtml = (s) => String(s).replace(/[&<>"']/g,
  (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));

let popEl = null;
let popHideTimer = null;

function ensurePopover() {
  if (popEl) return popEl;
  popEl = document.createElement('div');
  popEl.className = 'blm-pop';
  document.body.appendChild(popEl);
  return popEl;
}

/** Explains why OpenProject's % differs from the status-based bar, if it does. */
function renderMismatchNote(stats, nativePct) {
  const stale = staleDone(stats);
  // OpenProject averages each subtask's own Progress, so a subtask resolved without
  // setting it to 100% keeps pulling the parent's number down.
  const why = stale.length
    ? `${stale.length} done subtask${stale.length === 1 ? ' is' : 's are'} still below 100%.`
    : `OpenProject weights by estimated time.`;
  const fix = stale.length && !stats.recalculated
    ? `<div class="blm-fix"><button class="blm-fix-btn" type="button"
       title="Sets Progress to 100% on every done subtask below 100%, so OpenProject recalculates this one">Recalculate</button>
       <span class="blm-fix-msg"></span></div>`
    : '';

  // Subject-cell meter: OpenProject's own % isn't on the page, only the subtasks are.
  if (nativePct === undefined) {
    return stale.length
      ? `<div class="blm-pop-note">${why} OpenProject's Progress for this one is lower than its statuses show.${fix}</div>`
      : '';
  }

  const statusPct = Math.round((stats.done / stats.total) * 100);
  const native    = Math.round(nativePct);
  if (Math.abs(statusPct - native) < MISMATCH_TOLERANCE) return '';
  return `<div class="blm-pop-note">OpenProject <b>${native}%</b> · by status
    <b>${statusPct}%</b>. ${why}${fix}</div>`;
}

function renderPopover(stats, nativePct) {
  const other = Math.max(0, stats.total - stats.done - stats.inProgress);
  // Sort: in-progress first (most actionable), then not-started, then done.
  const order  = { prog: 0, other: 1, done: 2 };
  const kids   = [...(stats.children ?? [])].sort((a, b) =>
    (order[a.bucket] - order[b.bucket]) || (a.id - b.id));

  const head = `
    <div class="blm-pop-head">
      <span class="b"><span class="dot done"></span>${stats.done} done</span>
      <span class="b"><span class="dot prog"></span>${stats.inProgress} in progress</span>
      <span class="b"><span class="dot other"></span>${other} to do</span>
    </div>`;

  const items = kids.map(k => `
    <li>
      <a class="pop-id" href="/work_packages/${k.id}">#${k.id}</a>
      <span class="pop-status ${k.bucket}">${escapeHtml(k.status)}</span>
      <span class="pop-subject" title="${escapeHtml(k.subject)}">${escapeHtml(k.subject)}</span>
      ${k.bucket === 'done' && k.pct < 100 ? `<span class="pop-pct" title="Progress of this subtask">${k.pct}%</span>` : ''}
    </li>`).join('');

  return head + renderMismatchNote(stats, nativePct) + `<ul>${items || '<li><span class="pop-subject">No subtasks fetched.</span></li>'}</ul>`;
}

/** Positions the popover so it doesn't fall off-screen. */
function positionPopover(anchorRect) {
  const pop      = popEl;
  const margin   = 8;
  const vw       = window.innerWidth;
  const vh       = window.innerHeight;
  const popRect  = pop.getBoundingClientRect();

  // Prefer below the bar; flip above if it would overflow bottom.
  let top = anchorRect.bottom + margin;
  if (top + popRect.height > vh - 4) top = Math.max(4, anchorRect.top - popRect.height - margin);

  let left = anchorRect.left;
  if (left + popRect.width > vw - 4) left = Math.max(4, vw - popRect.width - 4);

  pop.style.top  = `${top}px`;
  pop.style.left = `${left}px`;
}

function showPopoverFor(bar) {
  const stats = bar._stats;
  if (!stats || !stats.total) return;
  const pop = ensurePopover();
  clearTimeout(popHideTimer);
  if (pop._anchor !== bar) {
    popPinned = false;
    pop._anchor?.setAttribute?.('aria-expanded', 'false');
  }
  if (bar.classList.contains('blm-meter')) bar.setAttribute('aria-expanded', 'true');
  pop.innerHTML = renderPopover(stats, bar._nativePct);
  pop._anchor = bar;
  pop._stats  = stats;
  pop.classList.add('show');
  // Two passes: render off-screen once so we can measure, then position.
  pop.style.top = '-9999px';
  pop.style.left = '-9999px';
  requestAnimationFrame(() => positionPopover(bar.getBoundingClientRect()));
}

/** Grace period so the mouse can travel from the bar into the popover. */
const POP_HIDE_GRACE_MS = 200;

/** Set by clicking a Subject-cell meter: the popover then stays until closed. */
let popPinned = false;

function hidePopover() {
  if (!popEl || popPinned) return;
  clearTimeout(popHideTimer);
  popHideTimer = setTimeout(closePopover, POP_HIDE_GRACE_MS);
}

function closePopover() {
  popPinned = false;
  clearTimeout(popHideTimer);
  if (!popEl) return;
  popEl.classList.remove('show');
  if (popEl._anchor?.classList.contains('blm-meter')) popEl._anchor.setAttribute('aria-expanded', 'false');
  popEl._anchor = null;
}

// A pinned popover closes on a click outside it and its meter, or on Escape.
document.addEventListener('mousedown', (e) => {
  if (!popPinned || popEl?.contains(e.target) || popEl?._anchor?.contains(e.target)) return;
  closePopover();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !popPinned) return;
  const anchor   = popEl?._anchor;
  const wasInPop = popEl?.contains(document.activeElement);
  closePopover();
  if (wasInPop) anchor?.focus();
});

// ─── "Set 100%" fix button (writes to OpenProject) ──────────────────────────────

/** Sets one work package's Progress to 100%, re-reading lockVersion first. */
async function setProgressDone(wpId) {
  const url = `${API_BASE}/api/v3/work_packages/${wpId}`;
  const cur = await fetch(url, { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/hal+json' } });
  if (!cur.ok) throw new Error(`HTTP ${cur.status}`);
  const { lockVersion } = await cur.json();

  const headers = {
    Accept:             'application/hal+json',
    'Content-Type':     'application/json',
    'X-Requested-With': 'XMLHttpRequest',   // OpenProject requires it for session auth
  };
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content;
  if (csrf) headers['X-CSRF-TOKEN'] = csrf;

  const res = await fetch(url, {
    method: 'PATCH', credentials: 'include', headers,
    body: JSON.stringify({ lockVersion, percentageDone: 100 }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

// OpenProject averages each subtask's own Progress into the parent, so every done
// subtask still below 100% has to be set — one write each, done one after another
// (parallel PATCHes would race on the parent's recalculation).
document.addEventListener('click', async (e) => {
  const btn = e.target.closest?.('.blm-fix-btn');
  if (!btn || !popEl?._anchor) return;
  const stats = popEl._anchor._stats;
  const msg   = btn.parentElement.querySelector('.blm-fix-msg');
  const stale = stats ? staleDone(stats) : [];

  btn.disabled = true;
  const failed = [];
  let fixed = 0;
  for (const k of stale) {
    msg.textContent = `Recalculating… ${fixed + failed.length + 1}/${stale.length}`;
    try {
      await setProgressDone(k.id);
      k.pct = 100;
      fixed++;
    } catch {
      failed.push(`#${k.id}`);
    }
  }

  if (!failed.length) {
    stats.recalculated = true;                     // no button on the next hover
    scheduleDecorate();                            // a Subject-cell meter drops its "!"
    btn.remove();
    msg.innerHTML = `✓ Set ${fixed} subtask${fixed === 1 ? '' : 's'} to 100% · <a href="#" class="blm-reload">Reload</a>`;
    return;
  }
  btn.disabled = false;
  msg.innerHTML = `${fixed ? `Set ${fixed} to 100%. ` : ''}Failed (${failed.join(', ')}) — no edit permission?`
    + (fixed ? ` · <a href="#" class="blm-reload">Reload</a>` : '');
});
document.addEventListener('click', (e) => {
  if (!e.target.closest?.('.blm-reload')) return;
  e.preventDefault();
  location.reload();
});

// ─── Detail view (split pane / full view "Progress (%)" field) ─────────────────

/** The work package shown in the detail view, from /work_packages/(details/)<id>. */
function detailWpId() {
  const m = /\/work_packages\/(?:details\/)?(\d+)/.exec(location.pathname);
  return m ? m[1] : null;
}

/** Native progress bars in the detail view (table rows are handled separately). */
function detailProgressBars() {
  return [...document.querySelectorAll('[class*="percentageDone"] .progress-bar')]
    .filter(bar => !bar.closest('tr'));
}

async function decorateDetail() {
  const id = detailWpId();
  if (!id || !detailProgressBars().length) return;

  let stats = childStatsCache.get(id);
  if (stats === null) return;                             // fetch in flight
  if (stats === undefined) {
    if (Date.now() - statsFailAt < STATS_RETRY_MS) return;
    childStatsCache.set(id, null);
    try {
      stats = (await fetchChildStats([id])).get(id) ?? { total: 0, done: 0, inProgress: 0, other: 0, children: [] };
    } catch {
      childStatsCache.delete(id);
      statsFailAt = Date.now();
      return;
    }
    childStatsCache.set(id, stats);
    scheduleDecorate();   // the list row of this work package may hold a stale bar
  }
  for (const bar of detailProgressBars()) paintBar(bar, stats);
}

// The detail pane lives outside the table, so it's watched from the body observer.
// Only bars not yet decorated trigger a pass (our own writes don't re-trigger it).
let detailFrame = 0;
function scheduleDetail() {
  if (detailFrame || !subtaskBarEnabled) return;
  detailFrame = requestAnimationFrame(() => {
    detailFrame = 0;
    if (detailProgressBars().some(bar => !bar.classList.contains('blm-native-bar'))) decorateDetail();
  });
}

// ─── Stale-cache refresh after edits ────────────────────────────────────────────
//
// progress-hook.js (page world) announces every successful work-package PATCH.
// Drop cached stats for that work package and for any parent that lists it as a
// subtask, then re-fetch what's on screen — otherwise e.g. reopening a subtask
// keeps showing the old "5/5" while OpenProject's own % already dropped.

window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.source !== 'blm-progress-hook') return;
  if (e.data.type !== 'wp-updated' || !subtaskBarEnabled) return;

  const id = String(e.data.id);
  let dropped = false;
  for (const [pid, stats] of childStatsCache) {
    if (!stats) continue;                                  // in flight — will be fresh
    if (pid === id || stats.children?.some(k => String(k.id) === id)) {
      childStatsCache.delete(pid);
      dropped = true;
    }
  }
  if (!dropped) return;
  refreshData();
  decorateDetail();
});

// Delegated hover — one listener for all bars, survives row re-renders. The bar
// lifts immediately (CSS); the popover follows after POP_DELAY_MS so skimming the
// column with the mouse doesn't flash popovers.
const POP_DELAY_MS = 500;
const POP_HOST_SEL = '.blm-native-host, .blm-meter';
let popShowTimer = null;

document.addEventListener('mouseover', (e) => {
  // Inside the popover (e.g. to scroll or click a subtask): keep it open.
  if (e.target.closest?.('.blm-pop')) { clearTimeout(popHideTimer); return; }

  const bar = e.target.closest?.(POP_HOST_SEL);
  if (!bar || bar.contains(e.relatedTarget)) return;
  clearTimeout(popShowTimer);
  if (popEl?._anchor === bar && popEl.classList.contains('show')) {
    clearTimeout(popHideTimer);                      // back from its own popover
    return;
  }
  popShowTimer = setTimeout(() => { if (bar.isConnected) showPopoverFor(bar); }, POP_DELAY_MS);
});
document.addEventListener('mouseout', (e) => {
  const from = e.target.closest?.('.blm-pop') ?? e.target.closest?.(POP_HOST_SEL);
  if (!from || from.contains(e.relatedTarget)) return;
  clearTimeout(popShowTimer);
  hidePopover();
});

// ─── Orchestration ──────────────────────────────────────────────────────────────
//
// Two independent passes so the fetch never gates layout:
//
//   Phase 1 — reserveSlots(): fires SYNCHRONOUSLY on every row change. Re-applies
//             cached stats (Progress bar or Subject-cell meter) the instant rows
//             appear. Idempotent, no network, cheap DOM writes only.
//
//   Phase 2 — refreshData(): runs in the background at idle time. Fetches child
//             stats for uncached ids, then patches the matching rows in place. Never
//             awaited from the observer path — layout is already done by phase 1.

function collectRows() {
  const byId = new Map();
  for (const row of wpRows()) {
    const id = rowWpId(row);
    if (id) byId.set(id, row);
  }
  return byId;
}

/** Phase 1 — synchronous, no network. Re-applies cached stats on every row-change tick. */
function reserveSlots() {
  for (const [id, row] of collectRows()) {
    if (rowType(row) === 'task') continue;              // tasks have no children
    const cached = childStatsCache.get(id);
    if (cached) paintRowProgress(row, cached);
  }
  markMeterTables();
}

/** Kicks off a background refresh of any uncached ids in the current view. */
let refreshQueued = false;
function refreshData() {
  if (refreshQueued) return;
  refreshQueued = true;

  const run = async () => {
    refreshQueued = false;
    const byId = collectRows();
    const need = [];
    for (const [id, row] of byId) {
      if (childStatsCache.has(id)) continue;               // known (or in-flight)
      if (rowType(row) === 'task') continue;               // tasks have no children
      need.push(id);
    }
    if (!need.length) return;

    if (Date.now() - statsFailAt < STATS_RETRY_MS) return;
    need.forEach(id => childStatsCache.set(id, null));     // mark in-flight
    let fetched;
    try {
      fetched = await fetchChildStats(need);
    } catch {
      need.forEach(id => childStatsCache.delete(id));      // allow retry later
      statsFailAt = Date.now();
      return;
    }

    // Store results and patch any rows still on-screen for these ids.
    for (const id of need) {
      const stats = fetched.get(id) ?? { total: 0, done: 0, inProgress: 0, other: 0, children: [] };
      childStatsCache.set(id, stats);
      const row = collectRows().get(id);
      if (row) paintRowProgress(row, stats);
    }
    markMeterTables();
  };

  // Yield to the browser so the fetch is truly out of the critical path.
  (window.requestIdleCallback || setTimeout)(run, { timeout: 500 });
}

/** Public entry point: cheap sync pass now, background refresh in idle time. */
function decorateRows() {
  if (!subtaskBarEnabled) return;      // user has turned the feature off
  reserveSlots();
  refreshData();
  scheduleDetail();
}

// Re-decorate as the Angular table mutates (virtual scroll, grouping, query switch).
// We scope the observer as tightly as possible and only react when rows actually
// appear/disappear — arbitrary tooltip/menu mutations elsewhere on the page must not
// cause a full re-decorate pass.
// rAF-coalesced: multiple mutation bursts within one frame collapse to a single
// pass. Phase 1 is cheap and must feel instant; the fetch inside phase 2 is
// separately deferred to requestIdleCallback so it can't block anything.
let decorateFrame = 0;
function scheduleDecorate() {
  if (decorateFrame) return;
  decorateFrame = requestAnimationFrame(() => {
    decorateFrame = 0;
    decorateRows();
  });
}

const ROW_SEL     = 'tr[data-work-package-id], tr[id^="wp-row-"], tr.wp-table--row';
const CELL_SEL    = '.wp-table--cell-container';   // subject / any cell container
let tableObserver = null;

// Clicking a row opens the details sidebar, same as OpenProject's "i" icon. Anything
// interactive inside the row keeps its own behaviour.
const ROW_CLICK_SKIP = 'a, button, input, select, textarea, label, [contenteditable], ' +
  '.inline-edit--active-field, td:has(.inline-edit--active-field), .ng-select, .ng-dropdown-panel, .wp-table-context-menu-icon, ' +
  '.wp-table--details-column, .wp-table--checkbox-column, .wp-table--hierarchy-indicator';
document.addEventListener('click', (e) => {
  if (e.button !== 0 || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const t = e.target;
  if (!t.closest || t.closest(ROW_CLICK_SKIP)) return;
  const row = t.closest('.work-package-table tbody tr.wp-table--row');
  if (!row || window.getSelection()?.toString()) return;
  row.querySelector('.wp-table--details-link')?.click();
});

// A click on a row's title opens the story too, instead of turning it into an input
// (the title is edited in the details view). Captured, so it runs before OpenProject.
document.addEventListener('click', (e) => {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const field = e.target.closest?.('.work-package-table tr.wp-table--row > td.subject .inline-edit--display-field');
  if (!field || field.closest('.work-packages--details, .work-packages--show-view')) return;
  const link = field.closest('tr').querySelector('.wp-table--details-link');
  if (!link) return;
  e.stopPropagation();
  link.click();
}, true);

// --- List search and narrow cells -------------------------------------------
// The search only hides rows OpenProject has already loaded; it asks for nothing.
// Below this pane width the full values would leave the titles too little room.
const TIGHT_PX = 1400;
let listQuery = '';
let watchedBox = null;
// A resize measures the table afresh, at its full size. That is two layouts of a long
// table, so it waits for a divider drag to settle.
let resizeTimer = 0;
const boxSize = new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    document.documentElement.classList.remove('blm-narrow', 'blm-tight');
    fitTable();
  }, 150);
});

// A heading too long for its narrow column shows its icon instead (16px box, 1.5px lines).
const CALENDAR = '<rect x="2.25" y="3.25" width="11.5" height="10.5" rx="1.5"/><path d="M2.25 6.75h11.5M5.5 1.75v3M10.5 1.75v3"/>';
const BOX = '<path d="M2.5 5.75 4 2.5h8l1.5 3.25v7.75h-11zM2.5 5.75h11"/>';
const HEAD_ICONS = {
  type: '<path d="M8 2l2.75 4.5h-5.5z"/><rect x="2.5" y="9" width="4.5" height="4.5" rx=".5"/><circle cx="11.25" cy="11.25" r="2.4"/>',
  priority: '<path d="M4 14V2.5h8.5l-2 3 2 3H4"/>',
  status: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75a3.25 3.25 0 0 1 0 6.5z" fill="#000" stroke="none"/>',
  assignee: '<circle cx="8" cy="5.25" r="2.75"/><path d="M2.75 13.75c.5-2.7 2.6-4.25 5.25-4.25s4.75 1.55 5.25 4.25"/>',
  responsible: '<circle cx="6.5" cy="5.25" r="2.75"/><path d="M1.5 13.75c.4-2.7 2.3-4.25 5-4.25.8 0 1.5.1 2.2.4M10 12.25l1.6 1.5 2.9-3.25"/>',
  author: '<path d="M10.75 2.75l2.5 2.5-8 8-3 .5.5-3zM9 4.5L11.5 7"/>',
  storyPoints: '<circle cx="8" cy="3.75" r="1.75"/><path d="M4.75 5.75h6.5l1.75 7.75H3z"/>',
  version: `${BOX}<path d="M6.5 8.5h3"/>`,
  customField7: `${BOX}<path d="M5.75 9.5l1.6 1.5 2.9-3"/>`,   // Fixed in version
  customField6: '<path d="M2.5 3.5v4.25L8.75 14 14 8.75 7.75 2.5H3.5a1 1 0 0 0-1 1z"/><circle cx="5.5" cy="5.5" r=".5"/>',   // Label
  spentTime: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75V8l2.25 1.5"/>',
  estimatedTime: '<path d="M4 2h8M4 14h8M5 2v2.25L8 8l3-3.75V2M5 14v-2.25L8 8l3 3.75V14"/>',
  remainingTime: '<path d="M8 2.25A5.75 5.75 0 1 1 2.25 8M8 4.75V8l2.25 1.5"/>',
  startDate: `${CALENDAR}<circle cx="5.5" cy="10.25" r=".75" fill="#000"/>`,
  dueDate: `${CALENDAR}<circle cx="10.5" cy="10.25" r=".75" fill="#000"/>`,
  createdAt: `${CALENDAR}<path d="M8 8.75v3M6.5 10.25h3"/>`,
  updatedAt: '<path d="M13 6.5A5.25 5.25 0 0 0 3.5 5M3 2.5v2.75h2.75M3 9.5A5.25 5.25 0 0 0 12.5 11M13 13.5v-2.75h-2.75"/>',
};
const headIconUrl = shapes => `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`)}")`;
const SORT_ARROW_PX = 20;

/** Swaps each heading that doesn't fit its column for its icon, and back. The name stays in
 *  the link, clipped, so it can be measured again and is still read aloud; a column
 *  without an icon ends in "…". Both show the full name on hover. */
function iconHeadings(table) {
  const keys = table.tHead?.querySelector('.blm-filters')?.cells;
  const range = document.createRange();
  const heads = [...(table.tHead?.rows[0].cells ?? [])].flatMap((th, i) => {
    const link = th.querySelector('.generic-table--sort-header > a');
    if (!link) return [];
    range.selectNodeContents(link);
    const text = link.textContent.trim();
    const arrow = link.classList.contains('sort') ? SORT_ARROW_PX : 0;
    // One letter is the "T" / "P" of "Type and priority as icons".
    const cut = text.length === 1 || range.getBoundingClientRect().width + arrow > link.clientWidth;
    return [{ th, cut, name: link.dataset.blmHead?.trim() ?? text, key: link.id || keys?.[i]?.dataset.blmCol }];
  });
  for (const { th, cut, name, key } of heads) {
    const icon = cut && HEAD_ICONS[key] ? key : '';
    if ((th.dataset.blmIcon ?? '') !== icon) { if (icon) th.dataset.blmIcon = icon; else delete th.dataset.blmIcon; }
    if (cut && th.title !== name) th.title = name;
  }
}

/** Two steps once the columns no longer fit: first only the titles are cut (blm-narrow);
 *  in a small pane the fields also shrink to dots and pictures (blm-tight). */
function fitTable() {
  const table = watchedBox?.querySelector('.work-package-table');
  if (!table || !watchedBox.clientWidth) return;
  const root = document.documentElement;
  // Once narrow the table is as wide as its box, so there is nothing to measure until the box changes.
  if (!root.classList.contains('blm-narrow') && table.offsetWidth > watchedBox.clientWidth + 1) root.classList.add('blm-narrow');
  root.classList.toggle('blm-tight', root.classList.contains('blm-narrow') && watchedBox.clientWidth < TIGHT_PX);
  if (root.classList.contains('blm-narrow')) iconHeadings(table);
  const filters = table.tHead?.querySelector('.blm-filters');
  if (filters && !filters.hidden) {
    const top = `${table.tHead.rows[0].offsetHeight}px`;
    for (const th of filters.cells) th.style.top = top;
  }
  tagNarrowStatus();
}

function ensureListStyles() {
  if (document.getElementById('blm-list-css')) return;
  const style = document.createElement('style');
  style.id = 'blm-list-css';
  const t = 'html.blm-narrow.blm-narrow.blm-narrow .work-package-table';
  const tight = 'html.blm-tight.blm-tight.blm-tight .work-package-table';
  const headIcon = `${t} thead th[data-blm-icon] .generic-table--sort-header`;
  const icons = `${tight} td:is(.type,.priority,.status,.assignee,.responsible,.author)`;
  const row = `${t} tbody tr.wp-table--row > td`;
  const iosType = `${tight} td.type .inline-edit--display-field[data-blm-type]`;
  const iosPrio = `${tight} td.priority .inline-edit--display-field[data-blm-i-prio]`;
  const jiraIcon = `${tight} td:is(.type,.priority):has(.blm-jx-icon):not(:has(ng-select))`;
  // Column widths in px, by the heading's sort link; the subject takes what is left.
  const cols = (scope, widths) => Object.entries(widths).map(([id, w]) => `${scope} thead th:has(a#${id}) { width:${w}px; }`).join(' ');
  const full = { id: 56, type: 110, priority: 96, status: 130, assignee: 200, responsible: 200, author: 200,
    storyPoints: 56, spentTime: 80, customField6: 150 };
  const small = { type: 40, priority: 62, status: 48, assignee: 68, responsible: 68, author: 68,
    storyPoints: 48, spentTime: 72, customField6: 130 };
  style.textContent = `
    .work-package-table tr[data-blm-q-out] { display:none !important; }
    .blm-legend { display:inline-flex; gap:12px; font-size:11px; font-weight:500; white-space:nowrap; }
    .blm-legend i { display:inline-block; width:14px; height:6px; margin-right:5px; border-radius:3px; vertical-align:middle; }
    .work-package-table:has(.blm-filters) thead tr:first-child > th:not(:first-child, :last-child) { cursor:pointer; }
    html:is([data-blm-ios-theme="dark"], [data-blm-theme="dark"], [data-blm-ui2-theme="dark"]) .work-package-table :is(col.hover, .generic-table--sort-header-outer:hover) {
      background:rgba(255,255,255,.08) !important; }
    .work-package-table .blm-filters[hidden] { display:none !important; }
    .work-package-table .blm-filters th:not(.blm-open) > * { visibility:hidden; }
    .work-package-table .blm-filters th { padding:0 4px 6px !important; height:auto !important; }
    .work-package-table .blm-filters :is(input,select) { display:block; width:100%; min-width:0; height:24px; margin:0; padding:0 4px;
      font-family:inherit; font-size:12px; font-weight:400; text-transform:none; letter-spacing:0; border:1px solid rgba(128,128,128,.35) !important;
      border-radius:6px; background:transparent; color:inherit; }
    .work-package-table .blm-filters :is(input,select).blm-on { border-color:#3b7ddd !important; box-shadow:0 0 0 1px #3b7ddd !important; }
    html:is([data-blm-ios-theme="dark"], [data-blm-theme="dark"], [data-blm-ui2-theme="dark"]) .blm-filters { color-scheme:dark; }
    html:is([data-blm-ios-theme="dark"], [data-blm-theme="dark"], [data-blm-ui2-theme="dark"]) .blm-filters option { background:#24242a; color:#eee; }
    .blm-q { flex:none; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px 12px; padding:0 8px 6px; }
    .blm-q input { height:30px; width:420px; max-width:100%; margin:0; padding:0 10px; font:inherit; font-size:13px;
      border:1px solid rgba(128,128,128,.45); border-radius:8px; background:transparent; color:inherit; }

    ${t} { table-layout:fixed !important; width:100% !important; min-width:760px;
      padding-left:4px !important; padding-right:4px !important; }
    ${t} thead th { width:72px; min-width:0 !important; max-width:none !important; height:auto !important; padding:0 4px !important; }
    ${t} thead th:first-child { width:40px; }
    ${t} thead th:last-child { width:32px; }
    ${cols(t, full)}
    ${cols(tight, small)}
    ${t} thead th:has(a#subject) { width:auto; }
    ${t} thead .generic-table--sort-header-outer { display:flex; align-items:center; padding-right:0 !important; min-width:0 !important; }
    ${t} thead .generic-table--sort-header, ${t} thead .generic-table--sort-header a {
      min-width:0 !important; white-space:nowrap !important; line-height:1.4; }
    ${t} thead .generic-table--sort-header > a { position:relative; padding-right:0 !important; overflow:hidden; text-overflow:ellipsis; }
    /* The name drops to a second line, below the clipped 16px */
    ${headIcon} > a { height:16px; text-overflow:clip; }
    ${headIcon} > a::before { content:""; display:block; width:16px; height:16px;
      background:currentColor; -webkit-mask:var(--blm-head-icon) center / contain no-repeat; mask:var(--blm-head-icon) center / contain no-repeat; }
    ${headIcon} > a.sort::after { position:absolute; left:17px; top:0; margin:0 !important; }
    /* The Jira skin centres the points and right-aligns the times */
    .blm-jira-wp th[data-blm-icon="storyPoints"] a:not(.sort)::before { margin:0 auto; }
    .blm-jira-wp th[data-blm-icon$="Time"] a:not(.sort)::before { margin-left:auto; }
    ${Object.entries(HEAD_ICONS).map(([key, shapes]) => `${t} thead th[data-blm-icon="${key}"] { --blm-head-icon:${headIconUrl(shapes)}; }`).join(' ')}
    ${t} thead op-icon { display:none !important; }
    /* One line a row: what doesn't fit ends in "…", the full value is on hover */
    ${row} { min-width:0 !important; max-width:none !important; padding-left:4px !important; padding-right:4px !important;
      white-space:nowrap !important; overflow:hidden !important; text-overflow:ellipsis !important; }
    ${t}.blm-meter-list tbody tr.wp-table--row > td.subject { padding-right:112px !important; }
    ${tight}.blm-meter-list tbody tr.wp-table--row > td.subject { padding-right:80px !important; }
    ${tight} td.subject > button.blm-meter { width:72px; }
    ${row} .wp-table--cell-container { padding-right:0 !important; }
    ${row}:last-child { padding:0 !important; text-overflow:clip !important; }
    ${row}.subject .wp-table--cell-container, ${row}.subject .inline-edit--display-field {
      max-width:100% !important; white-space:nowrap !important; overflow:hidden !important; text-overflow:ellipsis !important; }
    ${row}.subject .inline-edit--display-field { display:block !important; }
    ${row}:has(.inline-edit--active-field) { overflow:visible !important; }
    ${row} .inline-edit--active-field .ng-select { min-width:160px; }
    ${t} tbody tr[class*="sums"] > td { overflow:visible !important; white-space:nowrap; }

    /* Fields with a picture or a colour keep only that; the name is on hover */
    ${icons} .wp-table--cell-container { display:block !important; }
    ${icons} .wp-table--cell-container, ${icons} .inline-edit--display-field { padding:0 !important; margin:0 !important; }
    ${icons} .op-principal--name { display:none !important; }
    ${iosType}, ${iosType} *, ${iosPrio}, ${iosPrio} *, ${jiraIcon}, ${jiraIcon} * { font-size:0 !important; gap:0; }
    ${iosPrio} { min-height:20px; }
    ${iosType}::after { left:0 !important; }
    ${tight} td.status .inline-edit--display-field, ${tight} td.status .inline-edit--display-field * {
      font-size:0 !important; min-width:0 !important; background:transparent !important; }
    ${tight} td.status .inline-edit--display-field::after { content:""; display:inline-block; width:12px; height:12px;
      border-radius:50%; background:var(--blm-dot, #8b949e); vertical-align:middle; }`;
  document.head.append(style);
}

// Status name -> the colour OpenProject gives it. Asked once per page, when a dot first shows.
let statusColors = null;
const loadStatusColors = () => (statusColors ??= fetch('/api/v3/statuses', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
  .then(r => (r.ok ? r.json() : null))
  .then(j => new Map((j?._embedded?.elements ?? []).map(v => [v.name, v.color])))
  .catch(() => new Map()));

/** The dot's colour, and the status name on hover, for a status shrunk to a dot. */
async function tagNarrowStatus() {
  if (!document.documentElement.classList.contains('blm-tight')) return;
  const colors = await loadStatusColors();
  for (const td of document.querySelectorAll('.work-package-table td.status')) {
    const name = td.querySelector('.inline-edit--display-field')?.textContent.trim();
    if (!name || td.title === name) continue;
    td.title = name;
    td.style.setProperty('--blm-dot', colors.get(name) ?? '');
  }
}

// ─── Column filters: a second header row, over the loaded rows only ──────────
const TEXT_FILTERS = new Set(['id', 'subject']);   // typed; every other column picks a value
const colFilters = {};                             // column key -> wanted value
let openFilter = '';                               // the column whose filter was opened
// Story rows only: Sum rows carry wp-table--row too.
const STORY_ROWS = 'tbody.results-tbody > tr.wp-table--row:not(.wp-table--sums-row)';

/** What a row shows in a column, for filtering; null when the row has no such cell. */
function cellValues(row, key) {
  const cell = row.querySelector(`:scope > td.${CSS.escape(key)}`);
  if (!cell) return null;
  const field = cell.querySelector('.inline-edit--display-field') ?? cell;
  const tags = [...field.querySelectorAll('.blm-label-tag')];
  const texts = tags.length ? tags.map(t => t.textContent)
    : key.startsWith('customField') ? field.textContent.split(',')
    : [(field.querySelector('.op-principal--name') ?? field).textContent];
  return texts.map(t => t.trim() || '-');
}

function buildFilter(key, label) {
  const el = document.createElement(TEXT_FILTERS.has(key) ? 'input' : 'select');
  el.dataset.key = key;
  el.setAttribute('aria-label', `Filter by ${label}`);
  if (el.tagName === 'INPUT') { el.type = 'search'; el.placeholder = 'Filter'; el.value = colFilters[key] ?? ''; }
  el.classList.toggle('blm-on', !!colFilters[key]);
  const apply = () => {
    if (el.value) colFilters[key] = el.value; else delete colFilters[key];
    el.classList.toggle('blm-on', !!el.value);
    applyListSearch();
  };
  el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', apply);
  el.addEventListener('focus', () => { openFilter = key; showFilters(el.closest('tr')); });
  el.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key !== 'Escape') return;
    el.value = openFilter = '';
    apply();
    showFilters(el.closest('tr'));
  });
  return el;
}

/** A column's filter shows while it is open or holds a value; with none, the row goes. */
function showFilters(row) {
  for (const th of row.cells) {
    const key = th.dataset.blmCol;
    th.classList.toggle('blm-open', !!key && (key === openFilter || !!colFilters[key]));
  }
  row.hidden = !row.querySelector('.blm-open');
  const top = `${row.parentElement.rows[0].offsetHeight}px`;
  for (const th of row.cells) th.style.top = top;
  fillShown(row);
}

const fillShown = row => { for (const select of row.querySelectorAll('.blm-open > select')) fillOptions(select, row.closest('table')); };

// The header box opens that column's filter; its name still opens OpenProject's column menu.
document.addEventListener('click', (e) => {
  const th = e.target.closest?.('.work-package-table thead tr:first-child > th');
  if (!th || e.target.closest('a, input, button')) return;
  const cell = th.closest('thead').querySelector('.blm-filters')?.cells[th.cellIndex];
  const key = cell?.dataset.blmCol;
  if (!key) return;
  e.preventDefault();
  e.stopPropagation();
  openFilter = openFilter === key ? '' : key;
  showFilters(cell.parentElement);
  if (openFilter) cell.firstElementChild.focus();
}, true);

/** The values the loaded rows have in this column. Rebuilt only when they change. */
function fillOptions(select, table) {
  const key = select.dataset.key;
  const values = new Set(colFilters[key] ? [colFilters[key]] : []);
  for (const row of table.querySelectorAll(STORY_ROWS)) cellValues(row, key)?.forEach(v => values.add(v));
  const list = [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const signature = list.join('\n');
  if (select.dataset.signature === signature) return;
  select.dataset.signature = signature;
  select.replaceChildren(new Option('All', ''), ...list.map(v => new Option(v === '-' ? '(none)' : v, v)));
  select.value = colFilters[key] ?? '';
}

function ensureHeaderFilters(table) {
  const head = table.tHead;
  const first = table.querySelector(STORY_ROWS);
  if (!head || !first) return;
  // A column is named by its sort link, or (Spent time has none) by its cells' class.
  const columns = [...head.rows[0].cells].map((th, i) => {
    const link = th.querySelector('.generic-table--sort-header a[id]');
    const key = link?.id ?? [...(first.cells[i]?.classList ?? [])].find(c => !/^(wp-table|__|-|blm-|hide-)/.test(c));
    return { key: key ?? '', label: link?.textContent.trim() || th.textContent.trim() || key };
  });
  const keys = columns.map(c => c.key).join();
  let row = head.querySelector('.blm-filters');
  if (row?.dataset.keys !== keys) {
    row?.remove();
    row = head.insertRow();
    row.className = 'blm-filters';
    row.dataset.keys = keys;
    for (const { key, label } of columns) {
      const th = document.createElement('th');
      if (key) { th.dataset.blmCol = key; th.append(buildFilter(key, label)); }   // hidden together with its column
      row.append(th);
    }
    showFilters(row);
  }
  fillShown(row);
}

/** Hides loaded rows that don't match the search and the column filters, and group headers left with none. */
function applyListSearch() {
  const terms = listQuery.toLowerCase().split('+').map(t => t.trim()).filter(Boolean);
  const wanted = Object.entries(colFilters);
  const filtering = terms.length > 0 || wanted.length > 0;
  let head = null, sums = [], shown = 0;
  // A group with nothing left to show goes too, with its Sum row.
  const closeGroup = () => [head, ...sums].forEach(r => r?.toggleAttribute('data-blm-q-out', filtering && !shown));
  for (const tr of document.querySelectorAll('.work-package-table tbody.results-tbody > tr')) {
    if (tr.closest('.work-packages--details, .work-packages--show-view')) continue;
    if (tr.matches('[class*="group-header"]')) { closeGroup(); head = tr; sums = []; shown = 0; continue; }
    if (tr.matches('.wp-table--sums-row')) { sums.push(tr); continue; }
    if (!tr.matches('.wp-table--row')) continue;
    const text = tr.textContent.toLowerCase();
    const out = terms.some(t => !text.includes(t)) || wanted.some(([key, want]) => {
      const values = cellValues(tr, key);
      if (!values) return false;
      return TEXT_FILTERS.has(key) ? !values.join(' ').toLowerCase().includes(want.toLowerCase()) : !values.includes(want);
    });
    tr.toggleAttribute('data-blm-q-out', out);
    if (!out) shown++;
  }
  closeGroup();
}

/** Names the subtask meters' colours beside the search box, read off a meter so every
 *  style and theme matches. */
function ensureMeterLegend() {
  const meter = document.querySelector('.work-package-table td.subject > .blm-meter');
  const bar = document.querySelector('.blm-q');
  const old = bar?.querySelector('.blm-legend');
  if (!meter) { old?.remove(); return; }
  if (!bar || old) return;
  const legend = document.createElement('span');
  legend.className = 'blm-legend';
  legend.append('Subtasks:');
  for (const [part, name] of [['done', 'Done'], ['prog', 'In progress'], ['track', 'To do']]) {
    const item = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.style.background = getComputedStyle(meter.querySelector(`.blm-meter-${part}`)).backgroundColor;
    item.append(swatch, name);
    legend.append(item);
  }
  bar.append(legend);
}

function ensureListTools() {
  const table = document.querySelector('.work-package-table');
  if (!table || document.querySelector('.work-packages--show-view')) return;
  ensureListStyles();
  const box = table.closest('.generic-table--results-container') ?? table.parentElement;
  if (box !== watchedBox) {
    boxSize.disconnect(); boxSize.observe(box); watchedBox = box;
    document.documentElement.classList.remove('blm-narrow', 'blm-tight');
  }
  const host = table.closest('wp-table');   // the bar sits right above it, outside the table's scroll
  if (host && !host.parentElement.querySelector(':scope > .blm-q')) {
    const bar = document.createElement('div');
    bar.className = 'blm-q';
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = 'Search loaded rows, e.g. anna + bug + export';
    input.setAttribute('aria-label', 'Search the stories in this list');
    input.value = listQuery;
    input.addEventListener('input', () => { listQuery = input.value; applyListSearch(); });
    input.addEventListener('keydown', e => e.stopPropagation());
    bar.append(input);
    host.before(bar);
  }
  ensureHeaderFilters(table);
  if (listQuery || Object.keys(colFilters).length) applyListSearch();
  ensureMeterLegend();
  fitTable();
}

let ensureFrame = 0;
function ensureRowObserver() {
  // Prefer the table body; fall back to the table element or the closest generic
  // work-packages container. If none of these exist yet (Angular still booting),
  // retry on the next frame.
  const target =
    document.querySelector('.work-package-table tbody, .wp-table tbody, table.generic-table tbody') ||
    document.querySelector('.work-package-table, .wp-table, table.generic-table');
  if (!target) {
    if (!ensureFrame) ensureFrame = requestAnimationFrame(() => { ensureFrame = 0; ensureRowObserver(); });
    return;
  }

  // If we're already observing this exact node, don't rebind.
  if (tableObserver && tableObserver._target === target) return;
  tableObserver?.disconnect();

  // Schedule a decorate when:
  //  a) an entire row is added or removed (virtual scroll, group expand, query switch)
  //  b) a row's subject cell-container is added — OpenProject re-renders it when the
  //     work package is opened in the right split-view, which wipes our injected slot.
  //     reserveSlots is idempotent, so firing more often is cheap.
  const matches = (n, sel) =>
    n.nodeType === 1 && (n.matches?.(sel) || n.querySelector?.(sel));

  tableObserver = new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (matches(n, ROW_SEL) || matches(n, CELL_SEL)) return scheduleDecorate();
      }
      for (const n of r.removedNodes) {
        if (matches(n, ROW_SEL)) return scheduleDecorate();
      }
    }
  });
  tableObserver._target = target;
  tableObserver.observe(target, { childList: true, subtree: true });

  // Rows may already be populated at the moment we bind (fast initial load, or
  // Angular replacing the tbody wholesale on query switch — the new node arrives
  // with its rows already in it, so no `addedNodes` mutation ever fires). Force a
  // pass now so those rows get decorated.
  scheduleDecorate();
}

// The table itself is inside an Angular component that gets replaced on query
// switch, so re-locate its tbody when it's swapped.
let bodyFrame = 0;
let listTimer = 0;
new MutationObserver(() => {
  listTimer ||= setTimeout(() => { listTimer = 0; ensureListTools(); }, 200);
  if (bodyFrame) return;
  bodyFrame = requestAnimationFrame(() => { bodyFrame = 0; ensureRowObserver(); scheduleDetail(); ensureBurndownButton(); });
}).observe(document.body, { childList: true, subtree: true });
ensureRowObserver();
ensureListTools();

// ─── Bootstrap ───────────────────────────────────────────────────────────────

maybeSync();
scheduleDecorate();
