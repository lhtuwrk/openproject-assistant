// myboard.js — "My board": the signed-in user's tasks in lanes by what to do next
// (Now · Next · Later · Ready to close), a strip of today's numbers, and a side panel
// with status, one-tap time logging and subtasks. Reads the API with the session cookie;
// writes only on an explicit action (log time, status, drag to a lane).

import { fetchAvailableAssignees } from '../shared/api.js';
import { todayStr } from '../shared/me.js';
import { addTask, applyStatus, assignTo, friendly, logTime, moveTo, parseHours, removeWp, renameWp, toast } from './myboard/actions.js';
import { $, CFG_KEY, CURRENT, findRow, state } from './myboard/core.js';
import { load, settingStatuses } from './myboard/data.js';
import { justResized, openEntryEdit, startResize } from './myboard/calendar.js';
import { openDayLog } from './myboard/daylog.js';
import { fw, loadFind } from './myboard/finder.js';
import { pickMenu } from './myboard/popover.js';
import { render, syncSelection } from './myboard/render.js';

// ─── events ────────────────────────────────────────────────────────────────────
$('lanes').addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]');
  if (btn) {
    e.stopPropagation();
    const act = btn.dataset.act;
    const id = btn.closest('[data-id]')?.dataset.id;
    if (act === 'status') {
      pickMenu(btn, async () => {
        const r = findRow(id);
        const list = await settingStatuses();
        const cur = list.some(v => v.name === r.status) ? [] : [{ label: r.status, on: true }];
        return [...cur, ...list.map(v => ({ label: v.name, href: v.href, name: v.name, on: v.name === r.status }))];
      }, async it => {
        if (!it.href || it.on) return;
        try { await applyStatus(id, it); } catch (err) { toast(`Could not move #${id}: ${friendly(err)}`, true, id); }
      });
      return;
    }
    if (act === 'assign') {
      pickMenu(btn, async () => {
        const r = findRow(id);
        const users = await fetchAvailableAssignees(r.projectId);
        return [{ href: '__none', label: 'Unassigned', on: !r.assigneeId },
          ...users.map(u => ({ href: u.href, label: u.name, on: !!r.assigneeId && u.href.endsWith(`/${r.assigneeId}`) }))];
      }, async it => {
        if (it.on) return;
        try { await assignTo(id, it.href); } catch (err) { toast(`Could not assign #${id}: ${friendly(err)}`, true, id); }
      }, { search: true });
      return;
    }
    if (act === 'fold') { const k = btn.closest('[data-id]').dataset.id; state.fold.has(k) ? state.fold.delete(k) : state.fold.add(k); render(); return; }
    if (act === 'del') await removeWp(id);
    else if (act === 'add') { state.adding = id; state.addText = ''; render(); $('add-title')?.focus(); }
    else if (act === 'add-no') { state.adding = null; state.addText = ''; render(); }
    else if (act === 'add-ok') await addTask(id);
    return;
  }
  if (e.target.closest('a, input, select, textarea')) return;
  const pick = e.target.closest('[data-id]');
  if (!pick) return;
  state.selected = state.selected === pick.dataset.id ? null : pick.dataset.id;
  syncSelection();
});
$('lanes').addEventListener('keydown', e => {
  if (e.target.id === 'add-title') {
    if (e.key === 'Enter') addTask(e.target.closest('[data-id]').dataset.id);
    if (e.key === 'Escape') { state.adding = null; state.addText = ''; render(); }
    e.stopPropagation();
    return;
  }
  if (e.key === 'Enter' && e.target.matches('.card, .tk, .lr, .lh')) e.target.click();
});
$('lanes').addEventListener('input', e => { if (e.target.id === 'add-title') state.addText = e.target.value; });
$('lanes').addEventListener('dblclick', e => {
  const el = e.target.closest('.rt, .lt');
  const id = el?.closest('[data-id]')?.dataset.id;
  const r = id && findRow(id);
  if (!r) return;
  const inp = document.createElement('input');
  inp.className = 'ctrl rename'; inp.value = r.title; inp.setAttribute('aria-label', 'Title');
  el.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = async save => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (save && v) { try { await renameWp(id, v); } catch (err) { toast(`Could not rename #${id}: ${friendly(err)}`, true, id); } } else render();
  };
  inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); ev.stopPropagation(); });
  inp.addEventListener('blur', () => finish(true));
});
$('tracker').addEventListener('click', e => {
  if (justResized()) return;
  const ev = e.target.closest('.ev');
  if (ev) { openEntryEdit(ev, ev.dataset.eid); return; }
  const body = e.target.closest('.cbody[data-date]');
  if (body && !body.classList.contains('future')) {
    const at = { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY };   // open where it was clicked
    openDayLog({ getBoundingClientRect: () => at }, body.dataset.date);
  }
});
$('tracker').addEventListener('pointerdown', e => { if (e.target.classList.contains('rz')) startResize(e); });
$('recent').addEventListener('click', e => {
  const id = e.target.closest('[data-recent]')?.dataset.recent;
  if (!id) return;
  if (!findRow(id)) { toast(`#${id} is not on your board; open it in OpenProject to log time.`, true); return; }
  state.selected = id; render();
  $('p-hours')?.focus();
});

