// fields.js — how a work package's values look and how they are changed in place, in the list and in
// the story, the way OpenProject draws them. Under the Jira style status, assignee and accountable open jira-skin.js's own
// picker, which looks at the same class names; everything else is edited here.

import { esc, clean, idOf, get, day, dayOf, time, hours, hoursText, face, today, once } from './kit.js';

export const schemas = new Map();   // href -> OpenProject's schema of a project and type
export const schemaOf = wp => schemas.get(wp._links?.schema?.href);
export async function loadSchema(wp) {
  const href = wp._links?.schema?.href;
  if (href && !schemas.has(href)) schemas.set(href, await get(href));
  return schemas.get(href);
}

const DATES = new Set(['startDate', 'dueDate', 'date', 'combinedDate']);
const COSTS = /^(overallCosts|laborCosts|materialCosts)$/;
const typeOf = (wp, key) => key === 'combinedDate' ? 'Dates' : schemaOf(wp)?.[key]?.type ?? '';
export const nameOf = (wp, key) => key === 'combinedDate' ? 'Date' : clean(schemaOf(wp)?.[key]?.name) || key;
/** OpenProject's own rule: the field is writable, and the user may save this work package. */
export function writable(wp, key) {
  const s = schemaOf(wp);
  if (!s || !(wp._links.updateImmediately || wp._links.update)) return false;
  return DATES.has(key) ? !!(s.startDate ?? s.date)?.writable : s[key]?.writable === true;
}

const titleOf = (wp, key) => clean(wp._links?.[key]?.title);
const number = v => Number(v).toLocaleString('en', { maximumFractionDigits: 20 });

/** { text, empty, html?, cls?, title? } of one value. html replaces the text; title null leaves the tooltip out. */
function valueOf(wp, key, inList) {
  const v = wp[key], link = wp._links?.[key], type = typeOf(wp, key);
  if (key === 'id') return { text: String(wp.id) };
  if (key === 'spentTime') return { text: hoursText(v ?? 'PT0S'), title: null, html: `<a title="Show spent time for this work package" class="time-logging--value" href="${costsUrl(wp)}">${hoursText(v ?? 'PT0S')}</a>${wp._links.logTime ? '<a class="icon icon-time" href="" title="Log time" data-log></a>' : ''}` };
  if (key === 'combinedDate') return dates(wp);
  if (key === 'percentageDone') {
    const n = Math.round(v ?? 0);
    return { text: String(n), html: `<span> <span style="width: 80px" class="progress-bar"><span style="width: ${n}%" class="inner-progress closed"></span><span style="width: 0%" class="inner-progress done"></span></span> <span class="progress-bar-legend">${n}%</span> </span>` };
  }
  if (key === 'estimatedTime' || key === 'remainingTime') {
    const more = wp[`derived${key[0].toUpperCase()}${key.slice(1)}`], extra = more && hours(more) ? hoursText(more) : '';
    const own = v && hours(v) ? hoursText(v) : '';
    if (key === 'remainingTime' && !extra) return own ? { text: own } : { text: '0 h', empty: true };
    if (!own && !extra) return { text: '', empty: true };
    return { text: own || '0 h', title: null, cls: 'split-time-field', html: `${own ? `<span title="${own}" class="-actual-value">${own}</span>` : ''}${extra ? `<span title="${extra} Derived from children" class="-derived-value${own ? ' -with-actual-value' : ''}">(${own ? '+' : ''}${extra})</span>` : ''}` };
  }
  if (COSTS.test(key)) return v && parseFloat(v) ? { text: v } : { text: v ?? '', empty: true };
  if (key === 'parent') return link?.href ? { text: `#${idOf(link.href)}`, html: `<a href="/work_packages/${idOf(link.href)}/activity" class="__ui-state-link" data-work-package-id="${idOf(link.href)}" data-wp-state="show" title="Work package opened in fullscreen view.">#${idOf(link.href)}</a><span> ${esc(clean(link.title).slice(0, 40))}</span>` } : { text: '', empty: true };
  if (Array.isArray(link)) {
    if (!link.length) return { text: '', empty: true };
    const all = link.map(l => clean(l.title));
    if (/User/.test(type)) return { text: all.join(', '), cls: 'op-principal', html: `<span>${link.map((l, i) => `<span class="op-principal--multi-line op-principal">${face(l.href, all[i], 'medium')}<span class="op-principal--name">${esc(all[i])}</span></span>`).join('')}</span>` };
    return { text: all.join(', '), html: inList ? esc(all.join(', ')) : all.map(t => `<div class="custom-option -multiple-lines" title="${esc(t)}">${esc(t)}</div>`).join('') };
  }
  if (type === 'User') {
    const n = titleOf(wp, key);
    return n ? { text: n, cls: 'op-principal', html: `${face(link.href, n, 'medium')}<span class="op-principal--name">${esc(n)}</span>` } : { text: '', empty: true, html: '<div class="custom-option -empty">-</div>' };
  }
  if (link !== undefined && typeof link === 'object') return titleOf(wp, key) ? { text: titleOf(wp, key) } : { text: '', empty: true };
  if (type === 'Boolean') return { text: v ? 'Yes' : 'No' };
  if (v == null || v === '') return { text: '', empty: true };
  if (typeof v === 'object') return clean(v.raw) ? inList ? { text: clean(v.raw) } : { text: clean(v.raw), title: null, html: `<div class="read-value--html highlight op-uc-container op-uc-container_reduced-headings -multiline">${v.html}</div>` } : { text: '', empty: true };
  if (type === 'Date' || (DATES.has(key) && /^\d{4}-/.test(v))) return dated(wp, key, v, !inList || inList === 'colour');
  if (type === 'DateTime') return { text: `${dayOf(v)} ${time(v)}` };
  if (key === 'duration') { const n = Math.round(hours(v) / 24); return { text: `${n} day${n === 1 ? '' : 's'}` }; }
  if (type === 'Duration') return { text: hoursText(v) };
  if (type === 'Float') return { text: number(v) };
  return { text: String(v) };
}

