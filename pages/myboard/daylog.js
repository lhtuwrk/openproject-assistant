// daylog.js — The day-bar log-time picker: tick several stories or bugs and log them in one go.

import { searchOpenWorkPackages } from '../../shared/api.js';
import { todayStr } from '../../shared/me.js';
import { friendly, logTime, parseHours, toast } from './actions.js';
import { $, CHIP_HOURS, buildGroups, esc, findRow, fmtH, isClosed, isStory, state, visibleGroups } from './core.js';
import { closePop, openPop } from './popover.js';
import { loadTracker, render } from './render.js';

/** Popover under a day's column to log time on one or more stories or bugs. */
export function openDayLog(anchor, date) {
  // What the board shows, and nothing fetched: the stories and bugs of the groups on screen.
  const cand = visibleGroups(buildGroups()).map(g => g.head).filter(h => h && !isClosed(h));
  let found = [], searchSeq = 0, timer;
  const rank = new Map(state.recent.slice(0, 5).map((r, i) => [r.id, i]));
  cand.sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99) || a.project.localeCompare(b.project) || a.title.localeCompare(b.title));
  const picked = new Map();   // id → row, in the order they were ticked
  const el = openPop(anchor, `
    <div class="ptitle">Log time · ${esc(date)}</div>
    <input class="ctrl psearch" placeholder="Search a story or bug" aria-label="Search" />
    <div class="plist"></div>
    <div class="pform" hidden>
      <div class="chosen"></div>
      <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
      <input class="ctrl" id="d-note" placeholder="Comment for all (optional)" aria-label="Comment" />
      <div class="row"><button type="button" class="ctrl primary" id="d-log">Log time</button><button type="button" class="ctrl" id="d-clear">Clear</button></div>
    </div>`);
  const row = (r, tag = '') => `<button type="button" class="pi${picked.has(r.id) ? ' on' : ''}" aria-pressed="${picked.has(r.id)}" data-id="${r.id}"><span class="type">${esc(r.type)}</span>${esc(r.title)} <span class="hint">#${r.id}${tag}</span></button>`;
  let lastHours = null;
  const paintPicked = () => {
    const form = el.querySelector('.pform');
    form.hidden = !picked.size;
    const keep = new Map([...form.querySelectorAll('.d-h')].map(i => [i.dataset.id, i.value]));
    el.querySelector('.chosen').innerHTML = [...picked.values()].map(r => `<div class="prow"><span class="pt"><span class="type">${esc(r.type)}</span>${esc(r.title)} <span class="hint">#${r.id}</span></span><input class="ctrl d-h" data-id="${r.id}" value="${esc(keep.get(r.id) ?? '')}" placeholder="h" aria-label="Hours for #${r.id}" /><button type="button" class="x" data-drop="${r.id}" aria-label="Remove">✕</button></div>`).join('');
    const total = [...form.querySelectorAll('.d-h')].reduce((n, i) => n + (parseHours(i.value) || 0), 0);
    $('d-log').textContent = picked.size > 1 ? `Log time on ${picked.size} items${total ? ` · ${fmtH(total)} h` : ''}` : 'Log time';
  };
  const paint = () => {
    const q = el.querySelector('.psearch').value.trim().toLowerCase();
    const onBoard = cand.filter(r => !q || `${r.id} ${r.title}`.toLowerCase().includes(q)).slice(0, 40);
    const have = new Set(onBoard.map(r => r.id));
    const more = found.filter(r => !have.has(r.id));
    el.querySelector('.plist').innerHTML = (onBoard.map(r => row(r, rank.has(r.id) ? ' · recent' : '')).join('')
      + (more.length ? `<div class="hint">Other matches</div>${more.map(r => row(r)).join('')}` : ''))
      || `<div class="hint">${q.length >= 2 ? 'Searching…' : 'Nothing on the board. Type to search OpenProject.'}</div>`;
  };
  // Other stories and bugs are fetched only once the person types, after a short pause.
  const search = () => {
    const q = el.querySelector('.psearch').value.trim();
    clearTimeout(timer); found = [];
    if (q.length < 2) { paint(); return; }
    paint();
    const mine = ++searchSeq;
    timer = setTimeout(async () => {
      try { const rows = (await searchOpenWorkPackages(q)).filter(r => isStory(r) && !isClosed(r)); if (mine === searchSeq && el.isConnected) { found = rows; paint(); } }
      catch { if (mine === searchSeq && el.isConnected) el.querySelector('.plist').innerHTML = '<div class="hint">Search failed. Try again.</div>'; }
    }, 350);
  };
  paint();
  el.querySelector('.psearch').addEventListener('input', () => { paint(); search(); });
  el.addEventListener('click', async e => {
    const pi = e.target.closest('.pi');
    if (pi) {
      const r = findRow(pi.dataset.id) ?? found.find(x => x.id === pi.dataset.id);
      if (picked.has(r.id)) picked.delete(r.id); else picked.set(r.id, r);
      paint(); paintPicked();
      if (picked.has(r.id)) el.querySelector(`.d-h[data-id="${r.id}"]`)?.focus();
      return;
    }
    if (e.target.dataset.drop) { picked.delete(e.target.dataset.drop); paint(); paintPicked(); return; }
    if (e.target.id === 'd-clear') { picked.clear(); paint(); paintPicked(); return; }
    if (e.target.dataset.h) {
      const t = lastHours && el.contains(lastHours) ? lastHours : el.querySelector('.d-h');
      if (t) { t.value = e.target.dataset.h; t.focus(); paintPicked(); }
      return;
    }
    if (e.target.id === 'd-log') {
      const jobs = [...el.querySelectorAll('.d-h')].map(i => ({ id: i.dataset.id, h: parseHours(i.value), input: i }));
      const bad = jobs.find(x => !x.h);
      if (bad) { bad.input.setAttribute('aria-invalid', 'true'); bad.input.focus(); toast('Enter hours for every item, like 0.5 or 1:30', true); return; }
      e.target.disabled = true;
      const note = $('d-note').value.trim(), failed = [];
      let done = 0, sum = 0;
      for (const x of jobs) {
        try { await logTime(x.id, x.h, note, date, true); done++; sum += x.h; picked.delete(x.id); }
        catch (err) { failed.push(`#${x.id}: ${friendly(err)}`); }
      }
      e.target.disabled = false;
      if (done) {
        toast(`Logged ${fmtH(sum)} h on ${done} item${done > 1 ? 's' : ''}${date === todayStr() ? '' : ` for ${date}`}`);
        render();
        loadTracker();
      }
      if (failed.length) { toast(`Could not log ${failed.join('; ')}`, true); paint(); paintPicked(); }
      else closePop();
    }
  });
  el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('d-h')) $('d-log').click(); });
  el.addEventListener('focusin', e => { if (e.target.classList.contains('d-h')) lastHours = e.target; });
  el.addEventListener('input', e => { if (e.target.classList.contains('d-h')) paintPicked(); });
}