$('lanes').addEventListener('dragstart', e => {
  const tk = e.target.closest?.('.tk');
  if (!tk) return;
  state.dragging = tk.dataset.id;
  state.dragGid = tk.dataset.gid;
  tk.classList.add('moving');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', tk.dataset.id);
});
const endDrag = () => {
  state.dragging = null;
  document.querySelectorAll('.moving, .over').forEach(n => n.classList.remove('moving', 'over'));
  if (state.dirty) { state.dirty = false; render(); }
};
$('lanes').addEventListener('dragend', endDrag);
$('lanes').addEventListener('dragover', e => {
  const cell = e.target.closest?.('.cell');
  if (!cell || !state.dragging || cell.dataset.gid !== state.dragGid) return;   // a task moves between columns of its own story
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.cell.over').forEach(n => { if (n !== cell) n.classList.remove('over'); });
  cell.classList.add('over');
});
$('lanes').addEventListener('drop', async e => {
  const cell = e.target.closest?.('.cell');
  if (!cell || !state.dragging || cell.dataset.gid !== state.dragGid) return;
  e.preventDefault();
  const id = state.dragging, col = cell.dataset.col;
  endDrag();
  try { await moveTo(id, col); }
  catch (err) { toast(`Could not move #${id}: ${friendly(err)}`, true, id); }
});

$('panel').addEventListener('click', async e => {
  const t = e.target;
  if (t.id === 'p-close') { state.selected = null; render(); return; }
  const id = state.selected;
  if (!id) return;
  if (t.dataset.h) { $('p-hours').value = t.dataset.h; $('p-hours').focus(); return; }
  if (t.id === 'p-log') {
    const h = parseHours($('p-hours').value);
    if (!h) { $('p-hours').setAttribute('aria-invalid', 'true'); toast('Enter hours, like 0.5 or 1:30', true); return; }
    t.disabled = true;
    try { const d = $('p-date').value || todayStr();
    if (d > todayStr()) { toast('Pick today or an earlier day', true); t.disabled = false; return; }
    await logTime(id, h, $('p-note').value.trim(), d); }
    catch (err) { toast(`Could not log time: ${err.message}`, true); t.disabled = false; }
  }
});
$('panel').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'p-hours') $('p-log').click(); });

$('q').addEventListener('input', e => { state.search = e.target.value; render(); });
$('lanes').addEventListener('click', e => {
  if (e.target.id !== 'clear-filters') return;
  state.sprint = ''; state.project = ''; state.team = ''; state.search = '';
  $('q').value = ''; $('proj').value = ''; $('sprint').value = '';
  state.cfg = { ...state.cfg, sprint: '' }; chrome.storage.local.set({ [CFG_KEY]: state.cfg });
  render();
});
$('team').addEventListener('change', e => { state.team = e.target.value; render(); if (fw.built) loadFind(); });
$('proj').addEventListener('change', e => { state.project = e.target.value; render(); });
$('sprint').addEventListener('change', e => { state.sprint = e.target.value; state.cfg = { ...state.cfg, sprint: state.sprint }; chrome.storage.local.set({ [CFG_KEY]: state.cfg }); render(); });
$('refresh').addEventListener('click', () => load());
$('views').addEventListener('click', e => {
  const v = e.target.closest('[data-view]')?.dataset.view;
  if (!v || v === state.view) return;
  state.view = v; state.cfg = { ...state.cfg, view: v };
  chrome.storage.local.set({ [CFG_KEY]: state.cfg });
  render();
});

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = e.target.matches?.('input, textarea, select');
  if (e.key === 'Escape') { if (typing) e.target.blur(); else if (state.selected) { state.selected = null; render(); } return; }
  if (typing) return;
  const cards = [...document.querySelectorAll('#lanes [data-id]')];
  const i = cards.findIndex(c => c.dataset.id === state.selected);
  if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  else if (e.key === 'j' || e.key === 'k') {
    const next = cards[Math.max(0, Math.min(cards.length - 1, i + (e.key === 'j' ? 1 : -1)))];
    if (next) { state.selected = next.dataset.id; render(); document.querySelector(`[data-id="${state.selected}"]`)?.scrollIntoView({ block: 'nearest' }); }
  } else if (e.key === 'l' && state.selected) { e.preventDefault(); $('p-hours')?.focus(); }
});

const stored = (await chrome.storage.local.get(CFG_KEY))[CFG_KEY];
state.cfg = { ...stored };
state.view = state.cfg.view === 'board' ? 'board' : 'list';
state.sprint = state.cfg.sprint ?? CURRENT;   // an explicit "All sprints" is saved as '' and kept
load();