const pin = wp => `<span class="icon-context${wp.scheduleManually ? ' icon-pin' : ''}"></span>`;
const late = iso => { const n = Math.round((Date.parse(iso) - Date.parse(today())) / 864e5); return n < 0 ? '__hl_date_overdue' : n === 0 ? '__hl_date_due_today' : '__hl_date_not_overdue'; };
const closed = new Set();   // ids of the statuses that end a work package: those are never late
once('/api/v3/statuses').then(d => { for (const s of d._embedded.elements) if (s.isClosed) closed.add(String(s.id)); }, () => {});
const isClosed = wp => closed.has(idOf(wp._links.status?.href));
function dated(wp, key, v, colour) {
  const text = day(v), begins = key === 'startDate' || key === 'date';
  return { text, html: `${begins ? pin(wp) : ''}${esc(text)}`, cls: colour && key !== 'startDate' && !isClosed(wp) ? late(v) : '' };
}
function dates(wp) {
  const { startDate: a, dueDate: b } = wp;
  return { text: '', empty: true, title: null, html: `<span>${pin(wp)}${a ? day(a) : 'no start date'}</span><span> - </span><span${b && !isClosed(wp) ? ` class="${late(b)}"` : ''}>${b ? day(b) : 'no finish date'}</span>` };
}
const costsUrl = wp => { const p = idOf(wp._links.project?.href); return `/projects/${esc(p)}/cost_reports?fields[]=WorkPackageId&amp;operators[WorkPackageId]=%3D&amp;values[WorkPackageId]=${wp.id}&amp;set_filter=1`; };

