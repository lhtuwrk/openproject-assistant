// worklist.js — our own work-package list and story panel, shown on OpenProject's own links.
//
// content/native-boot.js frames this page over a list URL after replacing OpenProject's page, and
// keeps the address bar in step: we post { type: 'url' | 'title' | 'ready' | 'original' } to it and
// it posts { type: 'pop', path } on Back / Forward. The saved view (columns, grouping, order, sums)
// comes from the queries API, whose rows are full work packages, so a story opens from the row's
// own data; its fields come in the groups OpenProject's schema puts them in. Every column of the view
// and every field of a story is shown somewhere, and can be changed where OpenProject allows it.
// The Backlogs page and the notification centre are the same list from other sources
// (worklist-sources.js); the full story page is the sheet without the list.
//
// Two modes: the list alone, and the list with a story sheet on its right. The sheet can be dragged
// wider than the list can spare; from there on it lies over the list instead of squeezing it.
//
// Painting: render() keeps one element per story and per group and only rewrites what changed, so
// a refresh costs nothing when nothing did. flip() and makeRoom() let whatever moved glide there.

import {
  fetchWorkPackage, fetchRawWorkPackages, fetchSubtasksOf, fetchSchema, fetchWorkPackageActivities, fetchRelations, fetchAttachments, fetchWatchers, fetchEditForm,
  fetchAvailableAssignees, fetchMentionable, searchWorkPackages, fetchUserAvatar, fetchUserName, fetchBacklogBlob, fetchActiveProjects, fetchTaskTypeHref, patchWorkPackage, createWorkPackage,
  postComment, updateComment, markNotificationsRead, idFromHref, parseIsoHours, fetchTimeEntryForm, createTimeEntry, deleteTimeEntry,
} from '../shared/api.js';
import { requireHost } from '../shared/config.js';
import { cachedMe, initials, avatarHue, todayStr } from '../shared/me.js';
import { safeHtml } from '../shared/safe-html.js';
import { openEditor, prepare } from './worklist-editor.js';
import { createUploads } from './worklist-upload.js';
import { beforeStatus, RULES } from './worklist-resolve.js';
import { createNav } from './worklist-nav.js';
import { createStory } from './worklist-story.js';
import { queryView, backlogsView, inboxView, readSchema } from './worklist-sources.js';

const HOST = await requireHost();
// Any website can frame a web-accessible page: only the backlog itself may, or a click could be stolen.
if (window.parent === window || location.ancestorOrigins[0] !== HOST) throw new Error('worklist.html only runs framed by the backlog');

const $ = id => document.getElementById(id);
const tell = m => window.parent.postMessage(m, HOST);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();   // OpenProject's link titles can hold line breaks
const rich = html => safeHtml(prepare(html), HOST);   // rich text as OpenProject renders it, safe to show
const icon = (name, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#${name}"/></svg>`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Writes html into el only when it differs, and gives focus back to the same control (data-k). */
function put(el, html) {
  if (el._html === html) return false;
  const k = el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  el.innerHTML = html;
  el._html = html;
  if (k) el.querySelector(`[data-k="${k}"]`)?.focus({ preventScroll: true });
  return true;
}

// ─── Where we are ─────────────────────────────────────────────────────────────

const TABS = ['overview', 'activity', 'files', 'relations', 'watchers'];
/** Which of our pages an OpenProject URL is: a list, a story on its own (full), Backlogs, the notifications or the projects. */
function parsePath(path) {
  const u = new URL(path, HOST), p = u.pathname, tab = t => TABS.includes(t) ? t : 'overview', slug = s => s ? decodeURIComponent(s) : null;
  let m = /^((?:\/projects\/([^/]+))?\/work_packages)(?:\/(details\/)?(\d+)(?:\/([a-z_]+))?)?\/?$/.exec(p);
  if (m) return { page: 'list', base: m[1], project: slug(m[2]), wp: m[4] ?? null, tab: tab(m[5]), full: !!m[4] && !m[3], query: u.searchParams.get('query_id'), search: u.search };
  m = /^\/projects\/([^/]+)\/backlogs/.exec(p);
  if (m) return { page: 'backlogs', base: p.replace(/\/$/, ''), project: slug(m[1]), wp: /^\d+$/.exec(u.searchParams.get('story') ?? '')?.[0] ?? null, tab: 'overview', full: false, query: null, search: '' };
  m = /^\/notifications(?:\/details\/(\d+)(?:\/([a-z_]+))?)?/.exec(p);
  if (m) return { page: 'inbox', base: '/notifications', project: null, wp: m[1] ?? null, tab: tab(m[2]), full: false, query: null, search: '' };
  return { page: 'projects', base: '/projects', project: null, wp: null, tab: 'overview', full: false, query: null, search: '' };
}
let at = parsePath(new URLSearchParams(location.search).get('u'));
const fullUrl = id => `${at.page === 'list' ? at.base : '/work_packages'}/${id}/${at.tab}${at.page === 'list' ? at.search : ''}`;
const urlOf = wp => !wp ? `${at.base}${at.search}` : at.full ? fullUrl(wp) : at.page === 'backlogs' ? `${at.base}?story=${wp}` : `${at.base}/details/${wp}/${at.tab}${at.search}`;
const listOf = a => `${a.page}:${a.base}:${a.search}`;   // the list an address belongs to
const cacheKey = () => `view4:${listOf(at)}`;

// ─── State ────────────────────────────────────────────────────────────────────

let view = null;            // { name, project, columns, groupBy, groups: [{ label, count, points, ids }], total, points, pages }
const wps = new Map();      // id -> work package (rows, subtasks, and stories opened from elsewhere)
const kidsOf = new Map();   // id -> ids of its subtasks, once asked for
const schemas = new Map();  // schema href -> { names: field -> name, groups: [[name, fields]] }
const extras = new Map();   // id -> { activity, files, relations, watchers } once loaded; null = couldn't be read
const collapsed = new Set();
let filter = '';
const busy = new Map();     // id -> number of writes under way
let writes = 0;             // counts every write: a list read that started before one is out of date
let me = null;

let shown = null;   // listOf() of the list on screen
const notes = new Map();   // story id -> its unread notifications: { ids, reasons, when, by }
function useView(v) {
  view = v.view;
  shown = listOf(at);
  if (v.notes) { notes.clear(); for (const [id, n] of Object.entries(v.notes)) notes.set(id, n); }
  cells = cellsOf(view);
  for (const w of v.rows) wps.set(String(w.id), w);
  for (const [href, s] of v.schemas) schemas.set(href, s);
}

let kidsSeq = 0;
/** The subtasks of every row, in one go: for the bars in the list, and so that a story opens with them. */
async function loadKids() {
  const seq = ++kidsSeq, ids = view.groups.flatMap(g => g.ids);
  try {
    const kids = await fetchSubtasksOf(ids);
    if (seq !== kidsSeq) return;
    for (const id of ids) kidsOf.set(id, []);
    for (const k of kids) {
      if (!busy.has(String(k.id))) wps.set(String(k.id), k);
      kidsOf.get(idFromHref(k._links.parent?.href))?.push(String(k.id));
    }
    render();
    if (at.wp) paintPanel();
  } catch { /* the bars stay as they were; the story asks for its own */ }
}

let loadSeq = 0, reading = null;
/** Reads the view again. The list on screen stays until the answer is in. */
async function load({ pages = view?.pages ?? 1 } = {}) {
  if (!view && (at.full || at.page === 'projects')) return;
  const seq = ++loadSeq, before = writes;
  reading?.abort();   // also keeps this read from being answered by an older one still under way
  reading = new AbortController();
  const { signal } = reading;
  document.body.classList.add('loading');
  try {
    const v = await { list: queryView, backlogs: backlogsView, inbox: inboxView }[at.page](at, { pages, signal, known: schemas });
    if (seq !== loadSeq || before !== writes) return;   // a newer read or a write overtook it; the write reads again
    const first = !view;
    if (first) { useView(v); render(); } else flip(() => { useView(v); render(); });
    if (first) enter();
    try { sessionStorage.setItem(cacheKey(), JSON.stringify({ ...v, schemas: [...schemas] })); } catch { /* too big: only the instant repaint after F5 is lost */ }
    if (at.wp) paintPanel();
    loadKids();
    warmStatuses();
  } catch (e) {
    if (seq !== loadSeq) return;
    if (e.code === 'NOT_AUTHENTICATED') { tell({ type: 'original' }); return; }   // OpenProject shows its sign-in
    if (view) toast(`Couldn't refresh: ${e.message}`);
    else $('list').innerHTML = `<div class="empty"><p>This view didn't load: ${esc(e.message)}</p><button type="button" class="btn primary" data-act="refresh">Try again</button><button type="button" class="btn" data-act="original">Open in OpenProject</button></div>`;
  } finally {
    if (seq === loadSeq) document.body.classList.remove('loading');
  }
}

let quoteOn = true, said = null;   // Settings → Quote of the day; the quotes are content/quotes.js
function paintQuote(fresh) {
  if (fresh || !said) { const all = globalThis.__blmQuotes ?? []; said = all[Math.floor(Math.random() * all.length)] ?? null; }
  $('quote').hidden = !quoteOn || !said;
  if (said) put($('quote'), `<q title="${esc(said.quote)}">${esc(said.quote)}</q><cite>${esc(said.author)}</cite>`);
}

function start() {
  paintQuote(true);
  view = shown = null;
  document.body.dataset.page = at.page;
  nav.update(at.project);
  setFull(at.full);
  if (at.page === 'projects') { showProjects(); return; }
  if (at.full) { $('list').innerHTML = ''; showStory(at.wp); return; }   // the list is read when the reader goes back to it
  sessionStorage.setItem('last', urlOf(null));
  collapsed.clear();
  rowEls.clear(); groupEls.clear();
  filter = $('filter').value = '';
  let cached = null;
  try { cached = JSON.parse(sessionStorage.getItem(cacheKey())); } catch { /* none */ }
  if (cached) { useView(cached); render(); }
  else {
    paintHead();
    $('list').innerHTML = `<div class="ghost" aria-busy="true"><span class="sr">Loading</span>${[46, 62, 38, 55, 70, 44, 58, 36].map((w, i) => `<div style="--long:${w}%; --i:${i}"><i></i><i></i><i></i></div>`).join('')}</div>`;
  }
  showStory(at.wp);
  load();
}

// ─── Motion ───────────────────────────────────────────────────────────────────

let animations = true;   // Settings → Animations
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const still = () => !animations || reduced.matches;
const styles = getComputedStyle(document.documentElement), token = n => styles.getPropertyValue(n).trim();
const MOVE = { duration: parseFloat(token('--travel')), easing: token('--spring') };   // things that travel
const DROP = { duration: parseFloat(token('--settle')), easing: token('--bounce') };   // drops of glass

const chosenBox = bar => bar?.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
/** The chosen tab's drop flows over from where it was (`was`: that tab's box), longer and flatter on its way. */
function flowTo(bar, was) {
  const b = bar?.querySelector('[aria-selected="true"]');
  if (!b || !was || still()) return;
  const now = b.getBoundingClientRect(), x = was.left - now.left;
  if (Math.abs(x) < 1) return;
  b.animate({ transform: [`translateX(${x}px) scaleX(${was.width / now.width})`, `translateX(${x > 0 ? x * .35 : x * .65}px) scale(${1 + Math.abs(x) * .3 / now.width}, .84)`, 'none'] }, { ...DROP, pseudoElement: '::before' });
}

// Pressed glass lights up where the finger is.
document.addEventListener('pointerdown', e => {
  const b = e.target.closest?.('.btn, .round, button.box');
  if (!b) return;
  const r = b.getBoundingClientRect();
  b.style.setProperty('--px', `${e.clientX - r.left}px`);
  b.style.setProperty('--py', `${e.clientY - r.top}px`);
}, { passive: true });

/** Runs a change to the list, then lets every row and heading that ended up elsewhere glide there. `lift` rides on top. */
function flip(mutate, lift = null) {
  const list = $('list');
  if (still() || document.hidden) { mutate(); return; }
  const all = () => [...list.querySelectorAll('.row, .ghead')].filter(e => e.offsetHeight);
  const was = new Map(all().map(e => [e, e.getBoundingClientRect().top]));
  mutate();
  const { top, bottom } = list.getBoundingClientRect();
  const seen = y => y > top - 60 && y < bottom;
  const moves = all().map(e => [e, was.get(e), e.getBoundingClientRect().top]);   // read everything, then animate
  for (const [e, from, to] of moves) {
    if (from === undefined) { if (seen(to)) e.animate({ opacity: [0, 1] }, { duration: 200, easing: 'ease-out' }); continue; }
    if (from === to || (!seen(from) && !seen(to))) continue;
    const a = e.animate({ transform: [`translateY(${from - to}px)`, 'none'] }, MOVE);
    if (e.dataset.id && e.dataset.id === lift) { e.classList.add('lift'); a.onfinish = a.oncancel = () => e.classList.remove('lift'); }
  }
}

/** Goes between the two modes: the list's cards, and the values at their right edge, glide to where the new width puts them. `also`: more parts that glide. */
function makeRoom(mutate, also = []) {
  const table = $('list').querySelector('.table');
  if (still() || document.hidden || !table) { mutate(); return; }
  const { top, bottom } = $('list').getBoundingClientRect();
  const ends = [...rowEls.values()].filter(r => { const b = r.offsetHeight && r.getBoundingClientRect(); return b && b.bottom > top && b.top < bottom; }).concat(table.querySelector('.colhead')).flatMap(r => [...r.querySelectorAll('.c-status, .c-assignee, .c-priority')]);
  const parts = [...$('bar').children, table, ...also, ...ends], left = e => e.getBoundingClientRect().left;
  const was = parts.map(left);
  mutate();
  const by = parts.map((e, i) => was[i] - left(e)), whole = by[parts.indexOf(table)], shown = parts.map(e => e.offsetWidth > 0);   // all reading first: an animation in between costs a layout each
  parts.forEach((e, i) => {
    const x = ends.includes(e) ? by[i] - whole : by[i];
    if (Math.abs(x) > 1 && shown[i]) e.animate({ transform: [`translateX(${x}px)`, 'none'] }, MOVE);
  });
}

/** The one entrance: the first rows arrive in order. */
function enter() {
  if (still()) return;
  const first = [...$('list').querySelectorAll('.row')].slice(0, 14);
  first.forEach((r, i) => { r.style.setProperty('--i', i); r.classList.add('enter'); });
  setTimeout(() => first.forEach(r => r.classList.remove('enter')), 900);
}

function flash(id, cls) {
  const row = rowEls.get(id);
  if (!row) return;
  row.classList.remove('arrived', 'refused');
  row.classList.add(cls);
  setTimeout(() => row.classList.remove(cls), 1000);
}

// ─── Values ───────────────────────────────────────────────────────────────────

const DONE = new Set(['resolved', 'closed', 'done', 'rejected']);   // same names as statusTone in content/ios/ios.js
const statusTone = n => { const s = n.toLowerCase(); return DONE.has(s) ? 'done' : /progress|review|test|develop|implement/.test(s) ? 'progress' : 'todo'; };
const prioTone = n => /immediate|urgent|blocker|critical|highest/i.test(n) ? 'urgent' : /high/i.test(n) ? 'high' : 'normal';
const typeKind = n => /bug|defect/i.test(n) ? 'bug' : /story/i.test(n) ? 'story' : /epic/i.test(n) ? 'epic' : /feature/i.test(n) ? 'feature' : /task/i.test(n) ? 'task' : 'other';
const LABEL_FIELD = 'customField6';   // a comma-separated list, shown as tags
const NONE = '<span class="quiet">-</span>';

/** How a status looks: its colour and its glyph, which fills up as the work goes on. */
function look(name) {
  const n = name.toLowerCase();
  if (/reject|cancel/.test(n)) return ['stop', 's-stop'];
  if (/suspend|hold|block/.test(n)) return ['todo', 's-pause'];
  if (statusTone(n) === 'done') return ['done', 's-done'];
  if (/test|review|verif/.test(n)) return ['test', 's-test'];
  return statusTone(n) === 'progress' ? ['progress', 's-progress'] : ['todo', 's-todo'];
}
const glyph = name => { const [tone, id] = look(name); return `<svg class="st" data-tone="${tone}" aria-hidden="true"><use href="#${id}"/></svg>`; };

const titleOf = (wp, key) => clean(wp._links?.[key]?.title);
const chip = name => `<span class="chip" data-tone="${look(name)[0]}">${glyph(name)}<span class="w">${esc(name)}</span></span>`;
const tile = name => { const k = typeKind(name); return `<span class="tile" data-kind="${k}" title="${esc(name)}">${icon(`t-${k}`, '')}<span class="sr">${esc(name)}</span></span>`; };
const prio = name => { const p = prioTone(name); return `<svg class="pr" data-prio="${p}" role="img" aria-label="${esc(name)} priority"><use href="#p-${p}"/></svg>`; };

const WHEN = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });   // made once: building one takes longer than painting a story
const DAY = new Intl.DateTimeFormat([], { dateStyle: 'medium' });

