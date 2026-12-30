// shell.js — the page around the content of the fast pages (see boot.js). OpenProject writes its top bar and
// side menu on the server, cut down to what this user may see; what its app would have filled in there is
// done here: project list, search, bell, saved views, folding. Also the pop-up menus.

import { esc, clean, idOf, icon, get, once, face, put, $, cfg } from './kit.js';
import { STATIC } from './list.js';

export const shell = { project: null, me: null };

/** Waits for OpenProject's html and makes it ready to be filled in. Throws when it isn't the page we know. */
export async function buildShell() {
  if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));
  const meta = n => document.querySelector(`meta[name="${n}"]`)?.dataset, p = meta('current_project'), u = meta('current_user');
  if (!$('#wrapper') || !$('#content openproject-base') || !u?.id) throw new Error('not a page we know, or signed out');
  if (!/^en/.test(document.documentElement.lang)) throw new Error('our texts are English only');
  shell.project = p ? { id: p.projectId, name: p.projectName, slug: p.projectIdentifier } : null;
  shell.me = cfg.me = { id: u.id, name: u.name };
  $('op-toasts-container').innerHTML = '<div class="op-toast--wrapper"><div class="op-toast--casing"></div></div>';
  lighten();
  menuWidth();
  fill();
  $('#wrapper').style.display = '';   // shown by a script of the page's otherwise
}

/**
 * OpenProject's sheet has a rule that starts with a bare ":has(…)" (it hides the breadcrumb beside an Enterprise
 * offer). Any element could be its subject, so with it Chrome restyles the whole page each time something is
 * put into it: some 200 ms on a list of 25. It has nothing to do on these pages.
 */
function lighten() {
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    const go = () => { try { const s = link.sheet; for (let i = s.cssRules.length - 1; i >= 0; i--) if (/(^|,\s*):has\(/.test(s.cssRules[i].selectorText ?? '')) s.deleteRule(i); } catch { /* another site's: it stays */ } };
    if (link.sheet) go(); else link.addEventListener('load', go, { once: true });
  }
}

// ─── Side menu, folded or not ─────────────────────────────────────────────────

const WIDTH = 'openProject-mainMenuWidth', SHUT = 'openProject-mainMenuCollapsed';   // OpenProject's own keys
const kept = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* storage blocked */ } return null; };
let width = 230;
function menuWidth(to) {
  width = to ?? (kept(SHUT) === 'true' || innerWidth < 680 ? 0 : Number(kept(WIDTH)) || 230);
  if (width < 11) width = 0; else width = Math.min(width, innerWidth - 520);
  document.documentElement.style.setProperty('--main-menu-width', `${width}px`);
  document.querySelectorAll('.can-hide-navigation').forEach(e => e.classList.toggle('hidden-navigation', !width));
  const b = $('#main-menu-toggle');
  if (b) b.title = width ? 'Collapse project menu' : 'Expand project menu';
}
function toggleMenu() {
  if (width) { menuWidth(0); kept(SHUT, 'true'); }
  else { const w = Number(kept(WIDTH)); menuWidth(w >= 11 ? w : 230); kept(WIDTH, String(width)); kept(SHUT, 'false'); }
  setTimeout(() => [...document.querySelectorAll('#main-menu [class*="-menu-item"]')].find(x => x.checkVisibility())?.focus(), 500);   // as OpenProject does
}

// ─── What OpenProject's app fills in ──────────────────────────────────────────

