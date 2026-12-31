// kit.js — what every part of the fast pages (see boot.js) uses: html, the API, dates, faces.
// The markup made here and in the other files has OpenProject's class names: its style sheets and
// jira-skin.js do the rest.

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();   // OpenProject's link titles can hold line breaks
export const idOf = href => /([^/?]+)\/?(\?.*)?$/.exec(href ?? '')?.[1] ?? '';
export const $ = (s, root = document) => root.querySelector(s);
export const icon = (cls, title = '') => `<op-icon class="op-icon--wrapper"><i aria-hidden="true" class="${cls}"${title ? ` title="${esc(title)}"` : ''}></i></op-icon>`;

/** Writes html into el only when it differs from what was written last. True when it did. */
export function put(el, html) {
  if (!el || el._html === html) return false;
  el.innerHTML = html;
  el._html = html;
  return true;
}

// ─── API ──────────────────────────────────────────────────────────────────────

const HAL = { Accept: 'application/hal+json' };
async function answer(res) {
  if (res.ok) return res.status === 204 ? null : res.json();
  const said = await res.json().then(b => b?._embedded?.errors?.map(e => e.message).join(' ') || b?.message, () => '');
  throw Object.assign(new Error(said || `HTTP ${res.status}`), { status: res.status });
}
export const get = (path, signal) => fetch(path, { headers: HAL, credentials: 'include', signal }).then(answer);
export const send = (method, path, body) => fetch(path, {
  method, credentials: 'include', headers: { ...HAL, 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}).then(answer);

/** A status change, sent by progress-hook.js: it asks about open subtasks and the release first, and sets 100 %. */
export function sendStatus(id, href) {
  const reqId = `fast${Date.now()}-${id}`;
  return new Promise((done, fail) => {
    const hear = e => {
      if (e.source !== window || e.data?.source !== 'blm-progress-hook' || e.data.reqId !== reqId) return;
      removeEventListener('message', hear);
      if (e.data.ok) done(); else fail(new Error(e.data.message || `HTTP ${e.data.status}`));
    };
    addEventListener('message', hear);
    postMessage({ source: 'blm-jira-skin', type: 'write-wp', reqId, id: String(id), field: 'status', href }, location.origin);
  });
}
/** Whether jira-skin.js dresses the page; without it the page is OpenProject's own look, and status and people are picked here. */
export const jira = () => document.documentElement.classList.contains('blm-jira');

const kept = new Map();
/** A GET whose answer stays for as long as the page does. A failed one is asked again. */
export function once(path) {
  if (!kept.has(path)) kept.set(path, get(path).catch(e => { kept.delete(path); throw e; }));
  return kept.get(path);
}
export const forget = path => kept.delete(path);

// ─── What the server is set to ────────────────────────────────────────────────

export const cfg = { dateFormat: null, timeFormat: null, zone: 'UTC', perPage: [20, 100], newestFirst: false, me: null };
export async function loadConfig() {
  const [c, p] = await Promise.all([once('/api/v3/configuration').catch(() => ({})), once('/api/v3/my_preferences').catch(() => ({}))]);
  Object.assign(cfg, { dateFormat: c.dateFormat ?? null, timeFormat: c.timeFormat ?? null, zone: p.timeZone || 'UTC', newestFirst: p.commentSortDescending === true });
  if (c.perPageOptions?.length) cfg.perPage = c.perPageOptions;
}

const two = n => String(n).padStart(2, '0');
const parts = (d, zone) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).formatToParts(d).map(p => [p.type, p.value]));
/** One of OpenProject's own formats ("DD.MM.YYYY", "HH:mm", "hh:mm a"), or how English writes it. */
function write(p, format) {
  const h = Number(p.hour), months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const at = { YYYY: p.year, MMMM: months[p.month - 1], MMM: months[p.month - 1].slice(0, 3), MM: p.month, DD: p.day, D: Number(p.day), HH: p.hour, hh: two(h % 12 || 12), h: h % 12 || 12, mm: p.minute, a: h < 12 ? 'am' : 'pm', A: h < 12 ? 'AM' : 'PM' };
  return format.replace(/YYYY|MMMM|MMM|MM|DD|D|HH|hh|h|mm|a|A/g, k => at[k]);
}
const dayFormat = () => cfg.dateFormat || 'MM/DD/YYYY';
export const day = iso => { const [year, month, day_] = iso.slice(0, 10).split('-'); return write({ year, month, day: day_, hour: 0, minute: '00' }, dayFormat()); };
export const time = iso => write(parts(new Date(iso), cfg.zone), cfg.timeFormat || 'h:mm A');
export const dayOf = iso => write(parts(new Date(iso), cfg.zone), dayFormat());
export const longDay = iso => write(parts(new Date(iso), cfg.zone), cfg.dateFormat || 'MMMM D, YYYY');
export const when = iso => `<op-date-time><span title="${dayOf(iso)} ${time(iso)}"><span>${dayOf(iso)}</span> <span>${time(iso)}</span></span></op-date-time>`;
export const today = () => { const p = parts(new Date()); return `${p.year}-${p.month}-${p.day}`; };