/** Any column as text: a link's title, a list of them, a duration, a date, rich text or a plain value. */
function textOf(wp, key) {
  const link = wp._links?.[key];
  if (Array.isArray(link)) return link.map(l => clean(l.title)).join(', ');
  if (link?.title) return clean(link.title);
  const v = wp[key];
  if (v == null || v === '') return '';
  if (typeof v === 'object') return clean(v.raw);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (/^P(T|\d)/.test(v)) return key === 'duration' ? `${v.replace(/\D/g, '')} d` : `${Math.round(parseIsoHours(v) * 100) / 100} h`;
  if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return WHEN.format(new Date(v));
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return DAY.format(new Date(`${v}T12:00:00`));
  if (key === 'percentageDone' || key === 'derivedPercentageDone') return `${v} %`;
  return String(v);
}

const personHtml = (href, name) => {
  const id = idFromHref(href);
  loadAvatar(id);
  return `<span class="who"><span class="av" data-user="${esc(id)}" style="--hue:${avatarHue(id)}" aria-hidden="true">${esc(initials(name))}</span><span class="w">${esc(name)}</span></span>`;
};
const NOBODY = '<span class="who quiet"><span class="av none" aria-hidden="true"></span><span class="w">Unassigned</span></span>';

// ─── What can be changed ──────────────────────────────────────────────────────

const PICK = /^(Status|Priority|Type|Version|Category|User|CustomOption)$/;
const TYPED = /^(String|Integer|Float|Duration|Date)$/;
const fieldType = (wp, key) => key === 'date' ? 'Date' : schemas.get(wp._links?.schema?.href)?.types?.[key] ?? '';
const fieldName = (wp, key) => key === 'date' ? 'Date' : schemas.get(wp._links?.schema?.href)?.names?.[key] ?? key;
/** True when OpenProject lets this user change the field, and we have an editor for what it holds. */
function canEdit(wp, key) {
  const w = schemas.get(wp._links?.schema?.href)?.write;
  if (!wp._links?.updateImmediately) return false;
  if (!w) return key === 'status' || key === 'assignee';   // until the schema is in
  if (key === 'date') return !!(w.startDate || w.dueDate);
  const t = fieldType(wp, key).replace(/^\[\]/, '');
  return !!w[key] && (PICK.test(t) || TYPED.test(t) || t === 'Boolean');
}

/** A value that opens its editor when it can be changed. In the list it is reached with the pointer or S / A, not Tab. */
function editable(wp, key, html, inList, cls = 'edit') {
  if (!canEdit(wp, key)) return html;
  return `<button type="button" class="${cls}" data-edit="${key}" data-k="${key}" data-wp="${wp.id}"${inList ? ' tabindex="-1"' : ''} aria-haspopup="true" aria-label="${esc(fieldName(wp, key))}: ${esc(textOf(wp, key) || 'none')}. Change"${busy.has(String(wp.id)) ? ' aria-busy="true"' : ''}>${html}</button>`;
}
const statusHtml = (wp, inList) => editable(wp, 'status', chip(titleOf(wp, 'status')), inList);
const assigneeHtml = (wp, inList) => { const n = titleOf(wp, 'assignee'); return editable(wp, 'assignee', n ? personHtml(wp._links.assignee.href, n) : NOBODY, inList); };
const tagsHtml = wp => textOf(wp, LABEL_FIELD).split(',').map(clean).filter(Boolean).map(t => `<span class="tag">${esc(t)}</span>`).join('');

/** Done and started subtasks as a small bar with their count; hovering also tells of done ones still below 100 %, which keep the story's own progress low. */
function meterHtml(id) {
  const kids = (kidsOf.get(String(id)) ?? []).map(k => wps.get(k));
  if (!kids.length) return '';
  const tone = k => look(titleOf(k, 'status'))[0], n = kids.length;
  const done = kids.filter(k => statusTone(titleOf(k, 'status')) === 'done'), going = kids.filter(k => ['progress', 'test'].includes(tone(k))).length;
  const stale = done.filter(k => (k.percentageDone ?? 0) < 100).length;
  const say = `${done.length} of ${plural(n, 'subtask')} done${going ? `, ${going} in progress` : ''}${stale ? `. ${plural(stale, 'done subtask')} still below 100 %` : ''}`;
  return `<span class="bar2" role="img" aria-label="${say}" title="${say}"><span class="track"><i style="flex:${done.length}" data-tone="done"></i><i style="flex:${going}" data-tone="progress"></i><i style="flex:${n - done.length - going}"></i></span>${done.length}/${n}</span>`;
}

const CELL = {
  type: wp => tile(titleOf(wp, 'type')),
  id: wp => `<a href="${HOST}${urlOf(wp.id)}" tabindex="-1">${wp.id}</a>`,
  subject: wp => {
    return `<span class="nm"><a class="name" href="${HOST}${urlOf(wp.id)}" tabindex="-1" data-k="link" title="${esc(wp.subject)}">${esc(wp.subject)}</a></span>${meterHtml(wp.id)}`;
  },
  priority: wp => { const p = titleOf(wp, 'priority'); return p ? `<span class="pp">${prio(p)}<span class="w">${esc(p)}</span></span>` : ''; },
  status: wp => statusHtml(wp, true),
  assignee: wp => assigneeHtml(wp, true),
  [LABEL_FIELD]: wp => { const tags = tagsHtml(wp); return tags && `${tags}<span class="tagn">${icon('i-tag')}${tags.split('</span>').length - 1}</span>`; },
  reason: wp => { const n = notes.get(String(wp.id)); return n ? `<span class="why">${esc(n.reasons.join(', '))}</span>` : ''; },
  noticed: wp => esc(notes.get(String(wp.id))?.when ?? ''),
  read: wp => `<button type="button" class="btn icon tick" data-act="read" data-wp="${wp.id}" tabindex="-1" aria-label="Mark #${wp.id} as read" title="Mark as read">${icon('i-check')}</button>`,
};
const WHOLE = new Set(['type', 'id', 'subject', 'status', 'assignee', 'reason', 'noticed', 'read', 'project']);   // drawn as they are; other cells open an editor
/** Spent time isn't written but logged: pressing it opens the form for that. */
const logButton = (wp, html, inList) => `<button type="button" class="edit val" data-log="${wp.id}" data-k="log"${inList ? ' tabindex="-1"' : ''} aria-haspopup="true" aria-label="Spent time: ${esc(textOf(wp, 'spentTime') || 'none')}. Log time" title="Log time">${html || '<span class="add">Log</span>'}</button>`;
function cellHtml(wp, c) {
  const text = CELL[c.id] ? '' : esc(textOf(wp, c.id));
  const html = CELL[c.id]?.(wp) ?? (DATED.test(c.id) ? text.replace(/,[^,]*$/, '<span class="hour">$&</span>') : text);
  if (c.id === 'spentTime') return logButton(wp, html, true);
  return WHOLE.has(c.id) || !canEdit(wp, c.id) ? html : editable(wp, c.id, html || '<span class="add">Add</span>', true, 'edit val');
}
const RIGHT = /^(storyPoints|percentageDone)$|Time$|Costs$/;
const DATED = /^(createdAt|updatedAt)$/;
const CARD = 28;   // the card's and the row's padding
const NAME_MIN = 280, NAME_GOOD = 400;   // up to NAME_GOOD the title goes before the other columns: see plan()
const WIDTH = { type: 50, id: 66, assignee: 240, priority: 120, status: 140, storyPoints: 104, spentTime: 104, [LABEL_FIELD]: 204, createdAt: 180, updatedAt: 180, reason: 210, noticed: 180, read: 64, project: 170 };
const PERSON = new Set(['author', 'responsible']);

// Columns that can do with less: how wide they are then, in which turn they give way, and below what width their words
// are left out (a function of the longest value where only whole words will do). First versions and other short texts, a few of which can be long (turn -1), then what loses nothing (it goes
// down to its longest value, turn 0), the person last.
const BRIEF = { status: [44, 4, n => 50 + n * 7.6], priority: [44, 1, n => 38 + n * 7], [LABEL_FIELD]: [56, 2, n => 40 + n * 7], createdAt: [118, 3, 165], updatedAt: [118, 3, 165], reason: [130, 3], assignee: [56, 5, 116] };
const TEXT = /^(customField\d+|version|category|project)$/, TEXT_LEAST = 72;   // room for "26.12.C"
const NEAR = new Set(['type', 'id', 'priority', 'status', 'assignee']);   // in sight beside the title, however narrow the list
const HEAD = { status: 's-progress', priority: 'p-high', assignee: 'm-people', [LABEL_FIELD]: 'i-tag', spentTime: 'm-clock' };   // what a narrow column is headed by; the others by a short word
const headWord = c => c.id === 'storyPoints' ? 'Pts' : /^fixed in/i.test(c.title) ? 'Fixed' : '';

let cells = [];   // the view's columns in its own order, the type first as the card's picture: { id, title, w }
function cellsOf({ columns }) {
  const all = columns.map(c => ({ ...c, w: WIDTH[c.id] ?? (PERSON.has(c.id) ? 200 : 136) }));
  return [...all.filter(c => c.id === 'type'), ...all.filter(c => c.id !== 'type')];
}

// ─── Avatars and pictures ─────────────────────────────────────────────────────
// Both need the session cookie, so they are fetched, not linked.
// shortcut: their object URLs live as long as the tab; revoke old ones if long sessions grow heavy.

const sheet = new CSSStyleSheet();     // one rule per loaded avatar: every place showing that person gets it at once
const colSheet = new CSSStyleSheet();  // the columns, as a rule: a custom property on the table would restyle everything in it
colSheet.replaceSync('.colhead, .row { grid-template-columns: none; }');
document.adoptedStyleSheets = [sheet, colSheet];
const asked = new Set();
function loadAvatar(id) {
  if (!/^\d+$/.test(id) || asked.has(id)) return;
  asked.add(id);
  fetchUserAvatar(id).then(blob => { if (blob) sheet.insertRule(`.av[data-user="${id}"] { background-image: url("${URL.createObjectURL(blob)}"); color: transparent; }`); });
}