let views = null, find = '';
const shutGroups = new Set();
function fill() {
  const p = shell.project, set = (s, html) => put($(s), html);
  set('main-menu-toggle', `<button id="main-menu-toggle" aria-haspopup="true" type="button" class="op-app-menu--item-action" title="Collapse project menu"><op-icon aria-hidden="true" class="op-icon--wrapper icon-hamburger"><i aria-hidden="true"></i></op-icon><op-icon aria-hidden="true" class="op-icon--wrapper icon-close"><i aria-hidden="true"></i></op-icon></button>`);
  $('main-menu-toggle')?.classList.add('op-app-menu', 'op-main-menu-toggle');
  $('op-header-project-select')?.classList.add('op-header-project-select');
  set('op-header-project-select', `<spot-drop-modal class="op-project-list-modal spot-drop-modal"><button id="projects-menu" accesskey="5" aria-haspopup="true" type="button" class="op-app-menu--item-action"><span class="op-app-menu--item-title ellipsis">${esc(p?.name ?? 'Select a project')}</span><i class="op-app-menu--item-dropdown-indicator button--dropdown-indicator"></i></button></spot-drop-modal>`);
  set('global-search-input', `<div class="top-menu-search"><op-autocompleter class="global-search op-autocompleter"><div class="inline-label"><ng-select role="listbox" id="global-search-input" class="top-menu-search--input ng-select ng-select-single ng-select-searchable ng-select-clearable ng-select-typeahead"><div class="ng-select-container"><div class="ng-value-container"><div class="ng-placeholder">Search ...</div><div class="ng-input"><input role="combobox" type="text" accesskey="4" autocomplete="off" class="global-search--input" aria-expanded="false" aria-label="Search"></div></div><span class="ng-arrow-wrapper"><span class="ng-arrow"></span></span></div></ng-select></div></op-autocompleter><button type="button" id="top-menu-search-button" class="top-menu-search--button search-form-normal" title="Search">${icon('icon5 icon-search ellipsis')}</button></div>`);
  $('.op-app-header')?.setAttribute('data-qa-search-open', '1');
  bell();
  for (const e of document.querySelectorAll('op-principal[data-principal]')) {
    let u = null;
    try { u = JSON.parse(e.dataset.principal); } catch { continue; }
    e.classList.add('op-principal');
    put(e, face(u.href, u.name));
  }
  set('main-menu-resizer', `<resizer class="main-menu--resizer"><div class="resizer-toggle-container"><button type="button" class="spot-link main-menu--navigation-toggler open" title="Collapse project menu">${icon('icon-resizer-vertical-lines')}</button></div></resizer>`);
  paintViews();
  // Entries with something below them get an arrow into it and a heading that leads back out. The page's own stands open.
  for (const li of document.querySelectorAll('.menu_root > li')) {
    const a = li.querySelector(':scope > a'), ul = li.querySelector(':scope > .main-menu--children');
    if (!a) continue;
    const box = document.createElement('div');
    box.className = 'main-item-wrapper';
    if (a.id) box.id = `${a.id}-wrapper`;
    a.replaceWith(box);
    if (ul) a.innerHTML = `<span class="ellipsis">${a.innerHTML}</span>`;
    box.append(a);
    if (!ul) continue;
    box.insertAdjacentHTML('beforeend', '<a class="toggler" href="#" title="Details"><i class="icon6 icon-toggler icon-arrow-right3" aria-hidden="true"></i><span class="hidden-for-sighted"></span></a>');
    box.insertAdjacentHTML('afterend', `<div class="main-menu--children-menu-header"><a class="main-menu--arrow-left-to-project" href="#" title="Up"><i class="icon-arrow-left1" aria-hidden="true"></i></a><a href="${esc(a.getAttribute('href'))}" class="main-menu--parent-node ellipsis">${esc(clean(a.querySelector('.op-menu--item-title')?.textContent))}</a></div>`);
  }
  const root = $('.menu_root'), here = location.pathname.includes('/work_packages') ? $('.menu_root > li[data-name="work_packages"]') : null;
  for (const d of document.querySelectorAll('#menu-sidebar > div')) if (!d.textContent.trim()) d.classList.add('-hidden');
  root?.classList.add(here ? 'closed' : 'open');
  here?.classList.add('open');
  menuWidth(width);
}

