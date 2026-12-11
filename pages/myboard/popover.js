// popover.js — Popover menus, and the "Fixed in version" dialog asked when a story or bug is resolved.

import { fetchEditForm } from '../../shared/api.js';
import { friendly } from './actions.js';
import { esc, isStory, sprintOf } from './core.js';

// ─── popover (menus and the day's log form) ────────────────────────────────────
let popEl = null, popOff = null;
export function closePop() { popEl?.remove(); popEl = null; popOff?.(); popOff = null; }
export function openPop(anchor, html) {
  closePop();
  const el = document.createElement('div');
  el.className = 'pop'; el.innerHTML = html;
  document.body.append(el);
  const a = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  // Absolute in the page, so it scrolls with what it points at instead of floating over other rows.
  el.style.left = `${scrollX + Math.max(8, Math.min(innerWidth - w - 8, a.left))}px`;
  el.style.top = `${scrollY + (a.bottom + h + 8 > innerHeight && a.top > h ? a.top - h - 4 : a.bottom + 4)}px`;
  const away = e => { if (!el.contains(e.target)) closePop(); };
  const esc2 = e => { if (e.key === 'Escape') { closePop(); e.stopPropagation(); } };
  setTimeout(() => document.addEventListener('mousedown', away), 0);
  document.addEventListener('keydown', esc2, true);
  popOff = () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc2, true); };
  popEl = el;
  return el;
}

/** A pick list under `anchor`; `load()` resolves to [{value, label, on}]. */
export async function pickMenu(anchor, load, onPick, { search = false } = {}) {
  const el = openPop(anchor, `${search ? '<input class="ctrl psearch" placeholder="Search" aria-label="Search" />' : ''}<div class="plist"><div class="hint">Loading…</div></div>`);
  let items = [];
  const paint = () => {
    const q = (el.querySelector('.psearch')?.value ?? '').trim().toLowerCase();
    const list = items.filter(i => !q || i.label.toLowerCase().includes(q));
    el.querySelector('.plist').innerHTML = list.length
      ? list.map((i, n) => `<button type="button" class="pi${i.on ? ' on' : ''}" data-n="${items.indexOf(i)}">${esc(i.label)}${i.on ? ' ✓' : ''}</button>`).join('')
      : '<div class="hint">Nothing to pick.</div>';
  };
  try { items = await load(); } catch (e) { el.querySelector('.plist').innerHTML = `<div class="hint">${esc(friendly(e))}</div>`; return; }
  if (popEl !== el) return;
  paint();
  el.querySelector('.psearch')?.addEventListener('input', paint);
  el.querySelector('.psearch')?.focus();
  el.addEventListener('click', e => {
    const b = e.target.closest('.pi');
    if (!b) return;
    closePop();
    onPick(items[Number(b.dataset.n)]);
  });
}

// ─── Fixed in version (asked when a story or bug is resolved) ─────────────────
const FIXED_FIELD = 'customField7';   // "Fixed in version", e.g. "2.47, 2.48"
const FIXED_KEY = '__blm_fixed_version_cfg';
const releaseList = text => [...new Set(String(text ?? '').split(',').map(x => x.trim()).filter(Boolean))];
function sprintIndex(name) {
  const m = /(?:^|\D)(\d{4}|\d{2})\.(\d{1,2})\.([AB])(?![A-Za-z0-9])/i.exec(String(name ?? ''));
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return ((+m[1] % 100) * 12 + +m[2] - 1) * 2 + (m[3].toUpperCase() === 'B' ? 1 : 0);
}
/** The release a sprint ships ("2.48"), counted from the Settings anchor; '' when unknown. */
function releaseFor(sprint, cfg) {
  const at = sprintIndex(sprint), base = sprintIndex(cfg?.sprint);
  const m = /^\s*(\d+)\.(\d+)\s*$/.exec(String(cfg?.version ?? ''));
  if (at == null || base == null || !m || +m[2] + at - base < 0) return '';
  return `${m[1]}.${String(+m[2] + at - base).padStart(m[2].length, '0')}`;
}

/** The modal that asks for the release; resolves to the text, or null when cancelled. */
function askFixed(r, info) {
  return new Promise(resolve => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="fx-h">
      <b id="fx-h">Resolve #${esc(r.id)}: set ${esc(info.label)}</b>
      <div class="hint">${info.release ? `Sprint ${esc(info.sprint)} ships ${esc(info.release)}.` : `No release is known for ${info.sprint ? `sprint ${esc(info.sprint)}` : 'this item (no sprint)'}.`} A ${esc(r.type)} needs it before it can be resolved.</div>
      <input class="ctrl" id="fx-val" value="${esc(info.value)}" spellcheck="false" autocomplete="off" aria-label="${esc(info.label)}" />
      <div class="hint bad" id="fx-err" hidden>Enter the release, like 2.48.</div>
      <div class="row"><button type="button" class="ctrl primary" id="fx-ok">Resolve</button><button type="button" class="ctrl" id="fx-no">Cancel</button></div></div>`;
    document.body.append(bg);
    const input = bg.querySelector('#fx-val');
    input.focus(); input.select();
    const done = v => { bg.remove(); resolve(v); };
    const ok = () => { const v = releaseList(input.value).join(', '); if (!v) { bg.querySelector('#fx-err').hidden = false; input.focus(); return; } done(v); };
    bg.addEventListener('click', e => { if (e.target.id === 'fx-ok') ok(); else if (e.target.id === 'fx-no' || e.target === bg) done(null); });
    bg.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') done(null); e.stopPropagation(); });
  });
}

/**
 * Before a story, bug or configured type is resolved: the extra fields to save with the status
 * ({} when none is needed), or null when the person cancelled. Fixed in version is required
 * there, so it is asked for whenever the item's form has the field and it lacks the sprint's release.
 */
export async function fixedForResolve(r) {
  const cfg = (await chrome.storage.local.get(FIXED_KEY))[FIXED_KEY] ?? { sprint: '26.10.B', version: '2.47', types: 'Bug' };
  const types = new Set(String(cfg.types ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  if (!isStory(r) && !types.has(String(r.type).toLowerCase())) return {};
  const { schema, payload } = await fetchEditForm(r.id);
  const field = schema[FIXED_FIELD];
  if (!field?.writable) return {};
  const formattable = field.type === 'Formattable';
  const have = releaseList(formattable ? payload[FIXED_FIELD]?.raw : payload[FIXED_FIELD]);
  const sprint = sprintOf(r);
  const release = releaseFor(sprint, cfg);
  if (release ? have.includes(release) : have.length) return {};
  const value = await askFixed(r, { label: field.name || 'Fixed in version', sprint, release, value: releaseList([...have, release].filter(Boolean).join(',')).join(', ') });
  if (value == null) return null;
  return { [FIXED_FIELD]: formattable ? { raw: value } : value };
}
export const resolving = target => /^resolved/i.test(target?.name ?? '');