export function hours(iso) {
  const m = /^-?P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso ?? '');
  return m ? Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0) + Number(m[3] ?? 0) / 60 + Number(m[4] ?? 0) / 3600 : 0;
}
export const hoursText = iso => `${(Math.round(hours(iso) * 100) / 100).toLocaleString('en', { maximumFractionDigits: 2 })} h`;

// ─── Faces ────────────────────────────────────────────────────────────────────
// Initials on a colour worked out from the name, then the picture, for those who have one.

const FACES = 'blm-fast-faces';   // ids known to have a picture, so it is there from the first paint
const faces = new Set((() => { try { return JSON.parse(localStorage.getItem(FACES)) ?? []; } catch { return []; } })());
const asked = new Set();
function hue(name) { let x = 0; for (let i = 0; i < name.length; i++) x = name.charCodeAt(i) + ((x << 5) - x); return x % 360; }
function initials(name) { const w = name.split(' ').filter(Boolean), a = w[0]?.[0] ?? '', b = w.length > 1 ? w.at(-1)[0] : ''; return (a + b).toUpperCase(); }

export function face(href, name, size = 'default') {
  const id = idOf(href), kind = /groups/.test(href) ? 'group' : /placeholder/.test(href) ? 'placeholder_user' : 'user', src = `/api/v3/users/${id}/avatar`;
  if (kind === 'user' && faces.has(id)) return `<img class="op-principal--avatar op-avatar op-avatar_${size}" src="${src}" title="${esc(name)}" alt="${esc(name)}">`;
  if (kind === 'user' && /^\d+$/.test(id) && !asked.has(id)) {
    asked.add(id);
    const img = new Image();
    img.onload = () => {
      faces.add(id);
      try { localStorage.setItem(FACES, JSON.stringify([...faces].slice(-300))); } catch { /* storage blocked */ }
      for (const el of document.querySelectorAll(`.op-avatar--fallback[data-face="${id}"]`)) {
        const i = img.cloneNode();
        i.className = el.className.replace(/ op-avatar_user| op-avatar--fallback/g, '');
        i.title = i.alt = el.title;
        el.replaceWith(i);
      }
    };
    img.src = src;
  }
  return `<div class="op-principal--avatar op-avatar op-avatar_${size} op-avatar_${kind} op-avatar--fallback" data-face="${esc(id)}" title="${esc(name)}" style="${kind === 'placeholder_user' ? 'color' : 'background'}: hsl(${hue(name)}, 50%, 50%)">${esc(initials(name))}</div>`;
}

// ─── Notes to the reader ──────────────────────────────────────────────────────

/** OpenProject's own toast. An error stays until it is closed. */
export function toast(text, kind = 'success') {
  const box = $('.op-toast--casing');
  if (!box) return;
  const el = document.createElement('div');
  el.innerHTML = `<op-toaster><div class="op-toast -${kind}" role="alert" tabindex="0"><a class="op-toast--close icon-context icon-close" title="Close"></a><div class="op-toast--content"><p><span>${esc(text)}</span></p></div></div></op-toaster>`;
  const go = () => el.remove();
  el.querySelector('.op-toast--close').onclick = go;
  box.replaceChildren(el);
  if (kind === 'success') setTimeout(go, 5000);
}