let unread = 0;
function bell() {
  put($('op-in-app-notification-bell'), `<a class="op-ian-bell op-app-menu--item-action" href="/notifications">${icon('icon-bell')}${unread ? `<span class="op-ian-bell--indicator op-bubble op-bubble_alt_highlighting" data-qa-selector="op-ian-notifications-count">${unread > 99 ? '99+' : unread}</span>` : ''}</a>`);
}
export async function countUnread() {
  const d = await get(`/api/v3/notifications?pageSize=0&filters=${encodeURIComponent('[{"readIAN":{"operator":"=","values":["f"]}}]')}`).catch(() => null);
  if (d && d.total !== unread) { unread = d.total; bell(); }
}

export const listBase = () => shell.project ? `/projects/${encodeURIComponent(shell.project.slug)}/work_packages` : '/work_packages';
function paintViews() {
  const box = $('op-view-select');
  if (!box) return;
  const base = listBase(), own = STATIC.map(s => ({ title: s.name, href: `${base}?query_props=${encodeURIComponent(s.props)}` }));
  const at = n => own.find(x => x.title === n);
  const fixed = [{ title: 'All open', href: base }, at('Latest activity'), at('Recently created'), at('Gantt chart'), at('Overdue'), ...(shell.project ? [{ title: 'Summary', href: `${base}/report` }] : []), at('Created by me'), at('Assigned to me')];
  const of = f => (views ?? []).filter(f).map(v => ({ title: clean(v._links.query.title), href: `${base}?query_id=${idOf(v._links.query.href)}` }));
  const q = find.trim().toLowerCase(), has = t => t.toLowerCase().includes(q);
  const groups = [['Favorite', of(v => v.starred)], ['Default', views ? fixed : []], ['Public', of(v => v.public && !v.starred)], ['Private', of(v => !v.public && !v.starred)]].map(([t, l]) => [t, !q || has(t) ? l : l.filter(x => has(x.title))]).filter(([, l]) => l.length);
  if (!box.firstElementChild) box.innerHTML = `<div id="viewSelect" class="searchable-menu"><div class="searchable-menu--search-container"><div class="searchable-menu--search-bar"><label for="query-title-filter" class="hidden-for-sighted">Search saved views</label><input type="text" name="query-title-filter" id="query-title-filter" class="searchable-menu--search-input ellipsis" placeholder="Search" autocomplete="off"><i class="icon-search searchable-menu--search-icon"></i></div><p class="searchable-menu--no-results-container" hidden>No items found</p><op-sidemenu class="op-view-select--search-results op-sidemenu"><ul class="op-sidemenu--items searchable-menu--search-ul"></ul></op-sidemenu></div></div>`;
  $('.searchable-menu--no-results-container', box).hidden = !views || !!groups.length;
  put($('.searchable-menu--search-ul', box), groups.map(([t, l]) => `<li class="op-sidemenu--item"><op-sidemenu class="op-sidemenu"><button type="button" class="op-sidemenu--title" data-fold="${t}"><span aria-hidden="true" class="icon3 icon-small ${shutGroups.has(t) ? 'icon-arrow-down1' : 'icon-arrow-up1'}"></span> ${t} </button><ul class="op-sidemenu--items${shutGroups.has(t) ? ' op-sidemenu--items_collapsed' : ''}">${l.map(x => `<li class="op-sidemenu--item"><a class="op-sidemenu--item-action" href="${esc(x.href)}"><span class="op-sidemenu--item-title">${esc(x.title)} </span></a></li>`).join('')}</ul></op-sidemenu></li>`).join(''));
}
export async function loadViews() {
  const f = [{ type: { operator: '=', values: ['Views::WorkPackagesTable'] } }, { project: shell.project ? { operator: '=', values: [shell.project.id] } : { operator: '!*', values: [] } }];
  const d = await get(`/api/v3/views?pageSize=1000&filters=${encodeURIComponent(JSON.stringify(f))}`).catch(() => null);
  // The way out of the side menu gets the focus, as in OpenProject: a screen reader then says where it is.
  if (!views && [document.body, null].includes(document.activeElement) && !/\/work_packages\/\d/.test(location.pathname)) $('.menu_root.closed > li.open .main-menu--arrow-left-to-project')?.focus({ preventScroll: true });
  views = (d?._embedded?.elements ?? []).sort((a, b) => a._links.query.title.localeCompare(b._links.query.title));
  paintViews();
}