/** The value as OpenProject's display field. `inList`: in a table, where long values are cut and links differ; 'colour' when the table colours this value. */
export function field(wp, key, inList = false) {
  if (key !== 'id' && key !== 'combinedDate' && !schemaOf(wp)?.[key]) return '<span></span>';
  const v = valueOf(wp, key, inList), can = key !== 'id' && writable(wp, key), title = v.title === undefined ? v.text : v.title;
  const hl = key === 'type' ? `__hl_inline_type_${idOf(wp._links.type?.href)} ` : (!inList || inList === 'colour') && /^(status|priority)$/.test(key) ? `__hl_inline_${key}_${idOf(wp._links[key]?.href)} ` : '';
  const cls = `${hl}${v.cls ? `${v.cls} ` : ''}inline-edit--display-field ${key}${key !== 'id' && schemaOf(wp)?.[key]?.required ? ' -required' : ''}${v.empty ? ' -placeholder' : ''}${can ? ' -editable' : ' -read-only'}`;
  const label = `${key === 'id' ? 'id' : nameOf(wp, key)} ${v.empty ? 'No value' : v.text.slice(0, 200)}${can ? ': Edit' : ''}`;
  return `<span class="${cls}"${title ? ` title="${esc(title)}"` : ''} aria-label="${esc(label)}" data-field-name="${key}" tabindex="${key === 'id' ? -1 : 0}"${can ? ' role="button"' : ''}>${v.html ?? (v.empty ? '-' : esc(v.text))}</span>`;
}

// ─── Changing a value ─────────────────────────────────────────────────────────

const PLAIN = /^(String|Integer|Float|Duration|Date)$/;
/** What a field is edited with here: 'pick', 'type', 'dates', 'text', or null when only OpenProject can. */
export function editorOf(wp, key) {
  if (!writable(wp, key)) return null;
  const type = typeOf(wp, key);
  if (DATES.has(key)) return 'dates';
  if (type === 'Formattable') return 'text';
  if (type === 'Boolean' || (schemaOf(wp)[key]._links?.allowedValues !== undefined) || /^(\[\])?(User|Priority|Type|Version|Category|CustomOption|Budget|Status)$/.test(type)) return 'pick';
  return PLAIN.test(type) ? 'type' : null;
}

