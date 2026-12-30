// backlogs.js — the Backlogs page of a project among the fast pages (see boot.js). OpenProject writes this
// page whole on the server, so nothing is drawn here: it takes the place of the scripts that make it
// usable (folding, menus, editing in place, dragging stories), without the Angular app they come with.
// The requests are the ones OpenProject's own scripts send; the server answers with the story's new html.

import { $, toast, loadConfig } from './kit.js';
import { buildShell, wireShell, countUnread, shell } from './shell.js';

const rb = () => $('#rb'), idOf = m => $('.id .v', m)?.textContent.trim() ?? '';
const base = () => `/projects/${encodeURIComponent(shell.project.slug)}/sprints`;

async function post(url, data) {
  const res = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': $('meta[name="csrf-token"]')?.content ?? '', Accept: 'text/html' }, body: new URLSearchParams(data) });
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  if (!res.ok) throw new Error($('.errors', doc)?.textContent.replace(/\s+/g, ' ').trim() || `HTTP ${res.status}`);
  doc.querySelectorAll('script').forEach(s => s.remove());
  return doc.body;
}

/** The points of a sprint, and the rows' stripes. */
function refresh(backlog) {
  const all = [...backlog.querySelectorAll(':scope > .stories > .story')];
  all.forEach((s, i) => { s.classList.toggle('even', i % 2 === 0); s.classList.toggle('odd', i % 2 === 1); });
  const v = $(':scope > .header .velocity', backlog), sum = String(all.reduce((n, s) => n + (parseInt($('.story_points', s)?.textContent, 10) || 0), 0));
  if (v && v.textContent !== sum) v.textContent = sum;
}

// ─── Editing in place ─────────────────────────────────────────────────────────

/** The statuses a story of this type may go to from where it is; the server has put them all in the page. */
const statusList = (type, status) => ($(`#status_id_options_${type}_${status}`) ?? $(`#status_id_options_default_${status}`) ?? $('#status_id_options')).cloneNode(true);
function dress(input, name, id, order) {
  input.id = `${name}_${id}`;
  input.name = name;
  input.tabIndex = order;
  input.classList.remove('template', 'helper');
  input.classList.add(name, 'editor');
  return input;
}

function edit(story, focus) {
  if (story.classList.contains('editing')) return;
  const box = $(':scope > .editors', story) ?? story.appendChild(Object.assign(document.createElement('div'), { className: 'editors' }));
  box.replaceChildren();
  const val = n => $(`:scope > .${n} .v`, story)?.textContent.trim() ?? '', type = () => box.querySelector('.type_id')?.value || val('type_id') || $('#type_id_options').value;
  for (const f of story.querySelectorAll(':scope > .editable')) {
    const name = f.getAttribute('fieldname'), order = Number(f.getAttribute('fieldorder')), pick = f.getAttribute('fieldtype') === 'select';
    const input = dress(!pick ? document.createElement('input') : name === 'status_id' ? statusList(val('type_id') || type(), val('status_id')) : $(`#${name}_options`).cloneNode(true), name, idOf(story), order);
    input.value = pick ? val(name) : f.textContent.trim();
    const label = document.createElement('label');
    label.htmlFor = input.id;
    label.textContent = name.replace(/_id$/, '').replaceAll('_', ' ');
    box.append(label, input);
  }
  box.querySelector('.type_id').onchange = () => {   // another type may have another workflow
    const old = box.querySelector('.status_id'), was = old.value, next = dress(statusList(type(), val('status_id')), 'status_id', idOf(story), old.tabIndex);
    next.value = was;
    if (next.value !== was) { next.append(new Option('', '')); next.value = ''; }
    old.replaceWith(next);
  };
  story.classList.add('editing');
  (box.querySelector(`.${focus}`) ?? box.querySelector('.editor')).focus();
}
function stop(model) {
  model.classList.remove('editing');
  if (model.matches('.story') && !idOf(model)) { const b = model.closest('.backlog'); model.remove(); refresh(b); }
}

