// actions.js — Writes: toast, log time, move status, assign, rename, delete and add a task.

import { boardRow, createTimeEntry, createWorkPackage, deleteWorkPackage, fetchMyUserId, fetchTaskTypeHref, fetchTimeEntryForm, patchWorkPackage } from '../../shared/api.js';
import { todayStr } from '../../shared/me.js';
import { $, BACKLOG_URL, COLS, COL_STATUS, colOf, findRow, fmtH, reindex, state } from './core.js';
import { load, settingStatuses } from './data.js';
import { fixedForResolve, resolving } from './popover.js';
import { loadTracker, render } from './render.js';

// ─── actions ───────────────────────────────────────────────────────────────────
let toastTimer;
export function toast(text, bad = false, wpId = null) {
  const t = $('toast');
  t.textContent = text; t.className = bad ? 'bad' : ''; t.hidden = false;
  if (wpId) {
    const a = document.createElement('a');
    a.href = `${BACKLOG_URL}/work_packages/${wpId}`; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = ' Open it in OpenProject ↗'; a.style.color = 'inherit'; a.style.textDecoration = 'underline';
    t.append(a);
  }
  if (bad) console.error('[My board]', text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 15000 : 4500);
}

export function parseHours(s) {
  const t = (s ?? '').trim().toLowerCase().replace(',', '.');
  let m = /^(\d+):(\d{1,2})$/.exec(t);
  if (m) return Number(m[1]) + Number(m[2]) / 60;
  m = /^(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+)m)?$/.exec(t);
  if (m && (m[1] || m[2])) return Number(m[1] ?? 0) + Number(m[2] ?? 0) / 60;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 24 ? n : 0;
}

export async function logTime(id, hours, comment, spentOn = todayStr(), quiet = false) {
  const form = await fetchTimeEntryForm(id, spentOn);
  await createTimeEntry({ wpId: id, spentOn, hours, linkKey: form.linkKey, activityHref: form.defaultHref ?? form.activities[0]?.href, comment });
  const r = findRow(id);
  if (r) r.spent = (r.spent ?? 0) + hours;
  if (spentOn === todayStr()) state.todayHours += hours;
  if ($('p-hours')) { $('p-hours').value = ''; $('p-note').value = ''; }
  if ($('p-spent') && r) $('p-spent').textContent = `${fmtH(r.spent)}${r.estimate ? ` of ${fmtH(r.estimate)}` : ''} h so far`;
  const lg = $('p-log'); if (lg) lg.disabled = false;
  if (!state.recent.some(x => x.id === id) && r) state.recent = [{ id, title: r.title }, ...state.recent].slice(0, 30);
  if (quiet) return;
  toast(`Logged ${fmtH(hours)} h on #${id}${spentOn === todayStr() ? '' : ` for ${spentOn}`}`);
  render();
  loadTracker();
}

/** OpenProject's refusal, with the likely reason when it is about dates it works out itself. */
export const friendly = e => (/(start|finish|due) date.*not writable/i.test(e.message)
  ? `${e.message} OpenProject works that date out from the subtasks or relations of this item, so it refuses the save from here. Change it in OpenProject, where you can also fix the dates.`
  : e.message);

/** Moves a work package to the status a column stands for, when its workflow allows it.
 *  The card moves at once and goes back if OpenProject refuses. */
export async function moveTo(id, col) {
  const r = findRow(id);
  if (!r || colOf(r) === col || state.pending.has(id)) return;
  const before = r.status;
  const label = COLS.find(c => c.key === col)?.label ?? col;
  state.pending.add(id); render();   // the status circle spins until OpenProject answers
  try {
    const target = (await settingStatuses()).find(v => COL_STATUS[col].test(v.name));
    if (!target) throw new Error(`The "${label}" status was not found in OpenProject.`);
    const extra = resolving(target) ? await fixedForResolve(r) : {};
    if (!extra) return;   // cancelled
    await patchWorkPackage(id, { ...extra, _links: { status: { href: target.href } } });
    r.status = target.name;
    state.panelFor = null;
    toast(`#${id} moved to ${target.name}`);
  } finally {
    state.pending.delete(id); render();
  }
}

/** Sets the assignee (href '' or '__none' clears it), then reloads: the item may leave or join your board. */
export async function assignTo(id, href) {
  await patchWorkPackage(id, { _links: { assignee: { href: href && href !== '__none' ? href : null } } });
  state.panelFor = null;
  await load(true);
  toast(`#${id} assigned`);
}

/** Applies a status chosen from the allowed list: the row changes now and goes back if refused. */
export async function applyStatus(id, target) {
  const r = findRow(id);
  if (!r || r.status === target.name) return;
  state.pending.add(id); render();
  let moved = false;
  try {
    const extra = resolving(target) ? await fixedForResolve(r) : {};
    if (extra) { await patchWorkPackage(id, { ...extra, _links: { status: { href: target.href } } }); r.status = target.name; state.panelFor = null; moved = true; }
  } finally { state.pending.delete(id); render(); }
  if (moved) toast(`#${id} moved to ${target.name}`);
}

export async function renameWp(id, subject) {
  const r = findRow(id);
  if (!r || !subject || subject === r.title) return;
  const before = r.title;
  r.title = subject; render();
  try { await patchWorkPackage(id, { subject }); toast(`#${id} renamed`); }
  catch (e) { r.title = before; render(); throw e; }
}

/** The day's log form: pick a story or task, then hours and a comment. */
export async function removeWp(id) {
  const r = findRow(id);
  if (!r) return;
  if (!confirm(`Delete #${id} "${r.title}" from OpenProject?\nThis cannot be undone.`)) return;
  try {
    await deleteWorkPackage(id);
    state.rows = state.rows.filter(x => x.id !== id);
    state.kids = state.kids.filter(x => x.id !== id);
    if (state.selected === id) { state.selected = null; state.panelFor = null; }
    reindex(); render();
    toast(`#${id} deleted`);
  } catch (e) { toast(`Could not delete #${id}: ${e.message}`, true); }
}

export async function addTask(headId) {
  const title = ($('add-title')?.value ?? '').trim();
  if (!title) { toast('Type a title for the new task', true); $('add-title')?.focus(); return; }
  const head = findRow(headId);
  if (!head) return;
  try {
    const [typeHref, me] = await Promise.all([fetchTaskTypeHref(head.projectId), fetchMyUserId()]);
    const links = { project: { href: `/api/v3/projects/${head.projectId}` }, parent: { href: `/api/v3/work_packages/${headId}` } };
    if (typeHref) links.type = { href: typeHref };
    if (me) links.assignee = { href: `/api/v3/users/${me}` };
    const wp = await createWorkPackage({ subject: title, _links: links });
    const row = boardRow(wp);
    state.rows = [row, ...state.rows];          // assigned to you, so it is yours on the board
    state.adding = null; state.addText = '';
    reindex(); render();
    toast(`Created #${row.id}`);
  } catch (e) { toast(`Could not create the task: ${e.message}`, true); }
}