const pictures = new Map();   // path -> Promise<object URL>
function loadPictures(root) {
  for (const el of root.querySelectorAll('[data-keep-style]')) { const w = /(?:^|;)\s*width:\s*([\d.]+(?:%|px))/.exec(el.dataset.keepStyle)?.[1]; if (w) el.style.width = w; }
  for (const img of root.querySelectorAll('img[data-blob]')) {
    const path = img.dataset.blob;
    if (!img.closest('a')) { img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', `Enlarge picture${img.alt ? `: ${img.alt}` : ''}`); }
    if (!pictures.has(path)) pictures.set(path, fetchBacklogBlob(path).then(b => URL.createObjectURL(b)));
    pictures.get(path).then(url => { img.src = url; }, () => { pictures.delete(path); img.replaceWith(`[picture didn't load${img.alt ? `: ${img.alt}` : ''}]`); });
  }
}

/** The picture grows out of its place in the text, and goes back there. */
function zoom(img) {
  const dlg = $('zoom'), big = dlg.querySelector('img');
  big.src = img.src;
  dlg.showModal();
  const from = () => {
    const a = img.getBoundingClientRect(), b = big.getBoundingClientRect();
    return `translate(${a.left + a.width / 2 - b.left - b.width / 2}px, ${a.top + a.height / 2 - b.top - b.height / 2}px) scale(${a.width / b.width})`;
  };
  big.decode().catch(() => {}).then(() => { if (dlg.open && !still()) big.animate({ transform: [from(), 'none'] }, MOVE); });
  const shut = e => {
    e.preventDefault();
    dlg.onclick = dlg.oncancel = null;
    if (still()) { dlg.close(); return; }
    big.animate({ transform: ['none', from()] }, { ...MOVE, duration: 200 }).onfinish = () => dlg.close();
  };
  dlg.onclick = dlg.oncancel = shut;
}

// ─── Painting the list ────────────────────────────────────────────────────────

let burndownOn = true;   // Settings → the Burndown button
const projectUrl = () => at.project ? `${HOST}/projects/${encodeURIComponent(at.project)}` : null;
function paintHead() {
  const project = projectUrl();
  $('create').hidden = !project;
  if (project) $('create').href = `${project}/work_packages/new`;
  $('title').textContent = view?.name ?? { list: 'Work packages', backlogs: 'Backlogs', inbox: 'Notifications', projects: 'Projects' }[at.page];
  $('burndown').hidden = !burndownOn || at.page !== 'list' || !at.query || !project;
  $('readall').hidden = at.page !== 'inbox' || !view?.total;
  if (view) tell({ type: 'title', title: view.name });
  paintFlow();
}

const RANK = { done: 0, stop: 0, test: 1, progress: 2, todo: 3 };
const rank = g => RANK[look(g.label)[0]];
function flowText() {
  const say = (n, word) => `<span><b>${n}</b> ${word}</span>`, count = r => view.groups.filter(g => r.includes(rank(g))).reduce((n, g) => n + g.count, 0);
  const points = view.points == null ? '' : say(view.points, 'points');
  return view.groupBy === 'status' ? say(count([0]), 'done') + say(count([1, 2]), 'in progress') + say(count([3]), 'to do') + points : (at.page === 'inbox' ? say(view.unread, 'unread') : '') + say(view.total, view.total === 1 ? 'story' : 'stories') + points;
}
function paintFlow() {
  $('flow').hidden = !view;
  if (!view) return;
  const segs = view.groupBy === 'status' && view.total
    ? `<div class="segs" role="group" aria-label="Items per status">${[...view.groups].sort((a, b) => rank(a) - rank(b)).map(g => `<button type="button" data-jump="${esc(g.label)}" data-k="j-${esc(g.label)}" data-tone="${look(g.label)[0]}" style="flex-grow:${g.count}" aria-label="Go to ${esc(g.label)}, ${plural(g.count, 'item')}"><i></i></button>`).join('')}</div>` : '';
  put($('flow'), `<p id="flowtext">${flowText()}</p>${segs}`);
}

const rowEls = new Map();     // id -> its row element, kept for as long as the view is
const groupEls = new Map();   // label -> { el, head, rows }

function rowEl(id) {
  let el = rowEls.get(id);
  if (!el) {
    el = document.createElement('div');
    el.className = 'row';
    el.setAttribute('role', 'row');
    el.dataset.id = id;
    el.draggable = true;
    rowEls.set(id, el);
  }
  const wp = wps.get(id);
  if (put(el, cells.map(c => `<div class="cell c-${esc(c.id)}${CELL[c.id] ? '' : ' txt'}${RIGHT.test(c.id) ? ' right' : ''}" role="cell"${c.id === 'type' || c.id === 'subject' || c.id === 'read' ? '' : ` title="${esc(textOf(wp, c.id))}"`}>${cellHtml(wp, c)}</div>`).join(''))) {
    const texts = cells.map(c => textOf(wp, c.id));
    el._text = [id, wp.subject, ...texts].join(' ').toLowerCase();
    el._long = texts.map(t => t.length);
  }
  if (id === (passing ?? at.wp)) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  return el;
}

function groupEl(g) {
  let x = groupEls.get(g.label);
  if (!x) {
    x = { el: document.createElement('div'), head: document.createElement('div'), rows: document.createElement('div') };
    x.head.className = 'ghead';
    x.rows.className = 'rows';
    x.rows.setAttribute('role', 'rowgroup');
    if (g.label !== null) { x.rows.setAttribute('aria-label', g.label); x.el.append(x.head); }
    x.el.append(x.rows);
    groupEls.set(g.label, x);
  }
  return x;
}

/** Makes parent's children exactly `want`, moving as few as it can. */
function arrange(parent, want) {
  const keep = new Set(want);
  for (const c of [...parent.children]) if (!keep.has(c)) c.remove();
  want.forEach((c, i) => { if (parent.children[i] !== c) parent.insertBefore(c, parent.children[i] ?? null); });
}

const terms = () => filter.toLowerCase().split('+').map(clean).filter(Boolean);

function render() {
  paintHead();
  const list = $('list');
  if (!view.total && !view.groups.some(g => g.keep)) { list.innerHTML = `<div class="empty"><p>${at.page === 'inbox' ? 'You have read everything.' : 'No work packages match this view.'}</p></div>`; return; }
  let table = list.querySelector('.table');
  if (!table) {
    list.innerHTML = '<div class="table" role="table" aria-label="Work packages"><div class="colhead" role="row"></div><div class="sel" aria-hidden="true"></div><div class="groups"></div></div><div class="empty" id="nomatch" hidden></div><div class="more" id="more" hidden></div><p class="keys" id="keys" aria-label="Keyboard shortcuts"></p>';
    table = list.firstElementChild;
    put($('keys'), [['J', 'K', 'next, previous'], ['Enter', 'open'], ['S', 'status'], ['A', 'assignee'], ['T', 'log time'], ['O', 'full story'], ['F', 'full width'], ['/', 'filter'], ['Esc', 'close']].map(k => `<span>${k.slice(0, -1).map(x => `<kbd>${x}</kbd>`).join(' ')} ${k.at(-1)}</span>`).join(''));
  }
  put(table.querySelector('.colhead'), cells.map(c => `<div class="cell c-${esc(c.id)}${RIGHT.test(c.id) ? ' right' : ''}" role="columnheader" title="${esc(c.title)}"${headWord(c) ? ` data-word="${headWord(c)}"` : ''}${view.sorted?.[c.id] ? ` aria-sort="${view.sorted[c.id] === 'asc' ? 'ascending' : 'descending'}"` : ''}><span>${esc(c.title)}</span>${HEAD[c.id] ? icon(HEAD[c.id], 'ic head') : ''}${view.sorted?.[c.id] ? icon(view.sorted[c.id] === 'asc' ? 'i-rise' : 'i-down') : ''}</div>`).join(''));

  const need = terms();
  let shown = 0;
  arrange(table.querySelector('.groups'), view.groups.filter(g => g.ids.length || g.keep).map(g => {
    const x = groupEl(g), rows = g.ids.map(rowEl);
    let mine = 0;
    for (const r of rows) { r.hidden = !need.every(t => r._text.includes(t)); if (!r.hidden) mine++; }
    shown += mine;
    arrange(x.rows, rows);
    const open = !collapsed.has(g.label);
    x.rows.hidden = !open;
    x.el.hidden = !mine && !(g.keep && !need.length);
    x.el.dataset.group = g.label ?? '';
    x.rows.classList.toggle('void', !mine);
    if (g.label !== null) put(x.head, `<button type="button" data-group="${esc(g.label)}" data-k="group" aria-expanded="${open}">${icon('i-chevron')}${view.groupBy === 'status' ? glyph(g.label) : ''}<b>${esc(g.label)}</b><span>${need.length ? `${mine} of ${g.count}` : g.count}${g.points ? ` · ${g.points} points` : ''}${g.note ? ` · ${esc(g.note)}` : ''}</span></button>`);
    return x.el;
  }));
  cells.forEach((c, i) => { c.long = view.groups.reduce((n, g) => g.ids.reduce((m, id) => Math.max(m, rowEls.get(id)._long[i]), n), 0); });
  $('nomatch').hidden = !!shown;
  if (!shown) put($('nomatch'), `<p>No loaded row matches “${esc(filter)}”.</p><button type="button" class="btn" data-act="clear">Clear filter</button>`);
  const loaded = view.groups.reduce((n, g) => n + g.ids.length, 0);
  $('more').hidden = !view.more && loaded >= view.total;
  put($('more'), `<button type="button" class="btn" data-act="more">${view.more ? 'Load older notifications' : `Load more (${loaded} of ${view.total})`}</button>`);
  roving();
  fit(true);
}

/** Exactly one row is in the Tab order: the open story, or the first one. */
function roving() {
  const ids = order(), tab = ids.includes(at.wp) ? at.wp : ids[0];
  for (const [id, el] of rowEls) { const a = el.querySelector('[data-k="link"]'); if (a) a.tabIndex = id === tab ? 0 : -1; }
}
const order = () => view.groups.filter(g => !collapsed.has(g.label)).flatMap(g => g.ids).filter(id => rowEls.get(id)?.hidden === false);

/**
 * How the columns share the list. The title comes first, up to NAME_GOOD; then the other columns grow from their
 * least to their full width, one turn after the other; what is left is the title's again. Every width is a steady
 * function of the list's, written as CSS: while the sheet is dragged nothing jumps, and no script moves a column.
 * None is left out: what doesn't fit is scrolled to, the NEAR ones last.
 */
function plan() {
  const turn = c => c.id === 'status' && view.groupBy === 'status' ? 0.5 : BRIEF[c.id]?.[1] ?? (TEXT.test(c.id) ? -1 : 0);   // the group's name says it already
  const sum = list => list.reduce((n, c) => n + c.least, 0), rest = cells.filter(c => c.id !== 'subject'), title = rest.length < cells.length;
  for (const c of cells) c.least = /^(type|id|read)$/.test(c.id) ? c.w : Math.min(c.w, Math.round(BRIEF[c.id]?.[0] ?? Math.max(56, Math.min(TEXT.test(c.id) ? TEXT_LEAST : Infinity, 18 + c.long * 7.4))));   // 13 px Geist: about 7.4 px a character
  const all = sum(rest), far = all - sum(rest.filter(c => NEAR.has(c.id))), good = title ? NAME_GOOD : 0, min = title ? NAME_MIN : 0;
  let from = all + good;   // the room at which the next turn starts to grow
  for (const t of [...new Set(rest.map(turn))].sort((a, b) => b - a)) {
    const mine = rest.filter(c => turn(c) === t), gain = mine.reduce((n, c) => n + c.w - c.least, 0);
    for (const c of mine) { c.from = from; c.part = gain ? (c.w - c.least) / gain : 0; }
    from += gain;
  }
  colSheet.cssRules[0].style.gridTemplateColumns = cells.map(c => c.id === 'subject' ? 'minmax(0, 1fr)' : c.part ? `clamp(${c.least}px, ${c.least}px + (100% - ${c.from}px) * ${c.part.toFixed(4)}, ${c.w}px)` : `${c.least}px`).join(' ');
  return `clamp(${all + min + CARD}px, 100% + ${far}px, ${all + good + CARD}px)`;
}

/** Lays the columns out for this view, and leaves words out where a column has no room for them. */
function fit(glide = false) {
  const list = $('list'), table = list.querySelector('.table');
  if (!table || !view) return;
  const key = `${view.groupBy}|${cells.map(c => `${c.id}:${c.long}`)}`;
  if (table._key !== key || table._cells !== cells) { table._key = key; table._cells = cells; table.style.minWidth = plan(); }   // a refresh makes new columns
  const pad = getComputedStyle(list), room = Math.min(1800, list.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight)) - CARD;
  const width = c => c.id === 'subject' ? Infinity : Math.min(c.w, c.least + Math.max(0, room - c.from) * c.part);
  const words = c => { const n = BRIEF[c.id]?.[2]; return typeof n === 'function' ? Math.min(c.w, n(c.long)) : n; };
  const small = cells.filter(c => width(c) < words(c)).map(c => c.id).join(' ');
  if (table.dataset.small !== small) table.dataset.small = small;
  const heads = table.querySelector('.colhead').children;
  cells.forEach((c, i) => { if (HEAD[c.id] || headWord(c)) heads[i].classList.toggle('brief', width(c) < 18 + c.title.length * 6.6 + (view.sorted?.[c.id] ? 17 : 0)); });
  placeSel(glide);
}

/** Puts the selection behind the open story's row; `glide` when the reader moves from one to the next. */
function placeSel(glide) {
  const sel = $('list').querySelector('.sel'), row = rowEls.get(passing ?? at.wp);
  if (!sel) return;
  const h = row?.offsetHeight ?? 0, y = row?.offsetTop ?? 0, on = h > 0;
  if (on && (y !== sel._y || h !== sel._h || !sel.classList.contains('on'))) {   // already there: leave a glide under way alone
    const far = Math.abs(y - (sel._y ?? y)) > 500;
    const from = glide && !far && !still() && sel.classList.contains('on') ? new DOMMatrix(getComputedStyle(sel).transform).m42 : y;   // where it is seen now, also halfway
    sel.getAnimations().forEach(a => a.cancel());
    sel.style.setProperty('--y', `${y}px`);
    sel.style.setProperty('--h', `${h}px`);
    if (from !== y) sel.animate({ transform: [`translateY(${from}px)`, `translateY(${(from + y) / 2}px) scale(.985, ${1 + Math.min(.5, Math.abs(y - from) / h * .22)})`, `translateY(${y}px)`] }, MOVE);
    sel._y = y; sel._h = h;
  }
  sel.classList.toggle('on', on);
}

/** One story changed: its row, the panel, and its line under a parent story. */
function repaint(id) {
  if (view && rowEls.has(id)) rowEl(id);
  if (at.wp === id) { put($('acts'), actsHtml(wps.get(id))); put($('made'), madeHtml(wps.get(id))); }
  const parent = idFromHref(wps.get(id)._links.parent?.href);
  if (view && rowEls.has(parent)) rowEl(parent);   // its bar counts this one
  if (kidsOf.get(at.wp)?.includes(id)) paintKids(at.wp);
  if (shownTab() === 'relations' && extras.get(at.wp)?.relations?.some(r => r.id === id)) paintTabs();
}

// ─── The story panel ──────────────────────────────────────────────────────────

/** The four facts looked at most, as tiles; status and assignee open their menu. */
function actsHtml(wp) {
  const box = (label, value, key) => canEdit(wp, key)
    ? `<button type="button" class="box" data-edit="${key}" data-k="${key}" data-wp="${wp.id}" aria-haspopup="true"${busy.has(String(wp.id)) ? ' aria-busy="true"' : ''}><small>${label}</small>${value}${icon('i-chevron')}</button>`
    : `<div class="box"><small>${label}</small>${value}</div>`;
  const status = titleOf(wp, 'status'), who = titleOf(wp, 'assignee'), p = titleOf(wp, 'priority'), v = html => `<span class="v">${html}</span>`;
  return box('Status', v(`${glyph(status)}<span>${esc(status)}</span>`), 'status')
    + box('Assignee', v(who ? personHtml(wp._links.assignee.href, who) : NOBODY), 'assignee')
    + box('Priority', v(p ? `${prio(p)}<span>${esc(p)}</span>` : NONE), 'priority')
    + box('Story points', v(wp.storyPoints == null ? NONE : `<span>${esc(wp.storyPoints)}</span>`), 'storyPoints')
    + (wp._links.customActions?.length ? `<div class="customs">${wp._links.customActions.map(a => `<button type="button" class="btn" data-act="custom" data-href="${esc(a.href)}">${esc(clean(a.title))}</button>`).join('')}</div>` : '');
}
const IN_TILES = new Set(['status', 'assignee', 'priority', 'storyPoints']);
let showEmpty = false;

const decodeURIComponentSafe = s => { try { return decodeURIComponent(s); } catch { return s; } };

/** One field's value as html, or '' when it has none. */
function fieldHtml(wp, key) {
  if (key === LABEL_FIELD) return tagsHtml(wp);
  if (key === 'date') { const [a, b] = [textOf(wp, 'startDate'), textOf(wp, 'dueDate')]; return esc(a && !b ? `From ${a}` : b && !a ? `Until ${b}` : a === b ? a : `${a} – ${b}`); }
  if (PERSON.has(key)) { const n = titleOf(wp, key); return n ? personHtml(wp._links[key].href, n) : ''; }
  if (key === 'percentageDone' && wp[key] != null) return `<span class="meter" aria-hidden="true"><i style="transform:scaleX(${wp[key] / 100})"></i></span>${esc(textOf(wp, key))}`;
  const v = textOf(wp, key);
  return /^https?:\/\/\S+$/.test(v) ? `<a class="ell" href="${esc(v)}" title="${esc(v)}" target="_blank" rel="noopener noreferrer">${esc(decodeURIComponentSafe(v.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop()) || v)}</a>` : esc(v);
}

/** A field's value with its way to change it. A link stays a link, with a pen beside it. */
function fieldLine(wp, key, html) {
  if (key === 'spentTime') return logButton(wp, html);
  if (!canEdit(wp, key)) return html || NONE;
  return html.startsWith('<a ') ? `<span class="lnk">${html}${editable(wp, key, icon('i-pen'), false, 'edit pen')}</span>` : editable(wp, key, html || '<span class="add">Add</span>', false, 'edit val');
}

/** Every field OpenProject shows for this type, in its own groups. Those without a value wait behind one button. */
function fieldsHtml(wp) {
  const s = schemas.get(wp._links.schema?.href);
  if (!s) return '';
  let empty = 0;
  const groups = s.groups.map(([name, keys]) => {
    const rows = keys.filter(k => !IN_TILES.has(k)).map(k => [k, fieldHtml(wp, k)]);
    empty += rows.filter(([, v]) => !v).length;
    const shown = rows.filter(([, v]) => v || showEmpty);
    return shown.length ? `<section><h4>${esc(name)}</h4><dl class="facts">${shown.map(([k, v]) => `<div><dt>${esc(fieldName(wp, k))}</dt><dd>${fieldLine(wp, k, v)}</dd></div>`).join('')}</dl></section>` : '';
  }).join('');
  return `${groups}${empty ? `<button type="button" class="link" data-act="empty" data-k="empty" aria-expanded="${showEmpty}">${showEmpty ? 'Hide' : 'Show'} ${plural(empty, 'empty field')}</button>` : ''}`;
}

/** Where the story belongs, and who wrote it when. */
function madeHtml(wp) {
  const up = wp._links.parent, can = wp._links.changeParent;
  const part = up?.href ? `<span>Part of <button type="button" class="link" data-open="${esc(idFromHref(up.href))}" data-k="parent">${esc(clean(up.title) || `#${idFromHref(up.href)}`)}</button>${can ? ` <button type="button" class="link" data-act="parent" data-k="reparent" aria-haspopup="true">Change</button>` : ''}</span>`
    : can ? '<span><button type="button" class="link" data-act="parent" data-k="reparent" aria-haspopup="true">Set parent</button></span>' : '';
  return `${part}<span>Created by ${esc(titleOf(wp, 'author') || 'unknown')} on ${esc(textOf(wp, 'createdAt'))}</span><span>Updated ${esc(textOf(wp, 'updatedAt'))}</span>`;
}

function paintPanel() {
  const id = at.wp, wp = wps.get(id);
  put($('pid'), `<button type="button" data-act="copy" data-k="copy" title="Copy link">#${id}</button>`);
  $('pfull').href = `${HOST}${fullUrl(id)}`;
  $('plog').disabled = $('extra').disabled = !wp;
  const ids = view ? order() : [], i = ids.indexOf(id);
  $('ptop').querySelector('[data-act="prev"]').disabled = i < 1;
  $('ptop').querySelector('[data-act="next"]').disabled = i < 0 || i === ids.length - 1;
  $('psubject').textContent = $('ptitle').textContent = wp?.subject ?? 'Loading…';
  $('psubject').title = wp?.subject ?? '';
  put($('where'), wp ? editable(wp, 'type', esc(titleOf(wp, 'type')), false, 'edit val') : '');
  $('retitle').hidden = !wp?._links.updateImmediately;
  if (at.full) tell({ type: 'title', title: wp ? `#${id} ${wp.subject}` : `#${id}` });
  paintTabs();
  if (!wp) { for (const x of ['made', 'acts', 'fields', 'desc', 'kids']) put($(x), ''); return; }
  put($('made'), madeHtml(wp));
  put($('acts'), actsHtml(wp));
  put($('fields'), fieldsHtml(wp));
  const schema = wp._links.schema?.href;
  if (schema && !schemas.has(schema)) fetchSchema(schema).then(s => { schemas.set(schema, readSchema(s)); if (at.wp === id) paintPanel(); }, () => {});
  if (!$('desc').querySelector('.editor') && put($('desc'), `<h3>Description${canWrite(wp) ? `<button type="button" class="link" data-act="describe" data-k="describe">Edit</button>` : ''}</h3><div class="rich${canWrite(wp) ? ' can' : ''}">${rich(wp.description?.html) || `<p class="quiet">${canWrite(wp) ? 'Click to write a description.' : 'No description.'}</p>`}</div>`)) loadPictures($('desc'));
  paintKids(id);
}