const forms = new Map();   // "wp:lockVersion" -> Promise<schema of its edit form>
/** What the field may be set to: [{ href, name }], from the work package's own edit form. */
export async function choices(wp, key) {
  if (typeOf(wp, key) === 'Boolean') return [{ value: true, name: 'Yes' }, { value: false, name: 'No' }];
  const at = `${wp.id}:${wp.lockVersion}`;
  if (!forms.has(at)) {
    if (forms.size > 60) forms.clear();
    forms.set(at, fetch(`/api/v3/work_packages/${wp.id}/form`, { method: 'POST', credentials: 'include', headers: { Accept: 'application/hal+json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify({ lockVersion: wp.lockVersion }) })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }).then(f => f._embedded.schema).catch(e => { forms.delete(at); throw e; }));
  }
  const f = (await forms.get(at))[key], from = f?._links?.allowedValues, own = f?._embedded?.allowedValues;
  const all = own ? own.map(o => ({ href: o._links?.self?.href ?? o.href, name: clean(o.name ?? o.value ?? o.title) }))
    : Array.isArray(from) ? from.map(o => ({ href: o.href, name: clean(o.title) }))
    : from?.href ? (await get(`${from.href}${from.href.includes('?') ? '&' : '?'}pageSize=500`))._embedded.elements.map(o => ({ href: o._links.self.href, name: clean(o.name) })) : [];
  return f?.required ? all : [{ href: null, name: '-' }, ...all];
}
/** The form of a work package that is about to be edited, asked for ahead of the click. */
export const warm = wp => { if (writable(wp, 'priority')) choices(wp, 'priority').catch(() => {}); };

/** Hours as people write them: 1.5, 1,5, 1h30, 90m. Null when it isn't that. */
export function readHours(s) {
  const t = s.trim().toLowerCase().replace(',', '.');
  let m = /^(\d+(?:\.\d+)?)\s*h?$/.exec(t);
  if (m) return Number(m[1]);
  m = /^(?:(\d+)\s*h)?\s*(\d+)\s*m?$/.exec(t);
  return m ? Number(m[1] ?? 0) + Number(m[2]) / 60 : null;
}
export const isoHours = h => { const min = Math.round(h * 60); return `PT${Math.floor(min / 60)}H${min % 60 ? `${min % 60}M` : ''}`; };

let open = null;   // the one field being edited: { close() }
export const editing = () => !!open;
export const stopEditing = () => open?.close();

/**
 * Turns a display field into its editor.
 * @param {HTMLElement} span      the display field
 * @param {Object} wp
 * @param {(changes) => Promise}  save   shows the value and writes it; a rejection is told by the caller
 */
export function edit(span, wp, save) {
  const key = span.dataset.fieldName, how = editorOf(wp, key);
  open?.close();
  const box = span.closest('.inline-edit--container'), cell = span.closest('td'), was = [...box.childNodes], id = `wp-${wp.id}-inline-edit--field-${key}`;
  const wrap = inner => `<edit-form-portal><div class="inline-edit--active-field inplace-edit ${key}"><form novalidate role="form" tabindex="-1"><label class="hidden-for-sighted" for="${id}">${esc(nameOf(wp, key))}</label>${inner}</form></div></edit-form-portal>`;
  let over = false, list = null;
  const end = {
    close(focus = false) {
      if (over) return;
      over = true;
      open = null;
      list?.remove();
      document.removeEventListener('pointerdown', outside, true);
      box.classList.remove('-active');
      cell?.classList.remove('-editing');
      if (cell) cell.style.maxWidth = cell.style.width = '';
      box.replaceChildren(...was);
      if (focus) span.focus({ preventScroll: true });
    },
  };
  const commit = to => { end.close(true); if (to) save(to); };
  const outside = e => { if (!box.contains(e.target) && !list?.contains(e.target)) leave(); };
  let leave = () => end.close();
  if (cell) { const w = Math.max(150, cell.clientWidth); cell.classList.add('-editing'); cell.style.maxWidth = cell.style.width = `${w}px`; }
  open = end;
  box.classList.add('-active');

  if (how === 'pick') {
    const who = typeOf(wp, key) === 'User', many = Array.isArray(wp._links[key]), now = many ? wp._links[key] : wp._links[key]?.href ? [wp._links[key]] : [];
    const label = typeOf(wp, key) === 'Boolean' ? (wp[key] ? 'Yes' : 'No') : now.map(l => clean(l.title)).join(', ');
    box.innerHTML = wrap(`<create-autocompleter><ng-select role="listbox" id="${id}" class="inline-edit--field ${key} ng-select ng-select-single ng-select-searchable ng-select-focused ng-select-opened ng-select-bottom"><div class="ng-select-container ng-has-value"><div class="ng-value-container"><div class="ng-placeholder">${who ? 'Type to search' : ''}</div>${label ? `<div class="ng-value"><span class="ng-value-label">${esc(label)}</span></div>` : ''}<div class="ng-input"><input role="combobox" type="text" autocomplete="off" aria-expanded="true" aria-label="${esc(nameOf(wp, key))}"></div></div>${who && label && !schemaOf(wp)[key].required ? '<span class="ng-clear-wrapper" title=""><span aria-hidden="true" class="ng-clear">×</span></span>' : ''}<span class="ng-arrow-wrapper"><span class="ng-arrow"></span></span></div></ng-select></create-autocompleter>`);
    const input = box.querySelector('input'), value = box.querySelector('.ng-value'), select = box.querySelector('ng-select');
    list = document.createElement('ng-dropdown-panel');
    list.className = 'ng-dropdown-panel ng-select-bottom';
    list.innerHTML = '<div class="ng-dropdown-panel-items scroll-host"><div class="ng-option ng-option-disabled">Loading...</div></div>';
    document.body.append(list);
    if (who && document.querySelector('.invite-user-menu-item')) {
      const f = document.createElement('div');
      f.className = 'ng-dropdown-footer';
      f.innerHTML = '<op-invite-user-button class="op-select-footer"><button type="button" class="op-select-footer--label"><span class="icon-context"><op-icon class="op-icon--wrapper"><i aria-hidden="true" class="icon-user-plus icon-context"></i></op-icon> Invite </span></button></op-invite-user-button>';
      f.onclick = () => globalThis.blmFastOriginal('.invite-user-menu-item');
      list.append(f);
    }
    box.querySelector('.ng-clear-wrapper')?.addEventListener('pointerdown', e => { e.preventDefault(); commit({ _links: { [key]: { href: null } } }); });
    let all = [], shown = [], mark = 0;
    const chosen = new Set(many ? now.map(l => l.href) : []);
    const place = () => {
      const r = select.getBoundingClientRect(), h = list.offsetHeight, up = r.bottom + h > innerHeight && r.top > h;
      list.classList.toggle('ng-select-top', up); list.classList.toggle('ng-select-bottom', !up);
      list.style.cssText = `position: fixed; opacity: 1; bottom: auto; left: ${r.left}px; width: ${r.width}px; min-width: ${r.width}px; top: ${up ? r.top - h : r.bottom}px`;
    };
    const paint = () => {
      const q = input.value.trim().toLowerCase();
      shown = all.filter(o => o.name.toLowerCase().includes(q));
      mark = Math.max(0, Math.min(mark, shown.length - 1));
      list.firstChild.innerHTML = shown.map((o, i) => { const on = many ? chosen.has(o.href) : typeOf(wp, key) === 'Boolean' ? o.value === !!wp[key] : (o.href ?? null) === (now[0]?.href ?? null); return `<div class="ng-option${i === mark ? ' ng-option-marked' : ''}${on && !who ? ' ng-option-selected' : ''}" role="option" aria-selected="${on}" data-i="${i}">${who ? `<op-principal class="op-principal">${face(o.href, o.name, 'mini')}</op-principal><span> ${esc(o.name)} </span>` : `<span class="ng-option-label ellipsis">${esc(o.name)}</span>`}</div>`; }).join('') || '<div class="ng-option ng-option-disabled">No items found</div>';
      list.querySelector('.ng-option-marked')?.scrollIntoView({ block: 'nearest' });
      place();
    };
    const links = () => ({ _links: { [key]: all.filter(o => o.href && chosen.has(o.href)).map(o => ({ href: o.href, title: o.name })) } });
    const take = o => {
      if (!o) return;
      if (many) { if (!o.href) chosen.clear(); else if (!chosen.delete(o.href)) chosen.add(o.href); if (value) value.querySelector('.ng-value-label').textContent = all.filter(x => chosen.has(x.href)).map(x => x.name).join(', '); input.value = ''; paint(); return; }
      if (o.value !== undefined) commit(o.value === !!wp[key] ? null : { [key]: o.value });
      else commit(o.href === (now[0]?.href ?? null) ? null : { _links: { [key]: { href: o.href, title: o.href ? o.name : undefined } } });
    };
    if (many) leave = () => commit(links());
    place();
    input.focus({ preventScroll: true });
    choices(wp, key).then(c => { if (over) return; all = who ? c.filter(o => o.href) : c; paint(); }, e => { if (!over) list.firstChild.innerHTML = `<div class="ng-option ng-option-disabled">${esc(e.message)}</div>`; });
    input.oninput = () => { if (value) value.style.visibility = input.value ? 'hidden' : ''; mark = 0; paint(); };
    input.onkeydown = e => {
      const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (d && shown.length) { e.preventDefault(); mark = (mark + d + shown.length) % shown.length; paint(); }
      else if (e.key === 'Enter') { e.preventDefault(); take(shown[mark]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end.close(true); }
      else if (e.key === 'Tab') leave();
    };
    list.addEventListener('pointerdown', e => e.preventDefault());
    list.addEventListener('pointermove', e => { const o = e.target.closest('[data-i]'); if (o && Number(o.dataset.i) !== mark) { mark = Number(o.dataset.i); list.querySelector('.ng-option-marked')?.classList.remove('ng-option-marked'); o.classList.add('ng-option-marked'); } });
    list.addEventListener('click', e => { const o = e.target.closest('[data-i]'); if (o) take(shown[o.dataset.i]); });
  } else if (how === 'dates') {
    const one = key !== 'combinedDate' && schemaOf(wp).date;   // a milestone has a single date
    const keys = one ? ['date'] : key === 'startDate' || key === 'dueDate' ? [key] : ['startDate', 'dueDate'];
    box.innerHTML = wrap(keys.map((k, i) => `<input type="date" name="${k}" class="inline-edit--field op-input" ${i ? '' : `id="${id}"`} value="${esc(wp[k] ?? '')}" aria-label="${esc(nameOf(wp, k))}">`).join(''));
    const inputs = [...box.querySelectorAll('input')], form = box.querySelector('form');
    if (inputs.length > 1) form.style.cssText = 'display: flex; gap: 4px';
    const done = () => {
      const to = Object.fromEntries(inputs.map(i => [i.name, i.value || null]).filter(([k, v]) => v !== (wp[k] ?? null)));
      const a = to.startDate ?? wp.startDate, b = to.dueDate ?? wp.dueDate;
      if (Object.keys(to).length && a && b && a > b && !one) { if ('startDate' in to && 'dueDate' in to) { inputs[1].setCustomValidity('It has to finish after it starts.'); inputs[1].reportValidity(); return; } }
      commit(Object.keys(to).length ? to : null);
    };
    form.onsubmit = e => { e.preventDefault(); done(); };
    form.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); done(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end.close(true); } };
    leave = done;
    inputs[0].focus({ preventScroll: true });
  } else {
    const type = typeOf(wp, key), num = /^(Integer|Float)$/.test(type), v = type === 'Duration' && wp[key] ? Math.round(hours(wp[key]) / (key === 'duration' ? 24 : 1) * 100) / 100 : wp[key];
    const long = key === 'subject';
    box.innerHTML = wrap(`<input type="${num || type === 'Duration' ? 'number' : 'text'}" class="inline-edit--field op-input" id="${id}" ${num || type === 'Duration' ? 'step="any"' : ''} value="${esc(v ?? '')}"${long ? ' maxlength="255"' : ''} autocomplete="off">`);
    const input = box.querySelector('input'), form = box.querySelector('form');
    const done = () => {
      const s = input.value.trim();
      if (input.validity.badInput || (long && !s)) { input.reportValidity(); if (long && !s) end.close(true); return; }
      let to = s || null;
      if (s && num) { to = Number(s); if (type === 'Integer' && !Number.isInteger(to)) { input.setCustomValidity('A whole number, please.'); input.reportValidity(); return; } }
      if (s && type === 'Duration') to = key === 'duration' ? `P${Math.round(Number(s))}D` : isoHours(Number(s));
      const same = type === 'Duration' ? String(v ?? '') === s : (to ?? '') === (wp[key] ?? '');
      commit(same ? null : { [key]: to });
    };
    input.oninput = () => input.setCustomValidity('');
    form.onsubmit = e => { e.preventDefault(); done(); };
    form.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end.close(true); } };
    leave = done;
    input.focus({ preventScroll: true });
    input.select();
  }
  document.addEventListener('pointerdown', outside, true);
}