// ─── Pop-up menus ─────────────────────────────────────────────────────────────

let menu = null;
export function closeMenu() { menu?.remove(); menu = null; }
export const menuOpen = () => !!menu;
/**
 * OpenProject's context menu.
 * @param {Array} items  { text, icon, href, run, cls, off, divider } — falsy ones are left out
 * @param {Object} at    { id, x, y } or { id, under: element, right: line up with its right edge }
 */
export function showMenu(items, { id = '', x = 0, y = 0, under = null, right = false }) {
  closeMenu();
  menu = document.createElement('div');
  menu.className = 'op-context-menu--overlay';
  menu.style.display = 'block';
  const all = items.filter(Boolean);
  menu.innerHTML = `<div class="dropdown-relative dropdown -overflow-in-view" id="${id}"><ul class="dropdown-menu" role="menu">${all.map((i, n) => i.divider ? '<li class="dropdown-divider"></li>' : `<li><${i.href ? `a href="${esc(i.href)}"` : 'button type="button"'} class="menu-item ${i.cls ?? ''}${i.off ? ' inactive' : ''}"${i.off ? ' aria-disabled="true"' : ''} data-n="${n}" role="menuitem" aria-label="${esc(i.text)}">${i.icon ? icon(`icon-action-menu ${i.icon}`) : ''}<span>${esc(i.text)}</span></${i.href ? 'a' : 'button'}></li>`).join('')}</ul></div>`;
  document.body.append(menu);
  const d = menu.firstElementChild, w = d.offsetWidth, h = d.offsetHeight;
  if (under) { const r = under.getBoundingClientRect(); x = right ? r.right - w : r.left; y = r.bottom; if (y + h > innerHeight && r.top > h) y = r.top - h; }
  d.style.cssText = `visibility: visible; left: ${Math.max(0, Math.min(x, innerWidth - w))}px; top: ${Math.max(0, Math.min(y, innerHeight - h))}px`;
  menu.addEventListener('click', e => {
    const b = e.target.closest('[data-n]'), i = b && all[b.dataset.n];
    if (!i) return;
    if (i.off) return;
    if (i.run) { e.preventDefault(); closeMenu(); i.run(); } else if (!(e.ctrlKey || e.metaKey)) setTimeout(closeMenu);
  });
  menu.addEventListener('keydown', e => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], bs = [...menu.querySelectorAll('.menu-item')];
    if (step) { e.preventDefault(); bs[(bs.indexOf(document.activeElement) + step + bs.length) % bs.length]?.focus(); }
  });
  menu.querySelector('.menu-item')?.focus({ preventScroll: true });
}

// ─── Using the bar and the menu ───────────────────────────────────────────────

let shut = null;   // closes what is open in the bar
function openDrop(li) {
  shut?.();
  const ul = li.querySelector(':scope > ul');
  li.classList.add('op-app-menu--item_dropdown-open');
  ul.style.display = '';
  ul.setAttribute('aria-expanded', 'true');
  shut = () => { li.classList.remove('op-app-menu--item_dropdown-open'); ul.style.display = 'none'; ul.setAttribute('aria-expanded', 'false'); shut = null; };
  setTimeout(() => { if (li.classList.contains('op-app-menu--item_dropdown-open')) [...ul.querySelectorAll('a[href], input, button')].find(x => x.checkVisibility())?.focus(); }, 110);   // as OpenProject does
}