async function save(story, data = {}) {
  const backlog = story.closest('.backlog'), sprint = idOf($('.sprint', backlog)), id = idOf(story), prev = story.previousElementSibling;
  story.classList.remove('editing', 'error', 'icon', 'icon-bug');
  story.classList.add('ajax-indicator');
  for (const [k, v] of Object.entries(data)) {   // shown at once
    const f = $(`:scope > .${k}`, story), t = f && $('.t', f);
    if (t) { t.textContent = $(`:scope > .editors .${k}`, story)?.selectedOptions[0]?.textContent.trim() ?? t.textContent; $('.v', f).textContent = v; } else if (f) f.textContent = v;
  }
  refresh(backlog);
  try {
    const body = await post(`${base()}/${sprint}/stories${id ? `/${id}` : ''}`, { prev: prev?.matches('.story') ? idOf(prev) : '', version_id: sprint, ...data, ...(id ? { _method: 'put' } : {}) });
    const next = $('.story', body);
    if (next) { story.innerHTML = next.innerHTML; story.id = next.id; story.classList.toggle('closed', next.classList.contains('closed')); }
  } catch (e) {
    story.classList.add('error', 'icon', 'icon-bug');
    toast(e.message, 'error');
  } finally { story.classList.remove('ajax-indicator'); refresh(backlog); }
}
const values = model => Object.fromEntries([...model.querySelectorAll('.editors .editor')].map(i => [i.name, i.value.trim()]));

/** A sprint's name and dates. The inputs are in the page; the dates' were filled in by OpenProject's app. */
function editSprint(sprint, focus) {
  for (const p of sprint.querySelectorAll('op-basic-single-date-picker')) {
    if (p.firstElementChild) continue;
    const read = k => { try { return JSON.parse(p.dataset[k]); } catch { return null; } };
    const i = document.createElement('input');
    i.type = 'text'; i.className = `spot-input ${read('inputClassNames') ?? ''}`; i.id = read('id'); i.name = read('name'); i.value = read('value') ?? '';
    const days = document.createElement('input');   // only its calendar is used: it would write the date in the browser's own order
    days.type = 'date'; days.tabIndex = -1; days.ariaHidden = 'true';
    days.style.cssText = 'position: absolute; width: 0; height: 28px; margin: 0; padding: 0; border: 0; opacity: 0; pointer-events: none';
    days.onchange = () => { i.value = days.value; i.focus(); };
    i.onclick = () => { days.value = i.value; try { days.showPicker(); } catch { /* typed, then */ } };
    p.append(days, i);
  }
  sprint.classList.add('editing');
  const at = sprint.querySelector(`.editors .${focus}`);
  at?.focus();
  at?.onclick?.();
}
async function saveSprint(sprint) {
  sprint.classList.remove('editing');
  sprint.classList.add('ajax-indicator');
  try {
    const next = $('.sprint', await post(`${base()}/${idOf(sprint)}`, { ...values(sprint), _method: 'put' }));
    if (next) sprint.innerHTML = next.innerHTML;
  } catch (e) { toast(e.message, 'error'); } finally { sprint.classList.remove('ajax-indicator'); }
}

// ─── Dragging a story ─────────────────────────────────────────────────────────