function paintKids(id) {
  if (at.wp !== id) return;
  put($('addkid'), wps.get(id)?._links.addChild ? `<form class="addkid" data-form="kid"><label class="field">${icon('i-plus')}<input name="subject" placeholder="Add a subtask, then Enter" aria-label="New subtask" autocomplete="off"><button type="button" class="link" data-act="adopt" data-k="adopt" aria-haspopup="true" title="Make an existing story a subtask of this one">Add existing</button></label></form>` : '');
  if (rows.dragging()) return;   // drawn again once the row is let go
  const kids = rows.orderedKids(id, (kidsOf.get(id) ?? []).map(k => ({ id: k }))).map(k => wps.get(k.id)).filter(Boolean);
  if (!kids.length) { put($('kids'), wps.get(id)?._links.addChild ? '<h3>Subtasks</h3>' : ''); return; }
  const done = kids.filter(k => statusTone(titleOf(k, 'status')) === 'done').length;
  if (!$('kidlist')) put($('kids'), '<h3><span id="kidcount"></span><span class="meter" aria-hidden="true"><i></i></span></h3><ul class="kids" id="kidlist"></ul>');
  $('kidcount').textContent = `Subtasks · ${done} of ${kids.length} done`;
  $('kids').querySelector('.meter i').style.transform = `scaleX(${done / kids.length})`;
  const list = $('kidlist'), a = document.activeElement, held = list.contains(a) && a.matches('.blm-jx-reorder') ? a.dataset.kid : null;
  $('kids').dataset.wp = id;
  const drawn = put(list, kids.map(k => `<li data-row="${k.id}"${statusTone(titleOf(k, 'status')) === 'done' ? ' class="past"' : ''}>${tile(titleOf(k, 'type'))}<button type="button" class="t" data-open="${k.id}" data-k="k-${k.id}"><small>${k.id}</small> ${esc(k.subject)}</button>${assigneeHtml(k)}${statusHtml(k)}<span class="ways">${k._links.delete ? crossHtml('unkid', 'kid', k.id, `Delete #${k.id}`) : ''}</span></li>`).join(''));
  if (!drawn || kids.length < 2) return;
  kids.forEach((k, i) => list.children[i].querySelector('.ways').prepend(rows.reorderHandle({ id: String(k.id), subject: k.subject }, i, kids.length)));
  if (held) list.querySelector(`.blm-jx-reorder[data-kid="${held}"]`)?.focus({ preventScroll: true });
}
/** Subtasks in the reader's own order, the same as in the other styles: OpenProject keeps none, so it stays in this browser. */
const rows = globalThis.blmChildRows.create({ apiBase: HOST, writeHeaders: () => ({}), onChange: () => { if (at.wp) paintKids(at.wp); } });
const crossHtml = (act, key, value, label) => `<button type="button" class="x" data-act="${act}" data-${key}="${esc(value)}" aria-label="${esc(label)}" title="${esc(label)}">${icon('i-close')}</button>`;

// ─── The sheet's tabs ─────────────────────────────────────────────────────────

const TAB_NAME = { overview: 'Overview', activity: 'Activity', files: 'Files', relations: 'Relations', watchers: 'Watchers' };
let trio = false;   // the full story in three columns: text, fields, and one of the other tabs beside them
const shownTab = () => trio && at.tab === 'overview' ? 'activity' : at.tab;
function paintTabs() {
  const x = extras.get(at.wp), now = shownTab();
  put($('tabs'), TABS.filter(t => !trio || t !== 'overview').map(t => `<button type="button" role="tab" id="tab-${t}" data-tab="${t}" data-k="tab-${t}" aria-selected="${t === now}" tabindex="${t === now ? 0 : -1}">${TAB_NAME[t]}${t !== 'overview' && x?.[t] ? ` <span>${x[t].length}</span>` : ''}</button>`).join(''));
  $('overview').hidden = !trio && now !== 'overview';
  $('pane').hidden = now === 'overview';
  paintComposer();
  if (now === 'overview') return;
  $('pane').setAttribute('aria-labelledby', `tab-${now}`);
  const list = x?.[now];
  if ($('panelist').querySelector('.editor')) return;   // a comment is being changed
  if (put($('panelist'), !x ? '<p class="note" aria-busy="true">Loading…</p>' : list === null ? `<p class="note">${TAB_NAME[now]} couldn't be read.</p>` : `${PANE_TOP[now]?.(wps.get(at.wp)) ?? ''}${list.length ? PANE[now](list, wps.get(at.wp)) : `<p class="note">${NOTHING[now]}</p>`}`)) loadPictures($('panelist'));
}
new ResizeObserver(([e]) => {
  const on = at.full && e.contentRect.width >= 1280;
  if (on === trio) return;
  trio = on;
  document.body.classList.toggle('trio', on);
  if (at.wp) paintTabs();
}).observe($('pscroll'));

const PANE_TOP = {
  files: wp => wp?._links.addAttachment ? `<label class="dropzone"><input type="file" multiple data-upload data-k="upload" class="sr">${icon('i-rise')}<span><b>Choose files</b> or drop them anywhere on this story</span></label>` : '',
  relations: wp => wp?._links.addRelation ? `<p class="tops"><button type="button" class="btn" data-act="relate" data-k="relate" aria-haspopup="true">${icon('i-plus')}Add a relation</button></p>` : '',
  watchers: wp => { const l = wp?._links ?? {}; return l.watch || l.unwatch || l.addWatcher ? `<p class="tops">${l.unwatch || l.watch ? `<button type="button" class="btn" data-act="watch" data-k="watch">${l.unwatch ? 'Stop watching' : 'Watch this story'}</button>` : ''}${l.addWatcher ? `<button type="button" class="btn" data-act="addwatcher" data-k="addwatcher" aria-haspopup="true">${icon('i-plus')}Add someone</button>` : ''}</p>` : ''; },
};
const drafts = new Map();   // "c" or "d" + story id, or "e" + comment id -> a new comment, description or changed comment not saved yet: { html } or { raw }
const NOTHING = { activity: 'Nothing has happened here yet.', files: 'No files.', relations: 'No relations.', watchers: 'Nobody is watching.' };
const RELATION = { relates: 'Relates to', duplicates: 'Duplicates', duplicated: 'Duplicated by', blocks: 'Blocks', blocked: 'Blocked by', precedes: 'Precedes', follows: 'Follows', includes: 'Includes', partof: 'Part of', requires: 'Requires', required: 'Required by' };
const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const face = (user, name) => { loadAvatar(String(user)); return faceHtml(user, name); };
const faceHtml = (user, name) => `<span class="av" data-user="${esc(user)}" style="--hue:${avatarHue(user)}" aria-hidden="true">${esc(initials(name))}</span>`;
const ACTIVITY_KEY = '__blm_activity_filter', ACTIVITY_ON = '__blm_activity_filter_on';   // the same choice as on OpenProject's own page
let shows = { tab: 'all', hideAuto: true }, showsOn = true;
const isComment = c => !!c.html && !c.auto;
/** All, only what people wrote, or only what changed; OpenProject's own "updated automatically" notes apart. */
function activityHtml(list) {
  if (!showsOn) return entries(list);
  const auto = list.filter(c => c.auto).length, kept = shows.hideAuto ? list.filter(c => !c.auto) : list;
  const by = { all: kept, comments: kept.filter(isComment), history: kept.filter(c => c.changes.length) };
  const bar = `<div class="shows"><div class="tabs" role="group" aria-label="Show">${[['all', 'All'], ['comments', 'Comments'], ['history', 'History']].map(([k, t]) => `<button type="button" data-shows="${k}" data-k="shows-${k}" aria-pressed="${k === shows.tab}" aria-selected="${k === shows.tab}">${t} <span>${by[k].length}</span></button>`).join('')}</div>${auto ? `<label class="check"><input type="checkbox" data-auto data-k="auto"${shows.hideAuto ? ' checked' : ''}>Hide automatic updates (${auto})</label>` : ''}</div>`;
  const now = by[shows.tab] ?? kept;
  return bar + (now.length ? entries(shows.tab === 'history' ? now.map(c => ({ ...c, html: '' })) : shows.tab === 'comments' ? now.map(c => ({ ...c, changes: [] })) : now) : `<p class="note">${shows.tab === 'comments' ? 'No comments yet.' : shows.tab === 'history' ? 'Nothing has changed yet.' : 'Only automatic updates so far.'}</p>`);
}
function setShows(to) {
  dropRecomment();
  shows = { ...shows, ...to };
  chrome.storage.local.set({ [ACTIVITY_KEY]: shows }).catch(() => {});
  const bar = () => $('panelist').querySelector('.shows .tabs'), was = chosenBox(bar());
  paintTabs();
  flowTo(bar(), was);
}
const entries = list => list.map(c => `<article class="comment${c.html ? '' : ' small'}">${face(c.user, c.by)}<div class="by"><b>${esc(c.by)}</b><time class="quiet" datetime="${esc(c.at)}">${esc(textOf(c, 'at'))}</time>${c.can && c.html ? `<button type="button" class="link" data-act="recomment" data-comment="${c.id}" data-k="c-${c.id}" aria-label="Edit this comment">Edit</button>` : ''}${c.html && !c.auto && wps.get(at.wp)?._links.addComment ? `<button type="button" class="link" data-act="quote" data-comment="${c.id}" data-k="q-${c.id}" aria-label="Quote this comment">Quote</button>` : ''}</div>${c.html ? `<div class="rich">${c.html}</div>` : ''}${c.changes.length ? `<ul class="changes">${c.changes.map(d => `<li>${d}</li>`).join('')}</ul>` : ''}</article>`).join('');
const PANE = {
  activity: activityHtml,
  files: list => `<ul class="files">${list.map(a => { const pic = a.type.startsWith('image/'); return `<li>${pic ? `<span class="rich"><img data-blob="${esc(a.href)}" alt="${esc(a.name)}"></span>` : `<span class="doc">${icon('i-file')}</span>`}${a.deletable ? crossHtml('unfile', 'file', a.id, `Delete ${a.name}`) : ''}<a href="${HOST}${esc(a.href)}" target="_blank" rel="noopener">${esc(a.name)}</a><small>${[size(a.size), clean(a.author), a.created && DAY.format(new Date(a.created))].filter(Boolean).map(esc).join(' · ')}</small></li>`; }).join('')}</ul>`,
  relations: list => Object.entries(Object.groupBy(list, r => r.kind)).map(([kind, rs]) => `<h4>${esc(kind)}</h4><ul class="kids">${rs.map(r => { const w = wps.get(r.id); return `<li>${w ? tile(titleOf(w, 'type')) : ''}<button type="button" class="t" data-open="${esc(r.id)}" data-k="r-${esc(r.id)}" title="${esc(w?.subject ?? r.title)}"><small>${esc(r.id)}</small> ${esc(w?.subject ?? r.title)}</button>${w ? statusHtml(w) : ''}${r.deletable ? crossHtml('unrelate', 'rel', r.rid, `Remove the relation to #${r.id}`) : ''}</li>`; }).join('')}</ul>`).join(''),
  watchers: (list, wp) => `<ul class="kids people">${list.map(w => `<li>${personHtml(w._links.self.href, clean(w.name))}${wp?._links.removeWatcher ? crossHtml('unwatcher', 'watcher', w.id, `${clean(w.name)} stops watching`) : ''}</li>`).join('')}</ul>`,
};

function showTab(tab, focus) {
  if (tab === shownTab()) return;
  dropRecomment();
  const was = chosenBox($('tabs')), side = Math.sign(TABS.indexOf(tab) - TABS.indexOf(shownTab()));
  at.tab = tab;
  paintTabs();
  flowTo($('tabs'), was);
  if (focus) $(`tab-${tab}`).focus();
  if (!still()) $(shownTab() === 'overview' ? 'overview' : 'panelist').animate({ opacity: [0, 1], transform: [`translateX(${side * 28}px)`, 'none'] }, MOVE);
  tell({ type: 'url', path: urlOf(at.wp), replace: true });
}
$('tabs').addEventListener('keydown', e => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (d) { e.preventDefault(); const all = TABS.filter(t => !trio || t !== 'overview'); showTab(all[onward(all.indexOf(shownTab()), d, all.length, e.repeat)], true); }
});

new IntersectionObserver(([e]) => $('ptop').classList.toggle('scrolled', !e.isIntersecting && e.boundingClientRect.top < e.rootBounds?.bottom), { root: $('pscroll') }).observe($('psubject'));

const names = new Map();   // user href -> Promise<name>
const nameOf = href => { if (!names.has(href)) names.set(href, fetchUserName(idFromHref(href))); return names.get(href); };

const loadingExtras = new Map();   // id -> Promise, so resting on a row and then opening it asks once
/** What the tabs show. Each part that can't be read is left out alone. */
function loadExtras(id) {
  if (loadingExtras.has(id)) return loadingExtras.get(id);
  const or = p => p.catch(() => null);
  const run = (async () => {
    const [activity, files, relations, watchers] = await Promise.all([
      or(fetchWorkPackageActivities(id).then(all => Promise.all(all.reverse().map(async c => {
        const href = c._links?.user?.href, user = idFromHref(href);
        loadAvatar(user);
        return { id: c.id, can: !!c._links?.update, raw: c.comment?.raw ?? '', source: c.comment?.html ?? '', by: (href && await nameOf(href)) || 'Unknown', user, at: c.createdAt, auto: /^[\s_*]*updated automatically\b/i.test(c.comment?.raw ?? ''), html: (c.comment?.raw ?? '').trim() ? rich(c.comment.html) : '', changes: (c.details ?? []).map(d => safeHtml(d.html, HOST)) };
      })))),
      or(fetchAttachments(id)),
      or(fetchRelations(id).then(async all => {
        const far = [...new Set(all.map(r => idFromHref((idFromHref(r._links.from.href) === id ? r._links.to : r._links.from).href)))].filter(x => !wps.has(x));
        if (far.length) for (const w of await fetchRawWorkPackages(far).catch(() => [])) wps.set(String(w.id), w);   // for their status
        return all;
      }).then(all => all.map(r => {
        const mine = idFromHref(r._links.from.href) === id, other = mine ? r._links.to : r._links.from;
        const kind = mine ? r.type : r.reverseType ?? r.type;
        return { kind: RELATION[kind] ?? r.name ?? kind, type: kind, rid: r.id, description: r.description, deletable: !!r._links.delete, id: idFromHref(other.href), title: clean(other.title) };
      }))),
      or(fetchWatchers(id)),
    ]);
    extras.set(id, { activity, files, relations, watchers });
    if (!kidsOf.has(id)) {
      const kids = await or(fetchSubtasksOf([id]));
      if (kids) { for (const k of kids) if (!busy.has(String(k.id))) wps.set(String(k.id), k); kidsOf.set(id, kids.map(k => String(k.id))); }
    }
    loadingExtras.delete(id);
    if (at.wp === id) { paintTabs(); paintKids(id); }
  })();
  loadingExtras.set(id, run);
  return run;
}

// ─── Opening a story ──────────────────────────────────────────────────────────

let extrasTimer = 0;
/** Shows a story beside the list (or, with null, the list alone). */
function showStory(id) {
  const was = at.wp, panel = $('panel'), opening = !$('split').classList.contains('open');
  const ids = view ? order() : [], down = ids.indexOf(id) >= ids.indexOf(was);
  endPass();
  at.wp = id;
  rowEls.get(was)?.removeAttribute('aria-current');
  clearTimeout(extrasTimer);
  $('desc').querySelector('.editor')?.remove();   // an editor belongs to the story it was opened on; what was written stays in drafts
  delete $('desc')._html;
  dropRecomment();
  if (!id) { if (!opening) closeSheet(); placeSel(false); if (view) roving(); return; }
  rowEls.get(id)?.setAttribute('aria-current', 'true');
  if (opening) {
    panel.getAnimations().forEach(a => a.cancel());
    makeRoom(() => { panel.hidden = false; $('split').classList.add('open'); document.body.classList.add('open'); paintPanel(); fit(); });   // all changes first, then measured once
  } else paintPanel();
  $('pscroll').scrollTop = 0;   // a hidden sheet comes back where it was left
  if (opening && !still() && !at.full) {
    panel.animate({ transform: ['translateX(38%) scale(.94)', 'none'] }, MOVE);
    panel.animate({ opacity: [0, 1] }, { duration: 160, easing: 'ease-out' });
  }
  else if (was !== id && !still()) $('pbody').animate({ opacity: [0, 1], transform: [`translateY(${down ? 22 : -22}px)`, 'none'] }, MOVE);
  placeSel(true);
  if (view) roving();
  if (!wps.has(id)) {
    fetchWorkPackage(id).then(wp => { wps.set(id, wp); if (at.wp === id) paintPanel(); },
      e => { if (at.wp === id) { $('psubject').textContent = $('ptitle').textContent = `#${id} didn't load`; put($('desc'), `<p class="note">${esc(e.message)}</p>`); } });
  }
  extrasTimer = setTimeout(() => loadExtras(id), was && was !== id ? 120 : 0);   // holding J doesn't ask for every story it passes
}

function closeSheet() {
  const panel = $('panel');
  makeRoom(() => { $('split').classList.remove('open'); document.body.classList.remove('open'); fit(); });
  if (still()) { panel.hidden = true; return; }
  panel.animate({ opacity: [1, 0], transform: ['none', 'translateX(38%) scale(.94)'] }, { duration: 220, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' }).onfinish = e => { panel.hidden = true; e.target.cancel(); };
}

function go(id, { replace = false } = {}) {
  if (id === at.wp) return;
  showStory(id);
  tell({ type: 'url', path: urlOf(id), replace });
}

const seeRow = id => {
  const list = $('list'), x = list.scrollLeft;
  rowEls.get(id)?.scrollIntoView({ block: 'nearest' });
  list.scrollLeft = x;   // up and down only: a row is often wider than the list
};
const focusRow = id => {
  rowEls.get(id)?.querySelector('[data-k="link"]')?.focus({ preventScroll: true });
  seeRow(id);
};

// ─── A story on its own ───────────────────────────────────────────────────────

function setFull(on) {
  at.full = on;
  document.body.classList.toggle('full', on);
}

/** The story alone, on OpenProject's own full-page address. */
function openFull(id) {
  if (at.full && id === at.wp) return;
  const was = at.wp, panel = $('panel'), from = !panel.hidden && !at.full && panel.getBoundingClientRect();
  setFull(true);
  $('backto').textContent = view?.name ?? 'Work packages';
  if (id === was) paintPanel(); else showStory(id);
  if (!still() && from) { const to = panel.getBoundingClientRect(); panel.animate({ transform: [`translate(${from.left - to.left}px, ${from.top - to.top}px)`, 'none'] }, MOVE); }
  else if (!still()) $('pbody').animate({ opacity: [0, 1], transform: ['translateY(28px)', 'none'] }, MOVE);
  tell({ type: 'url', path: urlOf(id) });
}

/** Back beside its list; a story opened by its address goes to the last list seen in this tab, or the project's own. */
function leaveFull() {
  const id = at.wp;
  setFull(false);
  if (view) { showStory(id); fit(); placeSel(false); focusRow(id); if (!still()) $('split').animate({ opacity: [0, 1], transform: ['scale(.985)', 'none'] }, MOVE); tell({ type: 'title', title: view.name }); }
  else { at = { ...parsePath(sessionStorage.getItem('last') ?? at.base), wp: id, tab: at.tab }; start(); }
  tell({ type: 'url', path: urlOf(id) });
}

function closeStory() {
  if (at.full) { leaveFull(); return; }
  const id = at.wp;
  go(null);
  if (id) focusRow(id);
}

// While J, K or an arrow is held down, only the mark moves and the panel says which story it is on. The story is drawn
// and fetched where it stops: when the key is let go, another is pressed, or none came for a moment.
let passing = null, passTimer = 0;
function pass(id) {
  rowEls.get(passing ?? at.wp)?.removeAttribute('aria-current');
  passing = id;
  rowEls.get(id)?.setAttribute('aria-current', 'true');
  seeRow(id);        // what measures comes before what writes: this runs 30 times a second
  placeSel(false);
  $('split').classList.add('passing');
  put($('pid'), `#${id}`);
  $('psubject').textContent = $('ptitle').textContent = wps.get(id)?.subject ?? '';
  clearTimeout(passTimer);
  passTimer = setTimeout(land, 400);   // letting go lands at once; this is for a key-up that never comes
}
function endPass() {
  if (!passing) return;
  clearTimeout(passTimer);
  rowEls.get(passing)?.removeAttribute('aria-current');
  passing = null;
  $('split').classList.remove('passing');
}
function land() {
  const id = passing;
  if (!id) return;
  endPass();
  if (id !== at.wp) go(id, { replace: true });
  else { rowEls.get(id)?.setAttribute('aria-current', 'true'); paintPanel(); }   // back where it began
  focusRow(id);
}

/** To the next or previous story: opens it while the panel is open, otherwise only moves the focus. */
function step(d, held) {
  if (!view) return;
  const ids = order(), here = passing ?? at.wp ?? document.activeElement?.closest('.row')?.dataset.id;
  const i = ids.indexOf(here), next = ids[i < 0 ? 0 : i + d];
  if (!next) return;
  if (held && at.wp) { pass(next); return; }
  if (at.wp) go(next, { replace: true });
  focusRow(next);
}

function jump(label) {
  if (collapsed.delete(label)) render();
  const x = groupEls.get(label);
  if (!x) return;
  const top = x.el.offsetTop;
  $('list').scrollTo({ top, behavior: still() ? 'auto' : 'smooth' });
  x.head.querySelector('button').focus({ preventScroll: true });
}

// ─── Changing a value ─────────────────────────────────────────────────────────

const people = new Map();   // project id -> Promise<assignees>
const forms = new Map();    // flowKey -> Promise<{ field: { type, required, options, from } }>: one per project, type and status

const FLOW_KEY = '__blm_status_flow';   // { "<project>:<type>:<status>": { at, to: [[href, name]] } }: where a story may go from each status
const FLOW_FRESH = 864e5;
let flow = {};
const flowKey = wp => [wp._links.project, wp._links.type, wp._links.status].map(l => idFromHref(l?.href)).join(':');

/** What OpenProject would accept for a story like this one. Its status list is kept for the next visits. */
function formOf(wp) {
  const key = flowKey(wp);
  if (!forms.has(key)) {
    forms.set(key, fetchEditForm(wp.id).then(({ schema }) => {
      const form = Object.fromEntries(Object.entries(schema).filter(([, v]) => v?.type).map(([k, v]) => [k, {
        type: v.type, required: v.required === true, from: v._links?.allowedValues?.href ?? null,
        options: v._embedded?.allowedValues?.map(o => ({ href: o._links?.self?.href ?? o.href, title: clean(o.name ?? o.value ?? o.title) })) ?? null,
      }]));
      if (form.status?.options) {
        flow[key] = { at: Date.now(), to: form.status.options.map(o => [o.href, o.title]) };
        chrome.storage.local.set({ [FLOW_KEY]: flow }).catch(() => {});
      }
      return form;
    }).catch(e => { forms.delete(key); throw e; }));
  }
  return forms.get(key);
}

/**
 * The statuses this story may go to: at once when a story of the same project, type and status was
 * asked about before. The workflow can differ for a story's author or assignee; OpenProject has the
 * last word, and a refusal asks again.
 */
function statusesFor(wp) {
  const known = flow[flowKey(wp)];
  if (!known) return formOf(wp).then(f => f.status?.options ?? []);
  if (Date.now() - known.at > FLOW_FRESH) formOf(wp).catch(() => {});   // shown from memory, renewed for the next time
  return known.to.map(([href, title]) => ({ href, title }));
}

let warming = 0;
/** Asks once for every status in the list that isn't known yet, one at a time and out of the way, so that the first menu is instant too. */
async function warmStatuses() {
  const run = ++warming, seen = new Set();
  for (const id of view.groups.flatMap(g => g.ids)) {
    const wp = wps.get(id), key = flowKey(wp);
    if (seen.has(key) || !wp._links.updateImmediately) continue;
    seen.add(key);
    if (flow[key] && Date.now() - flow[key].at < FLOW_FRESH) continue;
    await new Promise(r => requestIdleCallback(r, { timeout: 2000 }));
    if (run !== warming) return;
    await formOf(wp).catch(() => {});
  }
}

const optionHtml = (type, o) => type === 'Status' ? `${glyph(o.title)}<span>${esc(o.title)}</span>` : type === 'User' ? personHtml(o.href, o.title) : type === 'Priority' ? `${prio(o.title)}<span>${esc(o.title)}</span>` : `<span>${esc(o.title)}</span>`;
async function optionsFor(wp, key) {
  const type = fieldType(wp, key).replace(/^\[\]/, '') || (key === 'status' ? 'Status' : 'User');
  const dress = list => list.map(o => ({ ...o, html: optionHtml(type, o) }));
  if (type === 'Status') return dress(await statusesFor(wp));
  if (type === 'User') {
    const project = idFromHref(wp._links.project.href);
    if (!people.has(project)) people.set(project, fetchAvailableAssignees(project).catch(e => { people.delete(project); throw e; }));
    const all = dress((await people.get(project)).map(u => ({ href: u.href, title: clean(u.name) })));
    const mine = all.findIndex(o => idFromHref(o.href) === String(me?.id));
    return [...(mine >= 0 ? all.splice(mine, 1) : []), { href: null, title: 'Unassigned', html: NOBODY }, ...all];
  }
  const field = (await formOf(wp))[key];
  if (!field?.options) throw new Error('OpenProject gave no choices for this field.');
  return [...(field.required ? [] : [{ href: null, title: 'None', html: '<span class="quiet">None</span>' }]), ...dress(field.options)];
}

/** Opens the menu at an anchor; returns the function that puts it right again once its content has grown. */
function showMenu(anchor) {
  const menu = $('menu'), a = anchor.getBoundingClientRect();
  let from = '';
  const place = () => {
    const h = menu.offsetHeight, up = a.bottom + h + 16 > innerHeight && a.top > h;
    const x = Math.max(8, Math.min(a.left, innerWidth - menu.offsetWidth - 8));
    const y = up ? a.top - h - 6 : Math.max(8, Math.min(a.bottom + 6, innerHeight - h - 8));
    const ox = Math.max(0, a.left + a.width / 2 - x), oy = up ? h : 0, sx = Math.min(1, Math.max(.2, a.width / menu.offsetWidth)), sy = Math.min(1, Math.max(.1, a.height / h));
    menu.style.setProperty('--from', `${ox}px ${up ? '100%' : '0'}`);
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    from = `translate(${a.left - x - ox * (1 - sx)}px, ${a.top - y - oy * (1 - sy)}px) scale(${sx}, ${sy})`;   // the shape of what was pressed
  };
  menu.showPopover();
  place();
  if (!still()) {   // the glass grows out of the button
    menu.animate({ transform: [from, 'none'] }, DROP);
    menu.animate({ opacity: [0, 1] }, { duration: 140, easing: 'ease-out' });
    for (const c of menu.children) c.animate({ opacity: [0, 0, 1] }, { duration: 260, easing: 'ease-out' });
  }
  return place;
}

/** The right editor for a field: a list to pick from, or something to type in. */
async function openMenu(anchor) {
  const { edit: key, wp: id } = anchor.dataset, wp = wps.get(id), type = fieldType(wp, key);
  if (type === 'Boolean') { pick(anchor, id, key, [true, false].map(v => ({ value: v, title: v ? 'Yes' : 'No', html: `<span>${v ? 'Yes' : 'No'}</span>` })), wp[key] === true); return; }
  if (TYPED.test(type)) { typeIn(anchor, id, key, type); return; }
  pick(anchor, id, key, null, null);
}

async function pick(anchor, id, key, fixed, current) {
  const menu = $('menu'), wp = wps.get(id), many = /^\[\]/.test(fieldType(wp, key));
  const chosen = new Set(fixed ? [current] : [wp._links[key] ?? []].flat().map(l => l.href ?? null));
  if (!fixed && !chosen.size) chosen.add(null);
  const valueOf = o => fixed ? o.value : o.href;
  const ask = {};
  menu.ask = ask;   // a slower answer for a menu opened before this one is dropped
  menu.innerHTML = `<label class="field" hidden>${icon('i-search')}<input type="search" placeholder="Search" aria-label="Search"></label><div class="opts"><div class="hint">Loading…</div></div>`;
  const place = showMenu(anchor), box = menu.querySelector('.opts'), search = menu.querySelector('input');
  let options = fixed;
  if (!fixed) try { options = await optionsFor(wp, key); } catch (e) { if (menu.ask === ask) box.innerHTML = `<div class="hint">${esc(e.message)}</div>`; return; }
  if (menu.ask !== ask || !menu.matches(':popover-open')) return;
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    box.innerHTML = options.map((o, i) => { const on = chosen.has(valueOf(o)); return o.title.toLowerCase().includes(q) ? `<button type="button" data-i="${i}" data-title="${esc(o.title.toLowerCase())}"${on ? ' aria-current="true"' : ''}>${o.html}${on ? icon('i-check') : ''}</button>` : ''; }).join('') || '<div class="hint">No match.</div>';
  };
  menu.querySelector('.field').hidden = options.length < 9;
  if (many) menu.insertAdjacentHTML('beforeend', '<div class="ends"><button type="button" class="btn primary" data-done>Apply</button></div>');
  paint(); place();
  search.oninput = paint;
  if (options.length >= 9) search.focus(); else (box.querySelector('[aria-current]') ?? box.querySelector('button'))?.focus();
  const links = () => options.filter(o => o.href && chosen.has(o.href)).map(o => ({ href: o.href, title: o.title }));
  if (many) menu.querySelector('[data-done]').onclick = () => { menu.hidePopover(); change(id, { _links: { [key]: links() } }); };
  box.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const o = options[b.dataset.i], v = valueOf(o);
    if (many) { chosen.delete(null); if (!chosen.delete(v) && v) chosen.add(v); paint(); return; }
    menu.hidePopover();
    if (chosen.has(v)) return;
    if (key === 'status') toStatus(id, { href: o.href, title: o.title }); else change(id, fixed ? { [key]: v } : { _links: { [key]: { href: o.href, title: o.href ? o.title : undefined } } });
  };
}

/** Hours as people write them: 1.5, 1,5, 1h30, 90m. Null when it isn't that. */
function readHours(s) {
  const t = s.trim().toLowerCase().replace(',', '.');
  let m = /^(\d+(?:\.\d+)?)\s*h?$/.exec(t);
  if (m) return Number(m[1]);
  m = /^(?:(\d+)\s*h)?\s*(\d+)\s*m?$/.exec(t);
  return m ? Number(m[1] ?? 0) + Number(m[2]) / 60 : null;
}
const isoHours = h => { const min = Math.round(h * 60); return `PT${Math.floor(min / 60)}H${min % 60 ? `${min % 60}M` : ''}`; };

function typeIn(anchor, id, key, type) {
  const menu = $('menu'), wp = wps.get(id), v = wp[key], dates = key === 'date';
  const box = (name, value, kind, label) => `<label class="typed"><span>${esc(label)}</span><input name="${name}" type="${kind}" value="${esc(value ?? '')}" autocomplete="off"${kind === 'number' ? ' step="any" inputmode="decimal"' : ''}></label>`;
  menu.ask = null;
  menu.innerHTML = `<form class="ask" novalidate>${dates ? box('startDate', wp.startDate, 'date', 'Start') + box('dueDate', wp.dueDate, 'date', 'Finish')
    : box('v', type === 'Duration' && v ? Math.round(parseIsoHours(v) * 100) / 100 : v, type === 'Date' ? 'date' : /^(Integer|Float)$/.test(type) ? 'number' : 'text', `${fieldName(wp, key)}${type === 'Duration' ? ' (1.5, 1h30, 90m)' : ''}`)}
    <p class="bad" role="alert"></p><div class="ends"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">Save</button></div></form>`;
  showMenu(anchor);
  const form = menu.querySelector('form'), input = form.querySelector('input'), bad = t => { form.querySelector('.bad').textContent = t; };
  input.focus();
  if (input.type !== 'date') input.select();
  form.querySelector('[data-no]').onclick = () => menu.hidePopover();
  form.onsubmit = e => {
    e.preventDefault();
    const raw = n => form.elements[n].value.trim();
    let to;
    if (dates) {
      to = { startDate: raw('startDate') || null, dueDate: raw('dueDate') || null };
      if (to.startDate && to.dueDate && to.startDate > to.dueDate) { bad('It has to start before it finishes.'); return; }
      if (to.startDate === (wp.startDate ?? null) && to.dueDate === (wp.dueDate ?? null)) { menu.hidePopover(); return; }
    } else {
      const s = raw('v');
      let x = s || null;
      if (s && type === 'Duration') { const h = readHours(s); if (h === null) { bad('Write hours like 1.5, 1h30 or 90m.'); return; } x = isoHours(h); }
      if (s && /^(Integer|Float)$/.test(type)) { x = Number(s); if (!Number.isFinite(x) || (type === 'Integer' && !Number.isInteger(x))) { bad(type === 'Integer' ? 'A whole number, please.' : 'A number, please.'); return; } }
      if (!s && form.elements.v.validity.badInput) { bad('A number, please.'); return; }
      if (x === (v ?? null) || (x === null && v === '')) { menu.hidePopover(); return; }
      to = { [key]: x };
    }
    menu.hidePopover();
    change(id, to);
  };
}

const logForms = new Map();   // project -> Promise<what a time entry there may use>
/** Hours on a story, or on one of its subtasks: a small form where it was asked for. */
function openLog(anchor, id) {
  const menu = $('menu'), wp = wps.get(id), project = idFromHref(wp?._links.project?.href), ask = {};
  if (!wp) return;
  if (!logForms.has(project)) logForms.set(project, fetchTimeEntryForm(id, todayStr()));
  const ready = logForms.get(project);
  ready.catch(() => logForms.delete(project));
  const kids = (kidsOf.get(id) ?? []).map(k => wps.get(k)).filter(Boolean);
  menu.ask = ask;
  menu.innerHTML = `<form class="ask" novalidate>
    ${kids.length ? `<label class="typed"><span>On</span><select name="on"><option value="${id}">#${id} This story</option>${kids.map(k => `<option value="${k.id}">#${k.id} ${esc(k.subject)}</option>`).join('')}</select></label>` : ''}
    <label class="typed"><span>Hours (1.5, 1h30, 90m)</span><input name="hours" type="text" inputmode="decimal" autocomplete="off" required></label>
    <div class="quick" role="group" aria-label="Common hours">${[.5, 1, 2, 4, 8].map(h => `<button type="button" data-h="${h}">${h} h</button>`).join('')}</div>
    <label class="typed"><span>Day</span><input name="day" type="date" value="${todayStr()}" required></label>
    <label class="typed" hidden><span>Activity</span><select name="activity"></select></label>
    <label class="typed"><span>Comment (optional)</span><input name="comment" type="text" maxlength="255" autocomplete="off"></label>
    <p class="bad" role="alert"></p><div class="ends"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">Log time</button></div></form>`;
  const place = showMenu(anchor), form = menu.querySelector('form'), el = form.elements, go = form.querySelector('.primary');
  const bad = (t, field) => { form.querySelector('.bad').textContent = t; field?.focus(); };
  el.hours.focus();
  ready.then(({ activities, defaultHref }) => {
    if (menu.ask !== ask || activities.length < 2) return;
    el.activity.innerHTML = activities.map(a => `<option value="${esc(a.href)}"${a.href === defaultHref ? ' selected' : ''}>${esc(a.name)}</option>`).join('');
    el.activity.closest('label').hidden = false;
    place();
  }, () => {});   // said when it is sent
  form.querySelector('.quick').onclick = e => { const b = e.target.closest('[data-h]'); if (b) { el.hours.value = b.dataset.h; el.hours.focus(); } };
  form.querySelector('[data-no]').onclick = () => menu.hidePopover();
  form.onsubmit = async e => {
    e.preventDefault();
    if (go.disabled) return;
    const hours = readHours(el.hours.value), on = el.on?.value ?? id, spentOn = el.day.value, comment = el.comment.value.trim();
    if (!hours || hours > 24) { bad(hours > 24 ? 'A day has 24 hours.' : 'Write hours like 1.5, 1h30 or 90m.', el.hours); return; }
    if (!spentOn) { bad('Choose a day.', el.day); return; }
    go.disabled = true; go.textContent = 'Logging…'; bad('');
    try {
      const { linkKey, activities, defaultHref } = await (logForms.get(project) ?? fetchTimeEntryForm(id, spentOn));
      const entry = await createTimeEntry({ wpId: on, spentOn, hours, linkKey, comment, activityHref: el.activity.value || defaultHref || activities[0]?.href });
      if (menu.ask === ask && menu.matches(':popover-open')) menu.hidePopover();
      toast(`Logged ${Math.round(hours * 100) / 100} h on #${on}${spentOn === todayStr() ? '' : `, ${DAY.format(new Date(`${spentOn}T12:00:00`))}`}`, { label: 'Undo', run: () => deleteTimeEntry(entry.id).then(() => { toast(`Time on #${on} taken back`); return spent(on); }, x => toast(`Couldn't undo: ${x.message}`)) });
      spent(on);
    } catch (x) {
      if (menu.ask !== ask || !menu.matches(':popover-open')) { toast(`No time logged on #${on}: ${x.message}`); return; }
      go.disabled = false; go.textContent = 'Log time'; bad(x.message);
    }
  };
}

/** Reads the hours again after some were logged: the story's, and its parent's, which counts them too. */
async function spent(id) {
  const parent = idFromHref(wps.get(id)?._links.parent?.href);
  await Promise.all([id, parent].filter(x => wps.has(x)).map(async x => {
    const now = await fetchWorkPackage(x).catch(() => null);
    if (!now) return;
    for (const k of ['spentTime', 'laborCosts', 'overallCosts']) wps.get(x)[k] = now[k];
    repaint(x);
    flash(x, 'arrived');
    if (at.wp === x) put($('fields'), fieldsHtml(wps.get(x)));
  }));
}

/** The next place in a list that goes round; a held key stops at its end. */
const onward = (i, d, n, held) => held ? Math.max(0, Math.min(n - 1, i + d)) : (i + d + n) % n;

$('menu').addEventListener('keydown', e => {
  if (e.target.closest('.ask')) return;   // a form keeps its own keys
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], typing = e.target.matches('input');
  const all = [...$('menu').querySelectorAll('.opts :is(button, a)')];
  if (e.key === 'Enter' && typing && e.target.form) return;   // a search goes to OpenProject
  if (e.key === 'Enter' && typing) { e.preventDefault(); if (e.target.value.trim()) all[0]?.click(); return; }
  if (!all.length) return;
  const i = all.indexOf(document.activeElement);
  if (step) { e.preventDefault(); all[i < 0 ? (step > 0 ? 0 : all.length - 1) : onward(i, step, all.length, e.repeat)].focus(); }
  else if (!typing && /^[a-z]$/i.test(e.key) && !e.ctrlKey && !e.metaKey) [...all.slice(i + 1), ...all].find(b => b.dataset.title.startsWith(e.key.toLowerCase()))?.focus();
});