let projects = null;
async function openProjects(button) {
  shut?.();
  const wrap = button.closest('spot-drop-modal'), r = button.getBoundingClientRect(), box = document.createElement('spot-drop-modal-portal');
  box.className = 'spot-drop-modal-portal';
  box.innerHTML = `<div tabindex="0" class="spot-drop-modal--body spot-container" style="left: ${r.left}px; top: ${r.bottom}px"><div class="op-project-list-modal--header"><h1 class="op-project-list-modal--title">Projects</h1></div><div class="op-project-list-modal--body spot-container"><spot-text-field class="spot-text-field"><span class="spot-icon spot-icon_search"></span><input class="spot-text-field--input" placeholder="Search project..." aria-label="Search project" autocomplete="off"></spot-text-field><ul class="spot-list spot-list_active op-header-project-select-list op-header-project-select-list--root"></ul><div class="spot-action-bar"><div class="spot-action-bar--right"><a class="button spot-action-bar--action" href="/projects"><span class="spot-icon spot-icon_unordered-list"></span><span>Projects list</span></a>${$('#quick-add-menu .new-project-menu-item') ? `<a class="button -alt-highlight spot-action-bar--action" href="${esc($('#quick-add-menu .new-project-menu-item').getAttribute('href'))}"><span class="spot-icon spot-icon_add"></span><span>Project</span></a>` : ''}</div></div></div></div>`;
  document.body.append(box);
  wrap.classList.add('spot-drop-modal_opened');
  shut = () => { box.remove(); wrap.classList.remove('spot-drop-modal_opened'); shut = null; };
  const input = box.querySelector('input'), ul = box.querySelector('ul');
  input.onfocus = input.onblur = e => input.parentElement.classList.toggle('spot-text-field_focused', e.type === 'focus');
  input.focus();
  projects ??= once(`/api/v3/projects?pageSize=1000&select=${encodeURIComponent('elements/id,elements/name,elements/identifier,elements/self,elements/ancestors')}&filters=${encodeURIComponent('[{"active":{"operator":"=","values":["t"]}}]')}`).then(d => d._embedded.elements, () => { projects = null; return []; });
  const all = await projects;
  // Each below its parent, by name.
  const up = p => idOf(p._links?.ancestors?.at(-1)?.href), kids = Map.groupBy([...all].sort((a, b) => a.name.localeCompare(b.name)), p => all.some(x => String(x.id) === up(p)) ? up(p) : '');
  let mark = null;
  const level = (id, q) => (kids.get(id) ?? []).map(p => { const inner = level(String(p.id), q), hit = p.name.toLowerCase().includes(q); return hit || inner ? `<li class="spot-list--item"><a tabindex="-1" class="spot-list--item-action${hit ? '' : ' spot-list--item-action_disabled'}" ${hit ? `href="/projects/${esc(p.identifier)}?jump=work_packages"` : ''} data-project-id="${p.id}"><span class="spot-list--item-title spot-list--item-title_ellipse-text">${esc(p.name)}</span></a>${inner ? `<ul class="spot-list op-header-project-select-list">${inner}</ul>` : ''}</li>` : ''; }).join('');
  const point = a => { mark?.classList.remove('spot-list--item-action_active'); mark = a; a?.classList.add('spot-list--item-action_active'); a?.scrollIntoView({ block: 'nearest' }); };
  const paint = () => { ul.innerHTML = level('', input.value.trim().toLowerCase()); point(ul.querySelector(`a[data-project-id="${!input.value && shell.project?.id}"]`) ?? ul.querySelector('a[href]')); };
  paint();
  input.oninput = paint;
  box.onkeydown = e => {
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key], links = [...ul.querySelectorAll('a[href]')];
    if (d && links.length) { e.preventDefault(); point(links[(links.indexOf(mark) + d + links.length) % links.length]); }
    else if (e.key === 'Enter' && e.target === input) mark?.click();
  };
}

