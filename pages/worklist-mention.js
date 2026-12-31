// worklist-mention.js — "@" in the editor opens the project's people; the one picked is notified by OpenProject
// once the text is saved. "#" and a number or some words of a title find a story to link to.
// Used by worklist-editor.js, in the text itself and in its Markdown view.

const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A person or group the way OpenProject writes one into its Markdown. `inner`: the visible text, already escaped. */
export const mentionTag = (type, id, text, inner = attr(text)) => `<mention class="mention" data-id="${id}" data-type="${type}" data-text="${attr(text)}">${inner}</mention>`;
/** "/users/5" or "/api/v3/groups/7" as ['user', '5']; null for anything else. */
export const mentioned = href => { const m = /\/(user|group)s\/(\d+)$/.exec(href ?? ''); return m && [m[1], m[2]]; };

// "@" or "#" at the start of a word and what follows it: names and titles have spaces, so up to four words.
const TYPED = /(?:^|[\s(])([@#])((?:[\p{L}\p{M}\p{N}._'-]+(?: [\p{L}\p{M}\p{N}._'-]+){0,3} ?)?)$/u;
/** What TYPED finds at the end of `text`. A "#" needs something after it, and "#12 " is a finished number.
 * A space just typed is a no-break one until the next letter. */
const typedIn = text => { const m = TYPED.exec(text.replace(/\u00a0/g, ' ')); return m && !(m[1] === '#' && /^(\d+ .*)?$/.test(m[2])) ? { kind: m[1], q: m[2] } : null; };
const fold = s => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();   // "thien" finds "Thiên"
const SHOWN = 8, PAUSE = 180;   // PAUSE: ms without typing before stories are looked up

/**
 * @param {Object} o
 *   box             the editor's element; the list lives in it, above everything
 *   page, source    the text being edited, and its Markdown
 *   people()        resolves to [{ href, name }]
 *   personHtml(href, name)
 *   stories(text)   resolves to [{ id, title, … }], the best first
 *   storyHtml(story)
 *   picked()        after a name or a story was put in
 * @returns {{ close(): void }}
 */
export function mentions({ box, page, source, people, personHtml, stories, storyHtml, picked }) {
  const pop = document.createElement('div'), label = 'mentions';
  pop.className = 'menu mentions';
  pop.popover = 'manual';
  pop.innerHTML = `<div class="opts" role="listbox" id="${label}"></div>`;
  box.append(pop);
  const list = pop.firstChild;
  let all = null, kind = '', found = [], at = 0, run = 0;
  let dismissed = -1, nothing = null;   // where Esc was pressed, until the next "@" or "#"; the words no story has

  /** What is typed after "@" or "#" before the caret, and where: null when there is neither. */
  function typed() {
    if (document.activeElement === source) {
      const end = source.selectionStart, m = end === source.selectionEnd && typedIn(source.value.slice(0, end));
      return m && { ...m, start: end - m.q.length - 1, end, rect: source.getBoundingClientRect() };
    }
    const s = getSelection(), n = s.anchorNode;
    if (!s.isCollapsed || n?.nodeType !== 3 || !page.contains(n) || n.parentElement.closest('a, code, pre')) return null;
    const end = s.anchorOffset, m = typedIn(n.nodeValue.slice(0, end));
    if (!m) return null;
    const r = document.createRange(), start = end - m.q.length - 1;
    r.setStart(n, start); r.setEnd(n, end);
    return { ...m, start, range: r, rect: r.getBoundingClientRect() };
  }
  const isOpen = () => pop.matches(':popover-open');
  function close() { run++; hide(); }
  function hide() {
    if (isOpen()) pop.hidePopover();
    for (const e of [page, source]) { e.removeAttribute('aria-controls'); e.removeAttribute('aria-activedescendant'); }
  }
  function paint() {
    list.innerHTML = found.map((p, i) => `<button type="button" role="option" tabindex="-1" id="${label}-${i}" data-i="${i}" aria-selected="${i === at}">${kind === '#' ? storyHtml(p) : personHtml(p.href, p.name)}</button>`).join('');
    pop.classList.toggle('wide', kind === '#');
    list.setAttribute('aria-label', kind === '#' ? 'Stories to link' : 'People to mention');
    list.children[at]?.scrollIntoView({ block: 'nearest' });
    const e = document.activeElement === source ? source : page;
    e.setAttribute('aria-controls', label);
    e.setAttribute('aria-activedescendant', `${label}-${at}`);
  }
  function show(rows, rect) {
    found = rows;
    if (!found.length) { hide(); return; }
    paint();
    if (!isOpen()) pop.showPopover();
    const h = pop.offsetHeight, { left, top, bottom } = rect;
    pop.style.left = `${Math.max(8, Math.min(left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${bottom + h + 14 > innerHeight && top > h + 14 ? top - h - 6 : Math.min(bottom + 6, innerHeight - h - 8)}px`;
  }
  async function look() {
    const mine = ++run;
    let t = typed();
    if (!t) { dismissed = -1; nothing = null; close(); return; }
    if (t.start === dismissed) return;
    if (t.kind !== kind) { kind = t.kind; found = []; }
    const q = fold(t.q).trim();
    at = 0;
    if (kind === '@') {
      try { all ??= (await people()).filter(p => mentioned(p.href)); } catch { all = null; }
      if (mine !== run || !(t = typed())) return;
      const starts = p => fold(p.name).split(' ').some(w => w.startsWith(q));
      show((all ?? []).filter(p => fold(p.name).includes(q)).sort((a, b) => starts(b) - starts(a)).slice(0, SHOWN), t.rect);
      return;
    }
    // Until the answer comes, only what still fits: Enter must never pick a story of the text before.
    show(found.filter(s => fold(`${s.id} ${s.title}`).includes(q)), t.rect);
    if (nothing !== null && q.startsWith(nothing)) return;
    await new Promise(r => setTimeout(r, PAUSE));
    if (mine !== run) return;
    let rows;
    try { rows = await stories(t.q.trim()); } catch { return; }
    if (mine !== run || !(t = typed())) return;
    if (!rows.length) nothing = q;
    const marked = at && found[at].id;   // moved to with the arrows meanwhile
    rows = rows.toSorted((a, b) => (b.id === q) - (a.id === q)).slice(0, SHOWN);
    at = Math.max(0, rows.findIndex(s => s.id === marked));
    show(rows, t.rect);
  }
  function pick(p) {
    const t = typed(), [type, id] = kind === '#' ? ['work_package', p.id] : mentioned(p.href), text = kind === '#' ? `#${id}` : `@${p.name}`;
    close();
    if (!t) return;
    // Through execCommand, so that Ctrl+Z takes it back like anything typed.
    if (t.range) {
      // As text that is then made a link: html put in at the end of a paragraph can land behind it.
      const s = getSelection();
      s.removeAllRanges(); s.addRange(t.range);
      document.execCommand('insertText', false, `${text} `);
      s.setBaseAndExtent(s.focusNode, s.focusOffset - text.length - 1, s.focusNode, s.focusOffset - 1);
      document.execCommand('createLink', false, `/${type}s/${id}`);
      const a = [...page.querySelectorAll('a')].find(x => s.containsNode(x, true));
      if (kind === '@') a?.classList.add('user-mention');
      if (a?.nextSibling?.nodeType === 3) s.collapse(a.nextSibling, 1); else s.collapseToEnd();   // behind the space
    } else {
      source.setSelectionRange(t.start, t.end);
      document.execCommand('insertText', false, `${kind === '#' ? text : mentionTag(type, id, text)} `);
    }
    picked();
  }

  box.addEventListener('input', e => { if (e.target === page || e.target === source) look(); });
  // Before the editor's own keys: Enter picks, Esc closes only the list.
  box.addEventListener('keydown', e => {
    if (!isOpen() || e.isComposing) return;
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (d) { at = e.repeat ? Math.max(0, Math.min(found.length - 1, at + d)) : (at + d + found.length) % found.length; paint(); }
    else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') pick(found[at]);
    else if (e.key === 'Escape') { dismissed = typed()?.start ?? -1; close(); }
    else { if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) close(); return; }
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
  pop.addEventListener('pointerdown', e => e.preventDefault());   // the caret stays in the text
  pop.addEventListener('click', e => { e.stopPropagation(); const b = e.target.closest('[data-i]'); if (b) pick(found[b.dataset.i]); });
  for (const e of [page, source]) e.addEventListener('blur', close);
  page.addEventListener('pointerdown', close);
  return { close };
}