let dragged = false;   // the click that ends a drag opens no editor
function drag(e, story) {
  const from = story.getBoundingClientRect(), dy = e.clientY - from.top, list = story.parentElement, next = story.nextElementSibling;
  let ghost = null, y = e.clientY, frame = 0;
  const step = () => {
    frame = 0;
    ghost.style.transform = `translateY(${y - dy - from.top}px)`;
    const over = document.elementsFromPoint(from.left + 40, y).find(x => x.closest?.('.backlog'))?.closest('.backlog'), ul = over && $(':scope > .stories', over);
    if (ul && !ul.classList.contains('closed')) {
      const at = [...ul.children].find(s => { if (s === story) return false; const r = s.getBoundingClientRect(); return y < r.top + r.height / 2; });
      if ((at ?? null) !== story.nextElementSibling || story.parentElement !== ul) ul.insertBefore(story, at ?? null);
    }
    const box = $('#content-wrapper'), edge = 60;   // near an edge the page moves along
    const by = y < box.getBoundingClientRect().top + edge ? -12 : y > innerHeight - edge ? 12 : 0;
    if (by) { box.scrollTop += by; frame ||= requestAnimationFrame(step); }
  };
  const move = m => {
    y = m.clientY;
    if (!ghost) {
      if (Math.hypot(m.clientX - e.clientX, y - e.clientY) < 5) return;
      ghost = story.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.style.cssText = `position: fixed; left: ${from.left}px; top: ${from.top}px; width: ${from.width}px; z-index: 1000; pointer-events: none; margin: 0 !important; box-sizing: border-box; box-shadow: var(--jx-shadow-raised)`;
      (rb().querySelector('.stories')).append(ghost);
      ghost.classList.add('blm-fast-ghost');
      story.classList.add('dragging');
      story.style.visibility = 'hidden';
      getSelection()?.removeAllRanges();
    }
    m.preventDefault();
    frame ||= requestAnimationFrame(step);
  };
  const end = up => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); removeEventListener('keydown', esc, true);
    cancelAnimationFrame(frame);
    if (!ghost) return;
    dragged = true;
    setTimeout(() => { dragged = false; });
    ghost.remove();
    story.style.visibility = '';
    story.classList.remove('dragging');
    if (up.type !== 'pointerup') list.insertBefore(story, next);
    for (const b of new Set([list.closest('.backlog'), story.closest('.backlog')])) refresh(b);
    if (story.parentElement !== list || story.nextElementSibling !== next) save(story);
  };
  const esc = k => { if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); end(k); } };
  addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', end); addEventListener('pointercancel', end); addEventListener('keydown', esc, true);
}

// ─── Used ─────────────────────────────────────────────────────────────────────

function wire() {
  const shutMenus = but => { for (const t of rb().querySelectorAll('.menu-trigger.open')) if (t !== but) { t.classList.remove('open', 'icon-pulldown-up'); t.classList.add('icon-pulldown'); } };
  document.addEventListener('click', e => {
    const hit = s => { const b = e.target.closest?.(s); return b && rb().contains(b) ? b : null; };
    let b;
    if ((b = hit('.menu-trigger'))) { shutMenus(b); const on = b.classList.toggle('open'); b.classList.toggle('icon-pulldown-up', on); b.classList.toggle('icon-pulldown', !on); return; }
    shutMenus();
    if (dragged || !rb().contains(e.target)) return;
    if ((b = hit('.toggler'))) { for (const c of ['closed', 'icon-arrow-up1', 'icon-arrow-down1']) b.classList.toggle(c); $(':scope > .stories', b.closest('.backlog')).classList.toggle('closed'); return; }
    if ((b = hit('.add_new_story'))) {
      e.preventDefault();
      const back = b.closest('.backlog'), fold = $('.toggler.closed', back);
      fold?.click();
      const s = $('#story_template .story').cloneNode(true);
      $(':scope > .stories', back).prepend(s);
      edit(s);
      return;
    }
    if ((b = hit('.show_burndown_chart'))) { e.preventDefault(); window.open(`${base()}/${idOf($('.sprint', b.closest('.backlog')))}/burndown_chart`); return; }
    if ((b = hit('.editable')) && !hit('.prevent_edit')) { const m = b.closest('.model'), k = b.getAttribute('fieldname'); if (m.matches('.story')) edit(m, k); else if (!m.classList.contains('editing')) editSprint(m, k); }
  });
  rb().addEventListener('keydown', e => {
    const m = e.target.matches('.editor') && e.target.closest('.model');
    if (!m) return;
    if (e.key === 'Enter') { e.preventDefault(); if (m.matches('.story')) save(m, values(m)); else saveSprint(m); }
    else if (e.key === 'Escape') { e.stopPropagation(); stop(m); }
  });
  rb().addEventListener('pointerdown', e => {
    const s = e.target.closest('.stories > .story');
    if (s && !e.button && e.pointerType !== 'touch' && !s.matches('.editing, .ajax-indicator') && !e.target.closest('a, input, select, button')) drag(e, s);
  });
  rb().addEventListener('dragstart', e => e.preventDefault());
}

await buildShell();
wireShell();
$('#projected-content').hidden = false;
for (const b of document.querySelectorAll('.backlog')) refresh(b);
wire();
loadConfig();
countUnread();