/** The search box: the terms themselves in three scopes, then work packages that match. */
let seek = 0;
async function search(input) {
  const box = input.closest('ng-select'), q = input.value.trim(), mine = ++seek;
  box.classList.add('ng-select-focused', '-expanded', '-markable');
  $('.op-app-header').classList.add('op-app-header_search-open');
  box.classList.toggle('ng-select-filtered', !!input.value);
  const x = box.querySelector('.ng-clear-wrapper');
  if (!input.value) x?.remove(); else if (!x) $('.ng-arrow-wrapper', box).insertAdjacentHTML('beforebegin', '<span class="ng-clear-wrapper" title=""><span aria-hidden="true" class="ng-clear">×</span></span>');
  const close = () => { box.querySelector('.ng-dropdown-panel')?.remove(); box.classList.remove('ng-select-opened'); input.setAttribute('aria-expanded', 'false'); };
  shut = () => { close(); input.value = ''; box.querySelector('.ng-clear-wrapper')?.remove(); box.classList.remove('ng-select-focused', 'ng-select-filtered', '-expanded'); $('.op-app-header').classList.remove('op-app-header_search-open'); shut = null; };
  if (!q) { close(); return; }
  const p = shell.project, scopes = p ? [['', 'In this project + subprojects ↵'], ['current_project', 'In this project ↵'], ['all', 'In all projects ↵']] : [['all', 'In all projects ↵']];
  const draw = rows => {
    let panel = box.querySelector('.ng-dropdown-panel');
    if (!panel) { panel = document.createElement('ng-dropdown-panel'); panel.className = 'ng-dropdown-panel ng-select-bottom'; panel.style.opacity = 1; box.append(panel); }
    box.classList.add('ng-select-opened'); input.setAttribute('aria-expanded', 'true');
    panel.innerHTML = `<div class="ng-dropdown-panel-items scroll-host"><div>${scopes.map(([s, t], i) => `<div class="ng-option${i ? '' : ' ng-option-selected ng-option-marked'}" role="option"><div><div tabindex="-1" class="global-search--option" data-to="${s === 'all' || !p ? '' : `/projects/${esc(p.slug)}`}/search?q=${encodeURIComponent(q)}&amp;work_packages=1${s ? `&amp;scope=${s}` : ''}"><div class="global-search--search-term">${esc(q)}</div><div class="global-search--project-scope">${t}</div></div></div></div>`).join('')}${rows.map(w => `<div class="ng-option" role="option"><a tabindex="-1" class="global-search--option" style="line-height: 1" href="/work_packages/${w.id}"><op-principal class="hidden-for-mobile global-search--principal op-principal">${face(w._links.author.href, clean(w._links.author.title))}</op-principal><div class="global-search--option-meta"><span class="global-search--wp-subject"><span class="__hl_inline_type_${idOf(w._links.type.href)}">${esc(clean(w._links.type.title))}</span> ${esc(w.subject)}</span><div class="global-search--wp-content"><span class="global-search--wp-project">${esc(clean(w._links.project.title))}</span> #${w.id} <span class="global-search--wp-status __hl_inline_status_${idOf(w._links.status.href)}">${esc(clean(w._links.status.title))}</span></div></div></a></div>`).join('')}</div></div>`;
  };
  draw([]);
  await new Promise(r => setTimeout(r, 250));
  if (mine !== seek) return;
  const id = q.replace(/^#/, ''), f = [{ [/^#?\d+$/.test(q) ? 'subjectOrId' : 'typeahead']: { operator: '**', values: [id] } }];
  const ask = f => get(`/api/v3/work_packages?pageSize=10&sortBy=${encodeURIComponent('[["updatedAt","desc"]]')}&filters=${encodeURIComponent(JSON.stringify(f))}`);
  const d = await ask(f).catch(() => ask([{ subjectOrId: { operator: '**', values: [id] } }])).catch(() => null);
  if (mine === seek && input.value.trim() === q && box.classList.contains('ng-select-opened')) draw(d?._embedded?.elements ?? []);
}

const visit = o => { const x = o?.querySelector('[data-to], a'); if (x) location.assign(x.dataset.to ?? x.href); };
export function wireShell() {
  document.addEventListener('click', e => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);   // before the click opens another
  document.addEventListener('click', e => {
    const t = e.target, hit = s => t.closest?.(s);
    let b;
    if ((b = hit('.op-app-header .op-app-menu--item_has-dropdown > a'))) { e.preventDefault(); const li = b.parentElement, on = li.classList.contains('op-app-menu--item_dropdown-open'); if (on) shut?.(); else openDrop(li); return; }
    if ((b = hit('#projects-menu'))) { if (hit('.spot-drop-modal_opened')) shut?.(); else openProjects(b); return; }
    if (hit('#main-menu-toggle, .main-menu--navigation-toggler')) { toggleMenu(); return; }
    if ((b = hit('#top-menu-search-button'))) { const i = $('.global-search--input'); if (i.value.trim()) visit($('.top-menu-search--input .ng-option-marked')); else i.focus(); return; }
    if (hit('.top-menu-search .ng-clear-wrapper')) { const i = $('.global-search--input'); i.value = ''; i.focus(); search(i); return; }
    if ((b = hit('.global-search--option[data-to]'))) { visit(b.closest('.ng-option')); return; }
    if ((b = hit('.main-menu--arrow-left-to-project'))) { e.preventDefault(); $('.menu_root').className = 'menu_root open'; b.closest('.menu_root > li').classList.remove('open'); return; }
    if ((b = hit('#main-menu .toggler'))) { e.preventDefault(); const li = b.closest('.menu_root > li'); if (li.dataset.name !== 'work_packages') { location.assign(li.querySelector('a[href]').href); return; } document.querySelectorAll('.menu_root > li.open').forEach(x => x.classList.remove('open')); li.classList.add('open'); $('.menu_root').className = 'menu_root closed'; return; }
    if ((b = hit('[data-fold]'))) { const g = b.dataset.fold; if (!shutGroups.delete(g)) shutGroups.add(g); paintViews(); return; }
    if ((b = hit('.op-app-menu--dropdown a')) && (b.hasAttribute('invite-user-modal-augment') || b.classList.contains('onboarding-modal--activation-link'))) { e.preventDefault(); globalThis.blmFastOriginal(b.classList.contains('invite-user-menu-item') ? '.invite-user-menu-item' : '.onboarding-modal--activation-link'); return; }
    if (hit('.skip-navigation-link')) { e.preventDefault(); $('#content')?.focus(); }
    if (shut && !hit('.op-app-menu--dropdown, .spot-drop-modal-portal, .top-menu-search')) shut();
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'query-title-filter') { find = e.target.value; paintViews(); }
    if (e.target.matches('.global-search--input')) search(e.target);
  });
  document.addEventListener('focusin', e => { if (e.target.matches('.global-search--input')) search(e.target); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && (menu || shut)) { e.stopImmediatePropagation(); if (menu) closeMenu(); else { if (e.target.matches('.global-search--input')) e.target.blur(); shut(); } return; }
    if (!e.target.matches?.('.global-search--input')) return;
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key], all = [...document.querySelectorAll('.top-menu-search--input .ng-option')], now = $('.top-menu-search--input .ng-option-marked');
    if (d && all.length) { e.preventDefault(); now?.classList.remove('ng-option-marked'); const n = all[(all.indexOf(now) + d + all.length) % all.length]; n.classList.add('ng-option-marked'); n.scrollIntoView({ block: 'nearest' }); }
    if (e.key === 'Enter') { e.preventDefault(); visit(now); }
  }, true);
  // The side menu's width, dragged at its edge.
  document.addEventListener('pointerdown', e => {
    const g = e.target.closest?.('.main-menu--resizer');
    if (!g || e.button || e.target.closest('button')) return;
    e.preventDefault();
    const x = e.clientX, w = width;
    const move = m => menuWidth(w + m.clientX - x), end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); kept(WIDTH, String(width)); kept(SHUT, String(!width)); };
    addEventListener('pointermove', move); addEventListener('pointerup', end);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) countUnread(); });
}