/** When the list is grouped by the value that changed, the story goes to its new group now, not when the server has answered. */
function regroup(id, key) {
  if (view?.groupBy !== key) return;
  const from = view.groups.find(g => g.ids.includes(id)), label = titleOf(wps.get(id), key) || 'None';
  if (!from || from.label === label) return;
  let to = view.groups.find(g => g.label === label);
  if (!to) view.groups.push(to = { label, href: wps.get(id)._links[key]?.href ?? null, count: 0, points: 0, ids: [] });
  const pts = wps.get(id).storyPoints ?? 0;
  from.ids.splice(from.ids.indexOf(id), 1); from.count--; if (from.points != null) from.points -= pts;
  to.ids.unshift(id); to.count++; if (to.points != null) to.points += pts;
  if (!from.count && !from.keep) view.groups.splice(view.groups.indexOf(from), 1);
}

const rules = { ...RULES };   // Settings → what is asked when a story is resolved
/** A new status, with what has to be asked or added first when it finishes the story (worklist-resolve.js). */
async function toStatus(id, link) {
  const wp = wps.get(id), schema = wp._links.schema?.href, wait = on => document.querySelectorAll(`[data-edit="status"][data-wp="${id}"]`).forEach(b => { if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy'); });
  const extra = await beforeStatus({ wp, status: link.title, rules, esc, glyph, hasKids: !!(wp._links.children?.length || kidsOf.get(id)?.length), waiting: () => wait(true), schema: () => schemas.get(schema) ?? fetchSchema(schema).then(readSchema) });
  wait(false);
  if (extra) change(id, { ...extra, _links: { status: link } });
}

const queue = new Map();   // id -> the last write, so two quick changes to one story don't race on its lockVersion

/**
 * Shows new values at once, writes them, and puts the old ones back if OpenProject refuses.
 * @param {string} id
 * @param {Object} to  as OpenProject takes it: { field: value, _links: { field: { href, title } } }
 */
function change(id, to, { undo = true } = {}) {
  const wp = () => wps.get(id), { _links: links = {}, ...props } = to;
  const keys = [...Object.keys(props), ...Object.keys(links)];
  const old = { ...Object.fromEntries(Object.keys(props).map(k => [k, wp()[k] ?? null])), _links: Object.fromEntries(Object.keys(links).map(k => [k, wp()._links[k] ?? { href: null }])) };
  const put_ = v => { const { _links = {}, ...p } = v; Object.assign(wp(), p); Object.assign(wp()._links, _links); };
  const show = () => flip(() => { repaint(id); for (const k of keys) regroup(id, k); if (view) render(); }, id);   // no list behind a story opened by its link
  writes++;
  busy.set(id, (busy.get(id) ?? 0) + 1);
  put_(to);
  if (undo) {
    const k = links.status ? 'status' : keys[0], name = keys.length > 1 && keys.includes('startDate') ? 'Date' : fieldName(wp(), k), now = keys.includes('startDate') ? fieldText(wp(), 'date') : textOf(wp(), k);
    toast(`#${id} ${k === 'subject' ? 'has a new title' : k === 'description' ? 'has a new description' : `${name}: ${now || 'none'}`}`, { label: 'Undo', run: () => change(id, old, { undo: false }) });
  }
  const bare = l => Array.isArray(l) ? l.map(bare) : { href: l.href ?? null };
  const body = { ...props, ...(Object.keys(links).length ? { _links: Object.fromEntries(Object.entries(links).map(([k, l]) => [k, bare(l)])) } : {}) };
  const run = async () => {
    let failed = null;
    try {
      const saved = await patchWorkPackage(id, body);
      if (busy.get(id) === 1) wps.set(id, saved);   // with what OpenProject worked out from it; a later change under way keeps its own values
      else wp().lockVersion = saved.lockVersion;
    } catch (e) {
      failed = e;
      if (busy.get(id) === 1) put_(old);
      if (links.status) { delete flow[flowKey(wp())]; forms.delete(flowKey(wp())); }   // the remembered choices were wrong for this story
    }
    if (busy.get(id) > 1) busy.set(id, busy.get(id) - 1); else busy.delete(id);
    writes++;
    if (failed) { show(); flash(id, 'refused'); toast(`#${id} wasn't changed: ${failed.message}`); } else repaint(id);
    if (!busy.size && view) load();   // sorting, sums and filters are the server's to say
  };
  queue.set(id, (queue.get(id) ?? Promise.resolve()).then(run, run));   // before anything is drawn: a fault in drawing must not lose the change
  show();
  flash(id, 'arrived');
}
const fieldText = (wp, key) => { const d = document.createElement('i'); d.innerHTML = fieldHtml(wp, key); return clean(d.textContent); };

// ─── Title, description, comments, files, subtasks ────────────────────────────

const canWrite = wp => !!wp?._links.updateImmediately;

function retitle() {
  const id = at.wp, wp = wps.get(id), box = $('ptitlebox');
  if (!canWrite(wp) || box.querySelector('textarea')) return;
  const t = document.createElement('textarea');
  t.value = wp.subject; t.rows = 1; t.maxLength = 255; t.setAttribute('aria-label', 'Title');
  box.classList.add('writing');
  box.append(t);
  t.focus(); t.select();
  let over = false;
  const end = save => {
    if (over) return;
    over = true;
    const s = clean(t.value);
    t.remove(); box.classList.remove('writing');
    if (save && s && s !== wp.subject) change(id, { subject: s });
  };
  t.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.stopPropagation(); end(false); $('retitle').focus(); } };
  t.onblur = () => end(true);
}

