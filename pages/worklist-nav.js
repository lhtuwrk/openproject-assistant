// worklist-nav.js — the way around OpenProject on our own pages: the bar on top (project, quick add,
// pins, search, modules, notifications, help, account) and the side menu (the project's modules, and
// its saved views under Work packages).
//
// OpenProject has no API for its menus, but every page of it carries them as plain links, already
// cut down to what this user may see: they are read from one page of the project (readMenu) and kept
// in chrome.storage.local.__blm_nav for the next visit. Saved views come from the queries API. The
// pins are pinned-backlog.js's own (__blm_pinned_backlog), so both places show the same ones.

import { fetchSavedViews, fetchPageHtml, fetchActiveProjects, fetchUnreadCount, sprintCalendar } from '../shared/api.js';
import { currentSprint, todayStr } from '../shared/me.js';

const NAV_KEY = '__blm_nav';                  // { <project slug or "">: { at, name, modules, adds, global, user, help, views } }
const NAV_KEEP = 12, NAV_FRESH = 5 * 60_000;
const PIN_KEY = '__blm_pinned_backlog', PIN_MAX = 20;
const SIDE_KEY = 'blm-worklist-side';         // 'closed' when the reader folded the side menu away

const $ = id => document.getElementById(id);
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The menus in one of OpenProject's pages, as { name, href } with paths for its own pages. */
export function readMenu(html, host) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const read = a => {
    const raw = a.getAttribute('href') ?? '';
    if (!raw || raw.startsWith('#')) return null;
    let u;
    try { u = new URL(raw, `${host}/`); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const name = clean(a.querySelector('.op-menu--item-title')?.textContent || a.textContent || a.getAttribute('aria-label') || a.title);
    return name ? { name, href: u.origin === host ? u.pathname + u.search : u.href } : null;
  };
  const once = list => [...new Map(list.filter(Boolean).map(x => [x.href, x])).values()];
  const modules = once([...doc.querySelectorAll('#main-menu ul.menu_root > li')].map(li => {
    const x = read(li.querySelector('a.op-menu--item-action') ?? li.querySelector('a[href]') ?? li);
    return x && { ...x, key: li.dataset.name ?? '' };
  }));
  const head = once([...(doc.querySelector('.op-app-header, #top-menu, header') ?? doc.createElement('i')).querySelectorAll('a[href]')].map(read)).filter(x => !/^Jump to/i.test(x.name));
  const is = re => x => re.test(x.href);
  const adds = head.filter(is(/^\/.*\/work_packages\/new/)), user = head.filter(is(/^\/(my|users|admin|logout|account)(\/|$|\?)/)), help = head.filter(is(/^https?:/)).slice(0, 8);
  return { modules, adds, user, help, global: head.filter(x => ![...adds, ...user, ...help].includes(x) && x.href !== '/login') };
}

/** Same place: same path, and the same saved view when it is one (as in pinned-backlog.js). */
function samePlace(a, b, host) {
  try {
    const x = new URL(a, host), y = new URL(b, host), q = u => u.searchParams.get('query_id');
    const path = u => u.pathname.replace(/\/details\/\d+.*$/, '').replace(/\/$/, '');
    return x.origin === y.origin && path(x) === path(y) && q(x) === q(y);
  } catch { return a === b; }
}

const ICON = { overview: 'm-info', activity: 'm-clock', roadmap: 'm-road', work_packages: 'm-list', backlogs: 'm-stack', gantt: 'm-road', boards: 'm-board', board_view: 'm-board', calendar_view: 'm-cal', team_planner_view: 'm-cal', meetings: 'm-cal', costs: 'm-clock', reports: 'm-clock', members: 'm-people', settings: 'm-gear', projects: 'm-stack', home: 'm-info', news: 'm-doc' };

