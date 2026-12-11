// calendar.js — The sprint's time log as a calendar: one column per working day, one block per
// time entry sized by its hours. Click a block to change or remove it, drag its bottom edge to
// resize it, click the empty part of a day to log time there.

import { deleteTimeEntry, updateTimeEntry } from '../../shared/api.js';
import { friendly, parseHours, toast } from './actions.js';
import { BACKLOG_URL, CHIP_HOURS, esc, fmtH, state } from './core.js';
import { closePop, openPop } from './popover.js';
import { loadTracker } from './render.js';

const HPX = 18;                       // pixels per hour
const STEP = 0.25;                    // resize snaps to a quarter hour
const DAY_LETTER = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const cleanTitle = t => String(t ?? '').replace(/^#?\d+\s*[:-]?\s*/, '');
const hueOf = id => (Number(id) * 47) % 360;
const sizeOf = h => Math.max(18, Math.round(h * HPX) - 2);
const tall = h => sizeOf(h) >= 34;   // room for a second line (the hours and comment)

/** The columns for the tracker's working days. */
export function calendarHtml(t, target) {
  return `<div class="cal">${t.weekdays.map(d => {
    const future = d.state === 'future';
    const evs = t.entries.filter(e => e.spentOn === d.date).sort((a, b) => Number(a.id) - Number(b.id)).map(e => `
      <div class="ev" data-eid="${e.id}" style="height:${sizeOf(e.hours)}px;--hue:${hueOf(e.wpId)}" title="${esc(`#${e.wpId} ${cleanTitle(e.wpTitle)}${e.comment ? ' — ' + e.comment : ''}`)}">
        <div class="evt">#${esc(e.wpId)} ${esc(cleanTitle(e.wpTitle))}${tall(e.hours) ? '' : ` · ${fmtH(e.hours)} h`}</div>
        ${tall(e.hours) ? `<div class="evh">${fmtH(e.hours)} h${e.comment ? ` · ${esc(e.comment)}` : ''}</div>` : ''}
        <i class="rz" data-eid="${e.id}" title="Drag to change the hours"></i>
      </div>`).join('');
    return `<div class="ccol ${d.state}${d.today ? ' today' : ''}">
      <div class="chead"><span>${DAY_LETTER[new Date(d.date + 'T12:00:00Z').getUTCDay()]} ${d.date.slice(8)}</span><b>${future ? '·' : fmtH(d.hours)}</b></div>
      <div class="cbody${future ? ' future' : ''}" data-date="${d.date}" style="min-height:${target * HPX}px" ${future ? '' : 'title="Click to log time on this day"'}>${evs}</div>
    </div>`;
  }).join('')}</div>`;
}

const entryOf = id => state.tracker?.entries.find(e => e.id === id);

/** Edit popover for one time entry: hours, comment, delete. */
export function openEntryEdit(anchor, id) {
  const e = entryOf(id);
  if (!e) return;
  const el = openPop(anchor, `
    <div class="ptitle">#${esc(e.wpId)} ${esc(cleanTitle(e.wpTitle))}</div>
    <div class="hint">${esc(e.spentOn)}</div>
    <div class="row">${CHIP_HOURS.map(h => `<button type="button" class="chipbtn" data-h="${h}">${h}</button>`).join('')}</div>
    <input class="ctrl" id="en-h" value="${fmtH(e.hours)}" aria-label="Hours" />
    <input class="ctrl" id="en-c" value="${esc(e.comment)}" placeholder="Comment" aria-label="Comment" />
    <div class="row"><button type="button" class="ctrl primary" id="en-save">Save</button><button type="button" class="ctrl" id="en-del">Delete</button>
      <a href="${BACKLOG_URL}/work_packages/${esc(e.wpId)}" target="_blank" rel="noopener">Open ↗</a></div>`);
  const run = async (btn, job, done) => {
    btn.disabled = true;
    try { await job(); closePop(); toast(done); await loadTracker(); }
    catch (err) { btn.disabled = false; toast(`Could not change the entry: ${friendly(err)}`, true, e.wpId); }
  };
  el.addEventListener('click', ev => {
    if (ev.target.dataset.h) { el.querySelector('#en-h').value = ev.target.dataset.h; return; }
    if (ev.target.id === 'en-del') run(ev.target, () => deleteTimeEntry(id), `Removed ${fmtH(e.hours)} h from #${e.wpId}`);
    if (ev.target.id === 'en-save') {
      const h = parseHours(el.querySelector('#en-h').value);
      if (!h) { toast('Enter hours, like 0.5 or 1:30', true); return; }
      run(ev.target, () => updateTimeEntry(id, { hours: h, comment: el.querySelector('#en-c').value.trim() }), `Updated #${e.wpId} to ${fmtH(h)} h`);
    }
  });
  el.addEventListener('keydown', ev => { if (ev.key === 'Enter') el.querySelector('#en-save').click(); });
  el.querySelector('#en-h').select();
}

let resizedAt = 0;
/** True just after a drag, so the click that ends it does not also open the editor. */
export const justResized = () => Date.now() - resizedAt < 300;

/** Drag the bottom edge of a block to change its hours, in quarter hours. */
export function startResize(down) {
  const handle = down.target, block = handle.closest('.ev'), entry = entryOf(handle.dataset.eid);
  if (!block || !entry) return;
  down.preventDefault();
  handle.setPointerCapture(down.pointerId);
  const startH = entry.hours;
  let hours = startH;
  const move = m => {
    hours = Math.min(16, Math.max(STEP, Math.round((startH + (m.clientY - down.clientY) / HPX) / STEP) * STEP));
    block.style.height = `${sizeOf(hours)}px`;
    const line = block.querySelector('.evh') ?? block.querySelector('.evt');
    line.textContent = line.classList.contains('evh') ? `${fmtH(hours)} h` : line.textContent.replace(/( · [\d.]+ h)?$/, ` · ${fmtH(hours)} h`);
    block.classList.add('resizing');
  };
  const up = async () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    block.classList.remove('resizing');
    if (hours === startH) return;
    resizedAt = Date.now();
    try { await updateTimeEntry(entry.id, { hours }); entry.hours = hours; toast(`Updated #${entry.wpId} to ${fmtH(hours)} h`); }
    catch (err) { toast(`Could not change the hours: ${friendly(err)}`, true, entry.wpId); }
    loadTracker();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
}