const mentionable = new Map();   // project id -> Promise<people and groups>
const editorKit = {
  safe: h => safeHtml(h, HOST), pictures: loadPictures, icon, personHtml,
  people: id => {
    const project = idFromHref(wps.get(id)._links.project.href);
    if (!mentionable.has(project)) mentionable.set(project, fetchMentionable(project).catch(e => { mentionable.delete(project); throw e; }));
    return mentionable.get(project);
  },
  stories: searchWorkPackages,
  storyHtml: s => `${glyph(s.status)}<small>#${esc(s.id)}</small><span class="w">${esc(clean(s.title))}</span>`,
};

/** The description edited where it stands. A click puts the caret where it was made. */
function describe(e) {
  const id = at.wp, wp = wps.get(id), box = $('desc'), from = wp?.description?.raw ?? '';
  if (!canWrite(wp) || box.querySelector('.editor')) return;
  const old = box.querySelector('.rich'), spot = e?.clientX != null && e.target.closest?.('.rich') ? document.caretPositionFromPoint?.(e.clientX, e.clientY) : null, path = [];
  for (let n = spot?.offsetNode; n && n !== old; n = n.parentNode) path.unshift([...n.parentNode.childNodes].indexOf(n));
  delete box._html;
  box.innerHTML = '<h3>Description</h3><div></div>';
  let sure = false;
  const done = () => { box.querySelector('.editor')?.remove(); delete box._html; if (at.wp === id) paintPanel(); };
  const ed = openEditor(box.lastElementChild, {
    ...editorKit, id, raw: from, html: wp.description?.html ?? '', draft: drafts.get(`d${id}`), label: 'Description', hint: 'Write a description',
    onDraft: d => { if (d) drafts.set(`d${id}`, d); else drafts.delete(`d${id}`); },
    onCancel: done,
    async onSave(raw, button) {
      const now = (await fetchWorkPackage(id)).description?.raw ?? '';
      if (now !== from && !sure) { sure = true; button.textContent = 'Overwrite'; throw new Error('Someone else changed this description while you were writing. Nothing is saved yet: copy what you need, or press Overwrite to replace their version with yours.'); }
      wps.set(id, await patchWorkPackage(id, { description: { raw } }));
      drafts.delete(`d${id}`);
      done();
      toast(`#${id} has a new description`, { label: 'Undo', run: () => patchWorkPackage(id, { description: { raw: from } }).then(w => { wps.set(id, w); if (at.wp === id) paintPanel(); }, x => toast(`Couldn't undo: ${x.message}`)) });
    },
  });
  ed.focus();
  let node = ed.page;
  for (const i of path) node = node?.childNodes[i];
  if (spot && node && path.length) { const s = getSelection(); try { s.collapse(node, Math.min(spot.offset, node.nodeType === 3 ? node.length : node.childNodes.length)); } catch { ed.place(ed.page); } } else if (!ed.page.hidden) ed.place(ed.page);
}