export function createNav({ HOST, esc, icon, face, showMenu, slideSide, place, goTo, toast }) {
  let slug = null, nav = null, all = {}, pins = [], me = null, find = '', openGroups = new Set(['Sprints', 'Favorites']), projects = null;
  const same = (a, b) => samePlace(a, b, HOST);
  const put = (el, html) => { if (el._html === html) return; el._html = html; el.innerHTML = html; };

  // ── Painting ──
  const tone = c => /^(#[0-9a-f]{3,8}|[a-z]+|(rgb|hsl|oklch)a?\([\d.%,/ a-z]+\))$/i.test(c ?? '') ? ` data-c style="--c: ${esc(c)}"` : '';
  function paintTop() {
    const here = place();
    put($('switch'), `<span class="ell">${esc(nav?.name || slug || 'All projects')}</span>${icon('i-chevron')}`);
    $('add').hidden = !nav?.adds?.length;
    put($('pins'), pins.map((p, i) => `<span class="pin" draggable="true" data-pinned="${i}"${tone(p.color)}${same(p.href, here) ? ' data-here' : ''}><a href="${esc(new URL(p.href, HOST).href)}" title="${esc(p.title)}" draggable="false">${esc(p.title)}</a><button type="button" data-repin="${i}" aria-label="Rename or colour ${esc(p.title)}" title="Rename or colour">${icon('i-pen')}</button><button type="button" data-unpin="${i}" aria-label="Unpin ${esc(p.title)}" title="Unpin">${icon('i-close')}</button></span>`).join('')
      + (pins.some(p => same(p.href, here)) ? '' : `<button type="button" class="round" data-pin aria-label="Pin this page" title="Pin this page">${icon('m-pin')}</button>`));
    put($('account'), me ? face(me.id, me.name) : icon('m-people'));
  }

  // A view named after a sprint ("Credit Utility 26.12.C") belongs to the sprints, which have an order of
  // their own; the rest are the reader's favorites, then everybody's.
  const SPRINT = /\b(\d{2}\.\d{2}\.[A-D])$/, SHOW = 8;
  const DAY = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short' }), day = d => DAY.format(new Date(`${d}T12:00:00`));
  const calendar = Object.fromEntries(sprintCalendar(todayStr(), { past: 60, future: 4 }).map(s => [s.name, s]));
  function groups() {
    const all = nav?.views ?? [], now = currentSprint()?.name ?? '', code = v => SPRINT.exec(v.name)?.[1];
    const sprints = all.filter(code).sort((a, b) => code(b).localeCompare(code(a)) || a.name.localeCompare(b.name)), rest = all.filter(v => !code(v));
    // The next one, the one running, and the two before it.
    const codes = [...new Set(sprints.map(code))], i = codes.findIndex(c => c <= now), near = new Set(codes.slice(Math.max(0, i - 1), Math.max(0, i) + 3));
    const dress = v => { const c = code(v), s = calendar[c], own = nav?.name && v.name === `${nav.name} ${c}`; return { ...v, label: own ? c : v.name, note: c === now ? 'Now' : own && s ? `${day(s.startDate)} – ${day(s.endDate)}` : '', now: c === now }; };
    return [
      ['Sprints', sprints.map(dress), sprints.filter(v => near.has(code(v))).length ? v => near.has(code(v)) : null],
      ['Favorites', rest.filter(v => v.star).map(v => ({ ...v, label: v.name }))],
      ['Public', rest.filter(v => !v.star && v.public).map(v => ({ ...v, label: v.name }))],
      ['Private', rest.filter(v => !v.star && !v.public).map(v => ({ ...v, label: v.name }))],
    ].filter(([, l]) => l.length);
  }
  let more = new Set();   // groups shown to their end
  function paintSide() {
    const here = place(), base = slug ? `/projects/${encodeURIComponent(slug)}` : '', url = v => `${base}/work_packages?query_id=${v.id}`;
    const link = (name, href, inside, title = name) => `<a href="${esc(new URL(href, HOST).href)}"${same(href, here) ? ' aria-current="page"' : ''} title="${esc(title)}">${inside ?? `<span class="ell">${esc(name)}</span>`}</a>`;
    const row = v => `<li${pins.some(p => same(p.href, url(v))) ? ' class="pinned"' : ''}>${link(v.label, url(v), `<span class="ell">${esc(v.label)}</span>${v.note ? `<small${v.now ? ' class="now"' : ''}>${esc(v.note)}</small>` : ''}`, v.name)}<button type="button" class="topin" data-topin="${esc(url(v))}" data-title="${esc(v.name)}" aria-pressed="${pins.some(p => same(p.href, url(v)))}" aria-label="Pin ${esc(v.name)}" title="Pin to the top bar">${icon('m-pin')}</button></li>`;
    const mods = (nav?.modules ?? []).map(m => `<li>${link(m.name, m.href, `${icon(ICON[m.key] ?? 'm-doc')}<span class="ell">${esc(m.name)}</span>`)}</li>`).join('') || '<li class="hint">Loading the menu…</li>';
    let lists = '';
    const q = find.trim().toLowerCase();
    if (q) {
      const hits = groups().flatMap(([, l]) => l).filter(v => q.split(/\s+/).every(w => v.name.toLowerCase().includes(w)));
      lists = hits.length ? `<ul>${hits.slice(0, 40).map(v => row({ ...v, label: v.name, note: v.now ? 'Now' : '' })).join('')}</ul>` : '<p class="hint">No view by that name.</p>';
    } else {
      lists = groups().map(([g, l, near]) => {
        const on = openGroups.has(g), cut = more.has(g) ? l : near ? l.filter(near) : l.slice(0, SHOW), at = l.find(v => same(url(v), here)), shown = !at || cut.includes(at) ? cut : [...cut, at];
        return `<section><button type="button" class="vgroup" data-vgroup="${g}" aria-expanded="${on}">${g}<span>${l.length}</span>${icon('i-chevron')}</button>${on ? `<ul>${shown.map(row).join('')}</ul>${l.length > shown.length ? `<button type="button" class="vmore" data-vmore="${g}">${g === 'Sprints' ? 'All sprints' : `${l.length - shown.length} more`}</button>` : more.has(g) && l.length > (near ? l.filter(near).length : SHOW) ? `<button type="button" class="vmore" data-vmore="${g}">Show less</button>` : ''}` : ''}</section>`;
      }).join('');
    }
    put($('sidelist'), `<ul class="mods">${mods}</ul>${nav?.views?.length ? `<div class="views"><label class="field">${icon('i-search')}<input type="search" id="viewfind" value="${esc(find)}" placeholder="Find a view" aria-label="Find a saved view. Enter opens the first"></label>${lists}</div>` : ''}`);
  }
  function paint() { paintTop(); paintSide(); }

  // ── Reading ──
  async function refresh() {
    const want = slug, key = want ?? '';
    if (nav && Date.now() - nav.at < NAV_FRESH) return;
    const page = want ? `/projects/${encodeURIComponent(want)}/work_packages` : '/projects';
    const [menu, saved] = await Promise.all([
      fetchPageHtml(page).then(h => readMenu(h, HOST)).catch(() => null),
      want ? fetchSavedViews(want).catch(() => null) : [],
    ]);
    if (!menu?.modules.length && !saved) return;   // signed out or unreachable: what we knew stays
    const old = all[key] ?? {};
    const next = { ...old, ...(menu?.modules.length ? menu : {}), at: Date.now() };
    if (saved) next.views = saved.map(v => ({ id: v.id, name: clean(v.name), star: v.starred === true, public: v.public === true }));
    next.name = want ? clean(saved?.find(v => v._links.project?.title)?._links.project.title) || old.name || want : '';
    all[key] = next;
    const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, NAV_KEEP);
    all = Object.fromEntries(keep);
    chrome.storage.local.set({ [NAV_KEY]: all }).catch(() => {});
    if (slug === want) { nav = next; paint(); }
  }
  async function countUnread() {
    const n = await fetchUnreadCount().catch(() => null);
    if (n === null) return;
    $('unread').hidden = !n;
    $('unread').textContent = n > 99 ? '99+' : n;
    $('bell').setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  }

  // ── Menus ──
  const links = (list, search = '') => {
    $('menu').ask = null;
    $('menu').innerHTML = `${search}<div class="opts">${list.map(x => `<a href="${esc(new URL(x.href, HOST).href)}"${/^https?:/.test(x.href) ? ' target="_blank" rel="noopener"' : ''} data-title="${esc(x.name.toLowerCase())}">${esc(x.name)}</a>`).join('') || '<div class="hint">Nothing here.</div>'}</div>`;
  };
  async function openProjects(anchor) {
    const field = `<label class="field">${icon('i-search')}<input type="search" placeholder="Find a project" aria-label="Find a project"></label>`;
    links([], field);
    const again = showMenu(anchor), menu = $('menu'), mine = menu.ask = {}, input = menu.querySelector('input');
    menu.querySelector('.opts').innerHTML = '<div class="hint">Loading…</div>';
    input.focus();
    try { projects ??= (await fetchActiveProjects()).sort((a, b) => a.name.localeCompare(b.name)); } catch (e) { menu.querySelector('.opts').innerHTML = `<div class="hint">${esc(e.message)}</div>`; return; }
    if (menu.ask !== mine) return;
    // The same page of the other project where it has one, as OpenProject's own list does for work packages.
    const to = p => `/projects/${encodeURIComponent(p.identifier)}/${/\/backlogs$/.test(place()) ? 'backlogs' : 'work_packages'}`;
    const show = () => { const q = input.value.trim().toLowerCase(); menu.querySelector('.opts').innerHTML = `${projects.filter(p => p.name.toLowerCase().includes(q)).map(p => `<a href="${esc(HOST + to(p))}" data-title="${esc(p.name.toLowerCase())}"${p.identifier === slug ? ' aria-current="true"' : ''}>${esc(p.name)}${p.identifier === slug ? icon('i-check') : ''}</a>`).join('') || '<div class="hint">No project by that name.</div>'}<a href="${esc(`${HOST}/projects`)}" data-title="all projects" class="quiet">All projects</a>`; };
    show(); again();
    input.oninput = show;
  }

  // ── Pins ──
  const savePins = list => chrome.storage.local.set({ [PIN_KEY]: list.slice(0, PIN_MAX) }).catch(e => toast(`The pin wasn't saved: ${e.message}`));
  const togglePin = (href, title) => {
    const i = pins.findIndex(p => same(p.href, href));
    savePins(i >= 0 ? pins.filter((_, n) => n !== i) : [{ href, title, pinnedAt: Date.now() }, ...pins]);
  };

  const COLORS = ['#2f5fe0', '#0f9d8a', '#2e9e4f', '#d99a00', '#e8702a', '#d6336c', '#8e44ad', '#6b7280'];   // as in pinned-backlog.js
  function editPin(anchor, i) {
    const pin = pins[i], menu = $('menu');
    if (!pin) return;
    let color = pin.color ?? '';
    menu.ask = null;
    menu.innerHTML = `<form class="ask"><label class="typed"><span>Name</span><input name="title" maxlength="80" value="${esc(pin.title)}" autocomplete="off"></label>
      <div class="swatches" role="group" aria-label="Colour">${['', ...COLORS].map(c => `<button type="button" data-color="${c}"${c ? ` style="--c: ${c}"` : ''} aria-pressed="${c === color}" aria-label="${c ? `Colour ${COLORS.indexOf(c) + 1}` : 'No colour'}"></button>`).join('')}</div>
      <div class="ends"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary">Save</button></div></form>`;
    showMenu(anchor);
    const form = menu.querySelector('form');
    form.elements.title.select();
    form.onclick = e => { const b = e.target.closest('[data-color]'); if (b) { color = b.dataset.color; form.querySelectorAll('[data-color]').forEach(x => x.setAttribute('aria-pressed', x === b)); } if (e.target.closest('[data-no]')) menu.hidePopover(); };
    form.onsubmit = e => {
      e.preventDefault();
      const { color: _, ...rest } = pin;
      savePins(pins.map((p, n) => n === i ? { ...rest, title: clean(form.elements.title.value) || pin.title, ...(color ? { color } : {}) } : p));
      menu.hidePopover();
    };
  }
  let held = null;
  const sideOf = e => { const el = e.target.closest?.('.pin'); if (!el || held === null) return null; const r = el.getBoundingClientRect(); return { el, to: Number(el.dataset.pinned), after: e.clientX > r.left + r.width / 2 }; };
  const unmark = () => document.querySelectorAll('.pin.before, .pin.after').forEach(x => x.classList.remove('before', 'after'));
  $('pins').addEventListener('dragstart', e => { const el = e.target.closest?.('.pin'); if (!el) return; held = Number(el.dataset.pinned); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', pins[held].title); el.classList.add('held'); });
  $('pins').addEventListener('dragover', e => { const s = sideOf(e); unmark(); if (!s || s.to === held) return; e.preventDefault(); s.el.classList.add(s.after ? 'after' : 'before'); });
  $('pins').addEventListener('drop', e => { const s = sideOf(e); if (!s || s.to === held) return; e.preventDefault(); const list = [...pins], [x] = list.splice(held, 1); list.splice(s.to + (s.after ? 1 : 0) - (held < s.to ? 1 : 0), 0, x); savePins(list); });
  $('pins').addEventListener('dragend', () => { held = null; unmark(); document.querySelector('.pin.held')?.classList.remove('held'); });

  // ── Side menu, folded or not ──
  const narrow = matchMedia('(max-width: 900px)');
  function setSide(open, save) {
    const toggle = () => document.body.classList.toggle('nav-open', open);
    if (save) slideSide(open, toggle); else toggle();
    $('burger').setAttribute('aria-expanded', open);
    if (save && !narrow.matches) try { localStorage.setItem(SIDE_KEY, open ? 'open' : 'closed'); } catch { /* storage blocked */ }
  }
  let folded = false;
  try { folded = localStorage.getItem(SIDE_KEY) === 'closed'; } catch { /* storage blocked */ }
  setSide(!folded && !narrow.matches);

  document.addEventListener('click', e => {
    const t = e.target, hit = s => t.closest(s);
    let b;
    if (hit('#burger')) setSide(!document.body.classList.contains('nav-open'), true);
    else if ((b = hit('#switch'))) openProjects(b);
    else if ((b = hit('#add'))) { links(nav?.adds ?? []); showMenu(b); }
    else if ((b = hit('#apps'))) { links([{ name: 'Projects', href: '/projects' }, ...(nav?.global ?? []).filter(x => x.href !== '/projects')]); showMenu(b); }
    else if ((b = hit('#help'))) { links(nav?.help ?? []); showMenu(b); }
    else if ((b = hit('#account'))) { links(nav?.user?.length ? nav.user : [{ name: 'My page', href: '/my/page' }]); showMenu(b); }
    else if (hit('[data-pin]')) togglePin(place(), $('title').textContent);
    else if ((b = hit('[data-repin]'))) editPin(b, Number(b.dataset.repin));
    else if ((b = hit('[data-unpin]'))) savePins(pins.filter((_, i) => i !== Number(b.dataset.unpin)));
    else if ((b = hit('[data-topin]'))) togglePin(b.dataset.topin, b.dataset.title);
    else if ((b = hit('[data-vgroup]'))) { const g = b.dataset.vgroup; if (!openGroups.delete(g)) openGroups.add(g); paintSide(); }
    else if ((b = hit('[data-vmore]'))) { const g = b.dataset.vmore; if (!more.delete(g)) more.add(g); paintSide(); }
    else if (hit('#scrim')) setSide(false);
    if (narrow.matches && hit('#side a')) setSide(false);
  });
  document.addEventListener('input', e => {
    if (e.target.id !== 'viewfind') return;
    find = e.target.value;
    const at = e.target.selectionStart;
    paintSide();
    $('viewfind').focus();
    $('viewfind').setSelectionRange(at, at);
  });
  document.addEventListener('keydown', e => {
    if (e.target.id !== 'viewfind') return;
    if (e.key === 'Enter') { const a = find.trim() && document.querySelector('.views li a'); if (a) { find = ''; e.target.blur(); goTo(a.href); } }
    if (e.key === 'Escape' && find) { e.stopPropagation(); find = ''; paintSide(); $('viewfind').focus(); }
  }, true);
  $('gosearch').addEventListener('submit', e => {   // a number goes straight to its story
    const q = e.target.elements.q.value.trim(), id = /^#?(\d{2,})$/.exec(q)?.[1];
    if (id) { e.preventDefault(); goTo(`/work_packages/${id}/overview`); }
  });
  $('gosearch').action = `${HOST}/search`;
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && PIN_KEY in c) { pins = c[PIN_KEY].newValue ?? []; paint(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) countUnread(); });

  return {
    async init(who) {
      const s = await chrome.storage.local.get([NAV_KEY, PIN_KEY]);
      all = s[NAV_KEY] ?? {}; pins = Array.isArray(s[PIN_KEY]) ? s[PIN_KEY] : []; me = who;
    },
    /** Called on every change of page: shows what is known of the project at once, then what is new. */
    update(project) {
      const changed = slug !== project || !nav;
      slug = project;
      nav = all[slug ?? ''] ?? null;
      if (changed) find = '';
      paint();
      refresh();
      countUnread();
    },
    repaint: paint,
  };
}