/** Starts or goes on with a new comment, with someone's words in it. */
function quote(b) {
  const c = extras.get(at.wp).activity.find(x => String(x.id) === b.dataset.comment), box = $('composer');
  if (!box.querySelector('.editor')) writeComment();
  const page = box.querySelector('.page'), source = box.querySelector('.source');
  if (page.hidden) {
    source.value = `${source.value.trimEnd()}${source.value.trim() ? '\n\n' : ''}${c.by} wrote:\n\n${c.raw.replace(/^/gm, '> ')}\n\n`;
    source.dispatchEvent(new Event('input'));
    source.focus();
  } else {
    if (page.classList.contains('blank')) page.replaceChildren();
    page.insertAdjacentHTML('beforeend', `<p>${esc(c.by)} wrote:</p><blockquote>${c.html}</blockquote><p><br></p>`);
    loadPictures(page);
    page.dispatchEvent(new Event('input'));   // kept as a draft, like anything typed
    page.focus();
    getSelection().collapse(page.lastElementChild, 0);
  }
  box.scrollIntoView({ block: 'nearest' });
}

/** The box for a new comment: one line until it is wanted. */
function paintComposer() {
  const id = at.wp, box = $('composer'), wanted = shownTab() === 'activity' && !!wps.get(id)?._links.addComment;
  if (!wanted) { if (box.dataset.for) { box.replaceChildren(); delete box.dataset.for; } return; }
  if (box.dataset.for === id) return;
  box.dataset.for = id;
  if (drafts.has(`c${id}`)) writeComment(); else box.innerHTML = '<button type="button" class="say" data-act="say">Write a comment</button>';
}
function writeComment() {
  const id = at.wp, box = $('composer'), rest = () => { delete box.dataset.for; if (at.wp === id) paintComposer(); };
  openEditor(box, {
    ...editorKit, id, draft: drafts.get(`c${id}`), label: 'Comment', hint: 'Write a comment', save: 'Comment',
    onDraft: d => { if (d) drafts.set(`c${id}`, d); else drafts.delete(`c${id}`); },
    onCancel: rest,
    async onSave(raw) { await postComment(id, raw); drafts.delete(`c${id}`); rest(); await loadExtras(id); },
  }).focus();
}

/** Takes an editor out of the comments; what was written stays in drafts. */
function dropRecomment() {
  const e = $('panelist').querySelector('.editor');
  if (e) { e.remove(); delete $('panelist')._html; }
}
/** One of your own comments, changed where it stands. */
function recomment(b) {
  const id = at.wp, c = extras.get(id).activity.find(x => String(x.id) === b.dataset.comment), key = `e${c.id}`;
  if ($('panelist').querySelector('.editor')) { dropRecomment(); paintTabs(); b = $('panelist').querySelector(`[data-comment="${c.id}"]`); }
  const show = saved => { Object.assign(extras.get(id)?.activity?.find(x => x.id === c.id) ?? c, { raw: saved.comment.raw, source: saved.comment.html, html: rich(saved.comment.html) }); if (at.wp === id) paintTabs(); };
  const host = Object.assign(document.createElement('div'), { className: 'change' });
  b.closest('.comment').querySelector('.rich').replaceWith(host);
  b.hidden = true;
  const was = c.raw, done = () => { if (at.wp === id) { dropRecomment(); paintTabs(); $('panelist').querySelector(`[data-comment="${c.id}"]`)?.focus({ preventScroll: true }); } };
  openEditor(host, {
    ...editorKit, id, raw: c.raw, html: c.source, draft: drafts.get(key), label: 'Comment', hint: 'Write a comment',
    onDraft: d => { if (d) drafts.set(key, d); else drafts.delete(key); },
    onCancel: done,
    async onSave(raw) {
      const saved = await updateComment(c.id, raw);
      drafts.delete(key);
      done();
      show(saved);
      toast('Comment changed', { label: 'Undo', run: () => updateComment(c.id, was).then(show, x => toast(`Couldn't undo: ${x.message}`)) });
    },
  }).focus();
}

const SUBMIT = {
  async kid(form) {
    const id = at.wp, wp = wps.get(id), subject = clean(form.elements.subject.value);
    if (!subject) return;
    const type = await fetchTaskTypeHref(idFromHref(wp._links.project.href));
    if (!type) throw new Error('this project has no Task type');
    const kid = await createWorkPackage({ subject, _links: { project: { href: wp._links.project.href }, type: { href: type }, parent: { href: `/api/v3/work_packages/${id}` }, ...(wp._links.version?.href ? { version: { href: wp._links.version.href } } : {}) } });
    wps.set(String(kid.id), kid);
    kidsOf.set(id, [...(kidsOf.get(id) ?? []), String(kid.id)]);
    form.reset();
    paintKids(id);
    if (view && rowEls.has(id)) rowEl(id);
  },
};
document.addEventListener('submit', async e => {
  const what = e.target.dataset.form;
  if (!SUBMIT[what]) return;
  e.preventDefault();
  const form = e.target;
  if (form.dataset.busy) return;
  form.dataset.busy = '1';
  try { await SUBMIT[what](form); } catch (x) { toast(`Not saved: ${x.message}`); } finally { delete form.dataset.busy; }
});
document.addEventListener('change', e => {
  if (e.target.matches('[data-auto]')) { setShows({ hideAuto: e.target.checked }); return; }
  if (!e.target.matches('[data-upload]')) return;
  attach(at.wp, [...e.target.files]);
  e.target.value = '';   // the same file can be chosen again
});

// ─── Adding files ─────────────────────────────────────────────────────────────

const uploads = createUploads({ el: $('uploads'), esc, icon, size, toast, async added(id, file, last) {
  const x = extras.get(id);
  if (x?.files) x.files = [...x.files, file];
  if (at.wp !== id) return;
  paintTabs();
  if (!last) return;
  await loadingExtras.get(id);   // asked before this file was there
  if (at.wp === id) loadExtras(id);
} });
/** Files for a story. Its Files tab comes forward, unless something is being written. */
function attach(id, files) {
  if (!files.length) return;
  uploads.add(id, files);
  if (!document.querySelector('.editor')) showTab('files');
}

// Files dragged in from outside: anywhere on the open story, or, pictures only, into the text being written.
let inside = false, dropTimer = 0;   // inside: the drag started on this page (a row, a pin, a picture)
const fromOutside = e => !inside && e.dataTransfer.types.includes('Files');
function dropSpot(e) {
  const ed = e.target.closest?.('.editor');
  if (ed && [...e.dataTransfer.items].every(i => i.type.startsWith('image/'))) return ed;
  return e.target.closest?.('#panel') && wps.get(at.wp)?._links.addAttachment ? $('panel') : null;
}
function showSpot(el, n = 0) {
  document.querySelectorAll('.dropping').forEach(x => { if (x !== el) x.classList.remove('dropping'); });
  if (!el) return;
  el.classList.add('dropping');
  if (el === $('panel')) $('veiltext').textContent = `Drop to add ${n === 1 ? 'this file' : `${n} files`} to #${at.wp}`;
}
document.addEventListener('dragstart', e => { inside = !e.defaultPrevented; });
document.addEventListener('dragend', () => { inside = false; });
document.addEventListener('dragover', e => {
  if (!fromOutside(e)) return;
  e.preventDefault();   // dropped beside the story, a file would replace the page
  const spot = dropSpot(e);
  e.dataTransfer.dropEffect = spot ? 'copy' : 'none';
  showSpot(spot, e.dataTransfer.items.length);
  clearTimeout(dropTimer);
  dropTimer = setTimeout(showSpot, 200, null);   // it keeps coming while the files are held here, and simply stops when they leave
});
document.addEventListener('drop', e => {
  const ours = fromOutside(e), taken = e.defaultPrevented;
  inside = false;
  if (!ours) return;
  e.preventDefault();
  clearTimeout(dropTimer);
  showSpot(null);
  if (taken || dropSpot(e) !== $('panel')) return;
  const items = [...e.dataTransfer.items], files = items.filter(i => !i.webkitGetAsEntry()?.isDirectory).map(i => i.getAsFile()).filter(Boolean);
  if (files.length < items.length) toast("A folder can't be added. Drop the files in it instead.");
  attach(at.wp, files);
});

// ─── Dragging a story to another group ────────────────────────────────────────
// Changes the value the list is grouped by: the version on Backlogs, the status in a sprint.

let dragged = null;
const dropGroup = e => { const el = e.target.closest?.('[data-group]:not(button)'); return el && view?.groupBy ? view.groups.find(g => g.label === el.dataset.group) : null; };
$('list').addEventListener('dragstart', e => {
  const id = e.target.closest?.('.row')?.dataset.id;
  if (!id || !view.groupBy || !canEdit(wps.get(id), view.groupBy)) { e.preventDefault(); return; }
  dragged = id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setDragImage(rowEls.get(id), 24, 24);
  e.dataTransfer.setData('text/plain', `${HOST}/work_packages/${id}`);
  requestAnimationFrame(() => rowEls.get(id)?.classList.add('held'));
});
$('list').addEventListener('dragover', e => {
  const g = dragged && dropGroup(e);
  document.querySelectorAll('.target').forEach(x => { if (x !== groupEls.get(g?.label)?.el) x.classList.remove('target'); });
  if (!g || g.ids.includes(dragged)) return;
  e.preventDefault();
  groupEls.get(g.label).el.classList.add('target');
});
$('list').addEventListener('drop', async e => {
  const g = dropGroup(e), id = dragged, key = view?.groupBy;
  if (!g || !id || g.ids.includes(id)) return;
  e.preventDefault();
  try {
    const o = g.href ? { href: g.href, title: g.label } : (await optionsFor(wps.get(id), key)).find(x => x.title === g.label);
    if (key === 'status' && !(await statusesFor(wps.get(id))).some(s => s.title === g.label)) { toast(`#${id} can't go from ${titleOf(wps.get(id), 'status')} to ${g.label}.`); return; }
    if (o && key === 'status') toStatus(id, { href: o.href, title: o.title }); else if (o) change(id, { _links: { [key]: { href: o.href, title: o.title } } });
  } catch (x) { toast(`#${id} wasn't moved: ${x.message}`); }
});
document.addEventListener('dragend', () => { if (dragged) rowEls.get(dragged)?.classList.remove('held'); dragged = null; document.querySelectorAll('.target').forEach(x => x.classList.remove('target')); });

// ─── Notifications, projects ──────────────────────────────────────────────────

/** Takes stories out of the list and tells OpenProject their notifications are read; they come back if it can't. */
async function markRead(ids) {
  const mine = ids.filter(id => notes.has(id));
  const gone = view.groups.map(g => ({ ...g, ids: [...g.ids] })), was = { total: view.total, unread: view.unread };
  const numbers = mine.flatMap(id => notes.get(id).ids);
  flip(() => {
    for (const g of view.groups) { g.ids = g.ids.filter(i => !mine.includes(i)); g.count = g.ids.length; }
    view.total -= mine.length; view.unread -= numbers.length;
    render();
  });
  try { await markNotificationsRead(numbers); } catch (e) { view.groups = gone; Object.assign(view, was); flip(render); toast(`Not marked as read: ${e.message}`); }
}

async function showProjects() {
  paintHead();
  filterProjects = null;
  const list = $('list');
  list.innerHTML = '<div class="ghost" aria-busy="true"><span class="sr">Loading</span></div>';
  let all;
  try { all = await fetchActiveProjects(); } catch (e) {
    if (e.code === 'NOT_AUTHENTICATED') { tell({ type: 'original' }); return; }
    list.innerHTML = `<div class="empty"><p>The projects didn't load: ${esc(e.message)}</p><button type="button" class="btn" data-act="original">Open in OpenProject</button></div>`; return;
  }
  tell({ type: 'title', title: 'Projects' });
  $('flow').hidden = false;
  put($('flow'), `<p><span><b>${all.length}</b> active</span></p>`);
  const byName = (a, b) => a.name.localeCompare(b.name), have = new Set(all.map(p => p._links.self.href));
  const kids = href => all.filter(p => p._links.parent?.href === href).sort(byName);
  const card = p => { const u = `${HOST}/projects/${encodeURIComponent(p.identifier)}`; return `<li class="project" data-name="${esc(p.name.toLowerCase())}"><a class="pname" href="${u}/work_packages">${esc(p.name)}</a><span class="links"><a href="${u}">Overview</a><a href="${u}/work_packages">Work packages</a><a href="${u}/backlogs">Backlogs</a><a href="${u}/wiki">Wiki</a></span>${kids(p._links.self.href).length ? `<ul>${kids(p._links.self.href).map(card).join('')}</ul>` : ''}</li>`; };
  filterProjects = () => { const q = filter.trim().toLowerCase(); for (const li of [...list.querySelectorAll('.project')].reverse()) li.hidden = !li.dataset.name.includes(q) && !li.querySelector('.project:not([hidden])'); };
  list.innerHTML = `<ul class="projects">${all.filter(p => !have.has(p._links.parent?.href)).sort(byName).map(card).join('')}</ul>`;
}
let filterProjects = null;   // filters the project list as it stands

let toastTimer = 0;
/** Bad news, or a change that can be taken back. It waits while the pointer or the focus is on it. */
function toast(text, action = null) {
  const t = $('toast'), hide = () => t.classList.remove('on'), wait = () => { clearTimeout(toastTimer); toastTimer = setTimeout(hide, action ? 5000 : 8000); };
  t.innerHTML = `<span>${esc(text)}</span>${action ? `<button type="button">${action.label}</button>` : ''}`;
  t.classList.add('on');
  if (action) t.querySelector('button').onclick = () => { hide(); action.run(); };
  t.onpointerenter = t.onfocusin = () => clearTimeout(toastTimer);
  t.onpointerleave = t.onfocusout = wait;
  wait();
}

// ─── The rest of what a story can do ──────────────────────────────────────────

/** What the tabs show, read again after a change: a read already under way may have started before it. */
const reload = async id => { await loadingExtras.get(id); if (at.wp === id) loadExtras(id); else extras.delete(id); };
/** Moves a story under another one. The lists of subtasks on both sides are read again. */
function setParent(id, to) {
  const homes = [idFromHref(wps.get(id)._links.parent?.href), idFromHref(to.href)];
  const again = () => queue.get(id).then(() => { for (const p of homes) if (p) kidsOf.delete(p); if (homes.includes(at.wp)) reload(at.wp); });
  const undo = wps.get(id)._links.parent ?? { href: null };
  change(id, { _links: { parent: to } }, { undo: false });
  again();
  toast(to.href ? `#${id} is part of #${idFromHref(to.href)}` : `#${id} has no parent`, { label: 'Undo', run: () => { change(id, { _links: { parent: { href: undo.href ?? null, title: undo.title } } }, { undo: false }); again(); } });
}
/** A deleted story leaves the page. */
function gone(id) {
  for (const [p, kids] of kidsOf) if (kids.includes(id)) kidsOf.set(p, kids.filter(k => k !== id));
  if (at.wp === id) {
    if (at.full && !view) { goTo(sessionStorage.getItem('last') ?? urlOf(null)); return; }
    if (at.full) leaveFull();
    go(null);
  }
  if (view) flip(() => { for (const g of view.groups) if (g.ids.includes(id)) { g.ids = g.ids.filter(i => i !== id); g.count--; view.total--; } render(); });
  if (at.wp) { paintKids(at.wp); reload(at.wp); }
  if (view) load();
}
const story = createStory({
  $, esc, icon, HOST, RELATION, showMenu, toast, personHtml, storyHtml: editorKit.storyHtml, wps, extras, kidsOf, setParent, reload, gone,
  now: () => at.wp, me: () => me?.id,
  link: (id, tail) => `${HOST}${at.page === 'list' ? at.base : '/work_packages'}/${id}/${tail}`,
  repaint: id => { if (at.wp === id) paintTabs(); },
  fresh: id => fetchWorkPackage(id).then(wp => { if (busy.has(id)) return; wps.set(id, wp); if (view && rowEls.has(id)) rowEl(id); if (at.wp === id) paintPanel(); if (view) load(); }, () => {}),
});

// ─── Going from page to page ──────────────────────────────────────────────────

// Keep in step with ROUTE in content/native-boot.js: these pages open right here, without a page load.
const ROUTE = /^((\/projects\/[^/]+)?\/work_packages(\/(details\/)?\d+(\/(overview|activity|files|relations|watchers))?)?|\/projects\/[^/]+\/backlogs|\/notifications(\/details\/\d+(\/[a-z_]+)?)?|\/projects)\/?$/;
const isOurs = u => u.origin === HOST && ROUTE.test(u.pathname) && [...u.searchParams.keys()].every(k => k === 'query_id' || k === 'story');
function goTo(path) {
  const next = parsePath(path);
  if ($('menu').matches(':popover-open')) $('menu').hidePopover();
  if (view && listOf(next) === shown && !next.wp && !next.full) { if (at.full) leaveFull(); go(null); nav.repaint(); return; }   // the list already here
  at = next;
  start();
  tell({ type: 'url', path: urlOf(at.wp) });
}
/** The side menu comes and goes from the left; the list and the sheet glide along. */
function slideSide(open, toggle) {
  const side = $('side');
  if (still()) { toggle(); return; }
  side.getAnimations().forEach(a => a.cancel());
  makeRoom(() => { toggle(); side.classList.toggle('leaving', !open); }, $('panel').hidden || at.full ? [] : [$('panel')]);
  side.animate({ transform: open ? ['translateX(-100%)', 'none'] : ['none', 'translateX(-100%)'], opacity: open ? [0, 1] : [1, 0] }, open ? MOVE : { duration: 260, easing: token('--ease-move') }).onfinish = () => side.classList.remove('leaving');
}
const nav = createNav({ HOST, esc, icon, face, showMenu, slideSide, goTo, toast, place: () => urlOf(null) });

// ─── Events ───────────────────────────────────────────────────────────────────

function setFilter(q) {
  filter = q;
  if (filterProjects && at.page === 'projects') filterProjects(); else if (view?.total) render();   // no gliding here: results should keep up with typing
}

/** The Burndown as a sheet over this page (content/quick-settings-host.js), in its colours and on its spring. */
const burndown = (warm = false) => tell({
  type: 'burndown', warm, dark: root.dataset.theme === 'dark', canvas: getComputedStyle(document.body).backgroundColor, spring: still() ? '' : token('--spring'),
  params: new URLSearchParams({ embedded: '1', look: 'cards', theme: root.dataset.theme, bg: root.style.getPropertyValue('--tint'), project: at.project, title: view?.name ?? '' }).toString(),
});
// Loaded while the pointer is on its way to the press, so it opens with the chart in it.
for (const on of ['pointerenter', 'focus']) $('burndown').addEventListener(on, () => burndown(true));

const ACT = {
  refresh: () => { if (at.wp) loadExtras(at.wp); load(); },
  original: () => tell({ type: 'original' }),   // only offered where a page of ours couldn't be shown
  settings: () => tell({ type: 'settings' }),
  back: leaveFull,
  full: () => openFull(at.wp),
  retitle: () => retitle(),
  describe: () => describe(),
  say: writeComment,
  quote,
  ...story,
  recomment,
  read: b => markRead([b.dataset.wp]),
  readall: () => markRead(view.groups.flatMap(g => g.ids)),
  close: closeStory,
  prev: () => step(-1),
  next: () => step(1),
  more: () => load({ pages: view.pages + 1 }),
  clear: () => { $('filter').value = ''; setFilter(''); $('filter').focus(); },
  burndown: () => burndown(),
  empty: () => { showEmpty = !showEmpty; put($('fields'), fieldsHtml(wps.get(at.wp))); },
  wide: toggleWide,
  log: b => openLog(b, at.wp),
  copy: async b => {
    const id = at.wp;
    try { await navigator.clipboard.writeText(`${HOST}/work_packages/${id}`); } catch {
      // The frame may not be allowed the clipboard API: the old way works from a click.
      const x = document.createElement('textarea');
      x.value = `${HOST}/work_packages/${id}`;
      document.body.append(x); x.select(); document.execCommand('copy'); x.remove(); b.focus();
    }
    b.textContent = 'Link copied';
    setTimeout(() => { if (b.isConnected) b.textContent = `#${id}`; }, 2000);
  },
};

document.addEventListener('click', e => {
  const t = e.target;
  const act = t.closest('[data-act]');
  if (act) {
    if (act.matches('a') && (e.ctrlKey || e.metaKey || e.shiftKey)) return;   // a new tab, as for any link
    e.preventDefault();
    ACT[act.dataset.act](act);
    return;
  }
  const a = t.closest('a[href]');
  if (a && !a.target && !a.closest('.row') && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && isOurs(new URL(a.href))) { e.preventDefault(); goTo(a.href); return; }
  const edit = t.closest('[data-edit]'), log = t.closest('[data-log]');
  if (edit) { openMenu(edit); return; }
  if (log) { openLog(log, log.dataset.log); return; }
  // Text that can be changed is changed by clicking it; links, pictures and a selection keep their own meaning.
  if (!t.closest('a, button, img, .editor') && !String(getSelection())) {
    if (t.closest('#desc .rich.can')) { describe(e); return; }
    if (t.closest('#psubject') && canWrite(wps.get(at.wp))) { retitle(); return; }
  }
  const what = t.closest('[data-shows]');
  if (what) { setShows({ tab: what.dataset.shows }); return; }
  const tab = t.closest('[data-tab]');
  if (tab) { showTab(tab.dataset.tab); return; }
  const kid = t.closest('[data-open]');
  if (kid) { go(kid.dataset.open); return; }
  const num = t.closest('.c-id a');
  if (num && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); openFull(num.closest('.row').dataset.id); return; }   // the number opens the full story, as in OpenProject
  const seg = t.closest('[data-jump]');
  if (seg) { jump(seg.dataset.jump); return; }
  if (t.matches('.rich img[role="button"][src]')) { zoom(t); return; }
  const group = t.closest('button[data-group]');
  if (group) {
    const label = group.dataset.group;
    flip(() => { if (!collapsed.delete(label)) collapsed.add(label); render(); });
    return;
  }
  const row = t.closest('.row');
  if (!row || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   // with a modifier the link does its usual thing
  if (!t.closest('a') && String(getSelection())) return;                  // selecting text isn't opening
  e.preventDefault();
  go(row.dataset.id);
  row.querySelector('[data-k="link"]').focus({ preventScroll: true });
});

$('list').addEventListener('dblclick', e => { const row = e.target.closest('.row'); if (row && !e.target.closest('button')) { getSelection().removeAllRanges(); openFull(row.dataset.id); } });

$('filter').addEventListener('input', e => setFilter(e.target.value));

const writing = t => t.matches('input, textarea, select') || t.isContentEditable;

// A held key goes on where that is what it is held for: moving, scrolling, and writing in the field it was pressed in.
// Everything else answers once. Otherwise O and F flip back and forth, E and T write into the field they opened, Enter
// chooses from the menu it opened, and Escape closes one thing after another.
let pressedIn = null;
document.addEventListener('keydown', e => {
  const t = e.target, mod = e.ctrlKey || e.metaKey || e.altKey;
  if (!e.repeat) { pressedIn = t; land(); return; }
  const goesOn = writing(t) ? e.key === 'Tab' || t === pressedIn && (e.key !== 'Enter' || !mod && !t.matches('input, select'))
    : e.key !== 'Enter' && (mod || e.key.length > 1 || /[jk]/.test(e.key) || e.key === ' ' && !t.closest('button, [role="button"]'));
  if (goesOn && e.key !== 'Escape') return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
document.addEventListener('keyup', land, true);
document.addEventListener('pointerdown', land, true);

document.addEventListener('keydown', e => {
  if ($('menu').matches(':popover-open') || $('zoom').open || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target, typing = writing(t);
  if (e.key === 'Escape') {
    if (t === $('filter') && filter) { $('filter').value = ''; setFilter(''); } else if (typing) t.blur(); else if (at.wp) closeStory();
    return;
  }
  if (typing) { if (t === $('filter') && ['ArrowDown', 'Enter'].includes(e.key) && view) { e.preventDefault(); const first = order()[0]; if (first) focusRow(first); } return; }
  if ((e.key === 'Enter' || e.key === ' ') && t.matches('.rich img[role="button"][src]')) { e.preventDefault(); zoom(t); return; }
  if (e.key === 'e' && at.wp) { e.preventDefault(); retitle(); return; }
  if (e.key === 'o') { const id = at.wp ?? t.closest('.row')?.dataset.id; if (id) { e.preventDefault(); if (at.full) leaveFull(); else openFull(id); } return; }
  if (e.key === 'f' && at.wp && !at.full) { e.preventDefault(); toggleWide(); return; }
  if (e.key === 't') {
    const row = t.closest('.row'), id = at.wp ?? row?.dataset.id;
    if (id) { e.preventDefault(); openLog(at.wp ? $('plog') : row.querySelector('[data-log]') ?? row.querySelector('.c-id') ?? row, id); }
    return;
  }
  const inPanel = t.closest('.panel');
  const d = { j: 1, k: -1, ...(inPanel ? {} : { ArrowDown: 1, ArrowUp: -1 }) }[e.key];   // in the panel the arrows scroll the text
  if (d) { e.preventDefault(); step(d, e.repeat); return; }
  if (e.key === '/') { e.preventDefault(); $('filter').focus(); $('filter').select(); return; }
  const key = { s: 'status', a: 'assignee' }[e.key];
  if (key) {
    const from = at.wp ? $('acts') : t.closest('.row'), b = from?.querySelector(`[data-edit="${key}"]`);
    if (b?.offsetHeight) { e.preventDefault(); openMenu(b); }
  }
});

// Resting on a story fetches what the panel will need; reaching a status chip fetches its choices.
let restTimer = 0, restingOn = null;
$('list').addEventListener('pointerover', e => {
  const id = e.target.closest('.row')?.dataset.id ?? null;
  if (e.target.closest('[data-edit]')) formOf(wps.get(id)).catch(() => {});   // the choices are there by the time it is pressed
  if (id === restingOn) return;
  restingOn = id;
  clearTimeout(restTimer);
  if (id && !extras.has(id)) restTimer = setTimeout(() => { if (!loadingExtras.size) loadExtras(id); }, 260);
}, { passive: true });

// The status under the pointer is spelled out beside the bar.
const spell = e => {
  const g = view?.groups.find(x => x.label === e.target.closest?.('[data-jump]')?.dataset.jump);
  if ($('flowtext')) $('flowtext').innerHTML = g ? `<span><b>${esc(g.label)}</b></span><span>${plural(g.count, 'item')}</span>${g.points ? `<span>${g.points} points</span>` : ''}` : flowText();
};
$('flow').addEventListener('pointerover', spell);
$('flow').addEventListener('pointerleave', spell);
$('flow').addEventListener('focusin', spell);
$('flow').addEventListener('focusout', () => { if ($('flowtext')) $('flowtext').innerHTML = flowText(); });

// ─── Sheet width ──────────────────────────────────────────────────────────────

const SHEET_KEY = 'blm-worklist-sheet';   // percent of the window, this browser only
const LIST_MIN = 520, NORMAL = 48;        // LIST_MIN: --list-min in worklist.css
let width = NORMAL;
/** Past the point where the list would get too narrow, the sheet goes on growing over it. */
function setSheet(pct, save) {
  const split = $('split'), w = split.clientWidth || innerWidth;
  width = Math.round(Math.min(100, Math.max(26, pct)) * 10) / 10;
  for (const e of [$('list'), $('panel')]) e.style.setProperty('--w', `${width}%`);
  split.classList.toggle('over', w * (1 - width / 100) - 32 < LIST_MIN);
  $('grip').setAttribute('aria-valuenow', Math.round(width));
  $('wide').setAttribute('aria-pressed', width >= 90);
  if (save) try { localStorage.setItem(SHEET_KEY, width); } catch { /* storage blocked */ }
}
let saved = 0;
try { saved = Number(localStorage.getItem(SHEET_KEY)); } catch { /* storage blocked */ }
setSheet(saved || NORMAL);

let before = NORMAL;   // the width to come back to from full
/** Full width and back. The sheet is laid out once, at the wider of the two, and slides. */
function toggleWide() {
  const panel = $('panel'), wide = width < 90, left = () => panel.getBoundingClientRect().left, from = left();
  if (wide) before = width;
  const to = wide ? 100 : before >= 90 ? NORMAL : before;
  if (still() || panel.hidden) { setSheet(to, true); return; }
  if (wide) {
    makeRoom(() => { setSheet(to, true); fit(); });
    panel.animate({ transform: [`translateX(${from - left()}px)`, 'none'] }, MOVE);
  } else {
    setSheet(to); const by = left() - from; setSheet(100);
    panel.animate({ transform: ['none', `translateX(${by}px)`] }, { duration: 280, easing: token('--ease-move') }).onfinish = () => makeRoom(() => { setSheet(to, true); fit(); });
  }
}

const pctAt = x => { const r = $('split').getBoundingClientRect(); return (r.right - 20 - x) / r.width * 100; };
$('grip').addEventListener('pointerdown', e => {
  if (e.button) return;
  e.preventDefault();
  $('grip').setPointerCapture(e.pointerId);
  const hold = e.clientX - $('panel').getBoundingClientRect().left;   // the edge stays where the hand took it
  let x = e.clientX, frame = 0;
  const move = ev => { x = ev.clientX; frame ||= requestAnimationFrame(() => { frame = 0; setSheet(pctAt(x - hold)); }); };
  const end = () => {
    cancelAnimationFrame(frame);
    if (x !== e.clientX) setSheet(pctAt(x - hold), true);
    $('grip').removeEventListener('pointermove', move);
    $('grip').removeEventListener('lostpointercapture', end);
  };
  $('grip').addEventListener('pointermove', move);
  $('grip').addEventListener('lostpointercapture', end);
});
$('grip').addEventListener('dblclick', toggleWide);
$('grip').addEventListener('keydown', e => {
  const d = { ArrowLeft: 4, ArrowRight: -4 }[e.key];
  if (d) { e.preventDefault(); e.stopPropagation(); setSheet(width + d, true); }
});
addEventListener('resize', () => setSheet(width));
new ResizeObserver(() => fit()).observe($('list'));

// ─── Start ────────────────────────────────────────────────────────────────────

addEventListener('message', e => {
  if (e.source !== window.parent || e.origin !== HOST || e.data?.type !== 'pop') return;
  const next = parsePath(e.data.path);
  if (view && listOf(next) === shown) {   // the same list: a story opened, closed, or made full
    const id = next.wp;
    at.tab = next.tab;
    if (next.full !== at.full) { setFull(next.full); if (!next.full) fit(); if (id && id === at.wp) paintPanel(); }
    if (id !== at.wp) showStory(id);
    if (!next.full) placeSel(false);
    return;
  }
  at = next;
  start();
});

const root = document.documentElement;
const SETTINGS = {
  __blm_theme: v => { root.dataset.theme = v === 'light' ? 'light' : 'dark'; },
  __blm_cards_bg: v => globalThis.blmCardsTint(v),   // Settings → Background colour (cards-look.js)
  __blm_ios_compact: v => { root.classList.toggle('compact', v === true); fit(); },
  [ACTIVITY_KEY]: v => { if (v) shows = { ...shows, ...v }; if (at.wp) paintTabs(); },
  [ACTIVITY_ON]: v => { showsOn = v !== false; if (at.wp) paintTabs(); },
  __blm_confirm_subtasks: v => { rules.subtasks = v !== false; },
  __blm_fixed_version: v => { rules.fixed = v !== false; },
  __blm_auto_progress: v => { rules.progress = v !== false; },
  __blm_fixed_version_cfg: v => { rules.cfg = { ...RULES.cfg, ...v }; },
  __blm_quote: v => { quoteOn = v !== false; paintQuote(); },
  __blm_burndown_button: v => { burndownOn = v !== false; if (view) paintHead(); },
  __blm_jira_animation: v => { animations = v !== false; root.classList.toggle('still', !animations); },
};
const stored = await chrome.storage.local.get([...Object.keys(SETTINGS), FLOW_KEY]);
flow = stored[FLOW_KEY] ?? {};
for (const [k, apply] of Object.entries(SETTINGS)) apply(stored[k]);
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local') for (const k of Object.keys(SETTINGS)) if (k in c) SETTINGS[k](c[k].newValue); });
me = await cachedMe();
await nav.init(me && { id: String(me.id), name: me.name });
$('bell').href = `${HOST}/notifications`;

start();
tell({ type: 'ready' });
