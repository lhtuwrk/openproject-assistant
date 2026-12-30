// worklist-editor.js — rich text edited as it looks (descriptions, comments), kept as OpenProject keeps it.
//
// OpenProject stores Markdown with some html in it (pictures, tables, mentions) and sends it back
// rendered. The editor works on that rendering, in a contenteditable, and turns it into the same mix
// again (toMarkdown): plain things as Markdown, the rest as the html they were. Before anything is
// saved, OpenProject renders the result once and it has to say the same as the editor does (sameText);
// if not, the html itself is tried, and if that fails too the text goes to the Markdown view instead
// of being saved. Something we can't show at all (a macro) opens in the Markdown view from the start.

import { renderMarkdown, uploadAttachment } from '../shared/api.js';
import { mentions, mentioned, mentionTag } from './worklist-mention.js';

const KEEP_STYLE = 'data-keep-style';

/**
 * Rendered html made ready for safeHtml, which drops styles and form controls: both are kept as data,
 * a check box as a span with data-task ("x" when ticked).
 */
export function prepare(html) {
  const doc = new DOMParser().parseFromString(`<div>${html ?? ''}</div>`, 'text/html'), root = doc.body.firstElementChild;
  // Headings come with an empty link to themselves; it isn't part of the text.
  for (const a of root.querySelectorAll('a[href^="#"]')) if (!a.textContent.trim() && !a.querySelector('img')) a.remove();
  for (const m of root.querySelectorAll('mention[data-id]')) { const a = doc.createElement('a'); a.className = 'user-mention'; a.href = `/${m.dataset.type}s/${m.dataset.id}`; a.textContent = m.textContent; m.replaceWith(a); }   // from a draft
  for (const el of root.querySelectorAll('[style]')) el.setAttribute(KEEP_STYLE, el.getAttribute('style'));
  for (const box of root.querySelectorAll('input[type="checkbox"]')) {
    const s = doc.createElement('span');
    s.dataset.task = box.hasAttribute('checked') ? 'x' : ' ';
    box.replaceWith(s);
  }
  return root.innerHTML;
}

/** True for what only OpenProject can draw: its macros and other elements of its own. */
export const hasMacros = html => /<(macro|[a-z]+-[a-z-]+)[\s>]/i.test((html ?? '').replace(/<\/?font-[a-z]+/gi, ''));

// ─── To Markdown ──────────────────────────────────────────────────────────────

const BLOCK = /^(P|DIV|H[1-6]|UL|OL|PRE|BLOCKQUOTE|TABLE|FIGURE|HR|SECTION|ARTICLE|DL|DETAILS)$/;
const escText = s => s
  .replace(/\\/g, '\\\\').replace(/([*`[\]<])/g, '\\$1').replace(/~~/g, '\\~\\~')
  .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, m => m.replace('_', '\\_'))
  .replace(/&(?=#?\w+;)/g, '&amp;');
const escStart = s => s.replace(/^(\s*)([#>+-])(?=\s|#|$)/, '$1\\$2').replace(/^(\s*)(\d+)([.)])(?=\s|$)/, '$1$2\\$3').replace(/^(\s*)([-=]{2,})\s*$/, '$1\\$2');

/** An element as the html OpenProject had: our own additions gone, its styles and picture addresses back. */
function rawHtml(el) {
  const doc = document.implementation.createHTMLDocument(''), c = doc.importNode(el, true);   // a document that loads no pictures
  for (const e of [c, ...c.querySelectorAll('*')]) {
    if (e.dataset.blob) e.setAttribute('src', e.dataset.blob);
    const style = e.getAttribute(KEEP_STYLE);
    for (const a of ['data-blob', KEEP_STYLE, 'style', 'tabindex', 'role', 'aria-label', 'target', 'rel', 'contenteditable']) e.removeAttribute(a);
    if (style) e.setAttribute('style', style);
  }
  const box = doc.createElement('div');
  box.append(c);
  for (const a of box.querySelectorAll('a.user-mention')) { const who = mentioned(a.getAttribute('href')); if (who) a.outerHTML = mentionTag(...who, a.textContent.trim()); }   // a link would notify nobody
  return box.innerHTML.replace(/\n\s*\n/g, '\n');   // an empty line would end the html
}

function inline(node) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { out += escText(n.nodeValue.replace(/[ \t\r\n]+/g, ' ')); continue; }
    if (n.nodeType !== 1) continue;
    const wrap = m => { const s = inline(n), t = s.trim(); return t ? `${/^\s/.test(s) ? ' ' : ''}${m}${t}${m}${/\s$/.test(s) ? ' ' : ''}` : s; };
    switch (n.tagName) {
      case 'BR': out += '\n'; break;
      case 'STRONG': case 'B': out += wrap('**'); break;
      case 'EM': case 'I': out += wrap('_'); break;
      case 'S': case 'DEL': case 'STRIKE': out += wrap('~~'); break;
      case 'CODE': { const t = n.textContent, q = '`'.repeat(Math.max(0, ...(t.match(/`+/g) ?? []).map(x => x.length)) + 1); out += t ? `${q}${/^`|`$/.test(t) ? ` ${t} ` : t}${q}` : ''; break; }
      case 'IMG': out += rawHtml(n); break;
      case 'A': {
        const href = n.getAttribute('href') ?? '', text = n.textContent.trim();
        const who = mentioned(href);
        if (who && (n.classList.contains('user-mention') || text.startsWith('@'))) { const t = text.startsWith('@') ? text : `@${text}`; out += mentionTag(...who, t, escText(t)); }
        else if (/^#{1,3}\d+$/.test(text) && /\/work_packages\/\d+/.test(href)) out += text;
        else if (n.querySelector('img')) out += rawHtml(n);
        else if (!href) out += inline(n);
        else if (text === href || `${text}/` === href) out += /[\s<>]/.test(href) ? inline(n) : `<${href}>`;
        else out += `[${inline(n).trim()}](${/[\s()]/.test(href) ? `<${href}>` : href})`;
        break;
      }
      case 'SPAN': case 'FONT': case 'LABEL': out += n.dataset.task ? '' : inline(n); break;
      case 'U': case 'SUB': case 'SUP': case 'KBD': case 'MARK': out += `<${n.tagName.toLowerCase()}>${inline(n)}</${n.tagName.toLowerCase()}>`; break;
      default: out += BLOCK.test(n.tagName) ? `\n${inline(n)}\n` : rawHtml(n);
    }
  }
  return out;
}

const paragraph = node => inline(node).replace(/ *\n */g, '\n').replace(/^\s+|\s+$/g, '').split('\n').map(l => escStart(l)).join('  \n');

function list(el, ordered) {
  let i = Number(el.getAttribute('start') ?? 1), out = [];
  for (const li of el.children) {
    if (/^(UL|OL)$/.test(li.tagName)) { out.push(list(li, li.tagName === 'OL').replace(/^/gm, '    ')); continue; }   // execCommand nests lists beside the item, not in it
    const task = li.querySelector(':scope > [data-task], :scope > p > [data-task], :scope > label > [data-task]');
    const mark = ordered ? `${i++}. ` : '- ', body = blocks(li, true) || '';
    out.push(mark + (task ? `[${task.dataset.task === 'x' ? 'x' : ' '}] ` : '') + body.replace(/\n(?=.)/g, `\n${' '.repeat(mark.length)}`));
  }
  return out.join('\n');
}

/** The blocks of an element. Text and inline elements between blocks make paragraphs of their own. */
function blocks(root, tight) {
  const out = [];
  let run = [];
  const flush = () => { if (!run.length) return; const d = root.ownerDocument.createElement('p'); d.append(...run.map(n => n.cloneNode(true))); run = []; const t = paragraph(d); if (t) out.push(t); };
  for (const n of root.childNodes) {
    if (n.nodeType === 8) continue;
    if (n.nodeType !== 1 || !BLOCK.test(n.tagName)) { run.push(n); continue; }
    flush();
    const t = n.tagName;
    // Chrome puts a list or a table it makes inside the paragraph it was made in.
    if (/^(P|H[1-6])$/.test(t) && [...n.children].some(c => BLOCK.test(c.tagName))) { const s = blocks(n); if (s) out.push(s); }
    else if (/^H[1-6]$/.test(t)) { const s = inline(n).replace(/\s*\n\s*/g, ' ').trim(); if (s) out.push(`${'#'.repeat(Number(t[1]))} ${s}`); }
    else if (t === 'UL' || t === 'OL') out.push(list(n, t === 'OL'));
    else if (t === 'PRE') { const code = n.querySelector('code') ?? n, text = code.textContent.replace(/\n$/, ''), lang = /language-([\w+-]+)/.exec(code.className)?.[1] ?? '', q = '`'.repeat(Math.max(2, ...(text.match(/`+/g) ?? []).map(x => x.length)) + 1); out.push(`${q}${lang}\n${text}\n${q}`); }
    else if (t === 'BLOCKQUOTE') out.push(blocks(n).replace(/^/gm, '> '));
    else if (t === 'HR') out.push('---');
    else if (/^(TABLE|FIGURE|DETAILS|DL)$/.test(t)) out.push(rawHtml(n));
    else if (t === 'P') { const s = paragraph(n); if (s) out.push(s); }
    else { const s = blocks(n); if (s) out.push(s); }
  }
  flush();
  return out.join(tight ? '\n' : '\n\n');
}

/** With plain spaces around "#12": OpenProject makes no link of a number with a no-break space after it. */
export const toMarkdown = root => blocks(root).trim().replace(/\u00a0(?=#\d)|(?<=#\d+)\u00a0/g, ' ');

/** Words, pictures, links and ticks of a piece of rich text, for telling whether two of them say the same. */
function gist(root) {
  const plain = root.cloneNode(true);
  for (const a of plain.querySelectorAll('a.user-mention')) a.textContent = a.textContent.trim().replace(/^@/, '');   // OpenProject shows a mention without its "@"
  const text = plain.textContent.replace(/[\s\u00a0\u200b]+/g, '');
  const pics = [...root.querySelectorAll('img')].map(i => (i.dataset.blob || i.getAttribute('src') || '').replace(/^https?:\/\/[^/]+/, ''));
  const count = s => root.querySelectorAll(s).length, full = s => [...root.querySelectorAll(s)].filter(e => e.textContent.trim()).length;
  return JSON.stringify([text, pics, count('table'), count('td, th'), count('li'), full('h1, h2, h3, h4, h5, h6'), count('pre'), count('blockquote'), [...root.querySelectorAll('[data-task]')].map(t => t.dataset.task).join(''), count('strong, b') > 0, count('em, i') > 0]);
}
export function sameText(editor, html) {
  const d = document.createElement('div');
  d.append(...new DOMParser().parseFromString(prepare(html), 'text/html').body.childNodes);
  d.querySelectorAll('script, style').forEach(x => x.remove());
  return gist(editor) === gist(d);
}

// ─── The editor ───────────────────────────────────────────────────────────────

const TOOLS = [
  ['bold', 'Bold (Ctrl+B)', 'f-bold'], ['italic', 'Italic (Ctrl+I)', 'f-italic'], ['strikeThrough', 'Strikethrough', 'f-strike'], ['code', 'Code', 'f-code'], null,
  ['insertUnorderedList', 'Bulleted list', 'f-ul'], ['insertOrderedList', 'Numbered list', 'f-ol'], ['task', 'Check list', 'f-task'], null,
  ['link', 'Link (Ctrl+K)', 'f-link'], ['image', 'Picture', 'f-image'], ['table', 'Table', 'f-table'], ['quote', 'Quote', 'f-quote'], ['pre', 'Code block', 'f-pre'], null,
  ['undo', 'Undo (Ctrl+Z)', 'f-undo'], ['redo', 'Redo (Ctrl+Y)', 'f-redo'],
];
const STYLES = [['p', 'Text'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['h4', 'Heading 4']];

/**
 * Puts an editor into `host`.
 * @param {HTMLElement} host
 * @param {Object} o
 *   id           the story: pictures are attached to it, and links are rendered for it
 *   raw, html    the text as OpenProject has it, and as it renders it
 *   draft        { html } or { raw } not saved earlier
 *   safe(html)   makes html safe to show
 *   pictures(el) loads the pictures in el
 *   people(id), personHtml(href, name)   who can be mentioned with "@"
 *   stories(text), storyHtml(story)      what "#" finds
 *   icon, label, save, hint
 *   onDraft(draft | null)
 *   onSave(raw)  resolves when saved; throws to keep the editor open
 *   onCancel()   null: no Cancel button
 */
export function openEditor(host, { id, raw = '', html = '', draft = null, safe, pictures, people, personHtml, stories, storyHtml, icon, label, save = 'Save', hint = '', onDraft = () => {}, onSave, onCancel = null }) {
  const plainOnly = hasMacros(html);
  host.innerHTML = `<div class="editor"><div class="toolbar" role="toolbar" aria-label="Format">
      <select data-style aria-label="Paragraph style" title="Paragraph style">${STYLES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select><span class="gap"></span>
      ${TOOLS.map(t => t ? `<button type="button" data-tool="${t[0]}" title="${t[1]}" aria-label="${t[1]}">${icon(t[2])}</button>` : '<span class="gap"></span>').join('')}
      <button type="button" class="md" data-md aria-pressed="false" title="Edit the Markdown itself">Markdown</button></div>
    <div class="rich page" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${label}" data-hint="${hint}"></div>
    <textarea class="source" aria-label="${label}, Markdown" hidden></textarea>
    <p class="bad" role="alert"></p>
    <div class="ends"><span class="quiet">Ctrl+Enter saves · @ people · # stories · drop pictures</span>${onCancel ? '<button type="button" class="btn" data-no>Cancel</button>' : ''}<button type="button" class="btn primary" data-save>${save}</button></div>
    <input type="file" accept="image/*" multiple hidden></div>`;
  const q = s => host.querySelector(s), page = q('.page'), source = q('.source'), bar = q('.toolbar'), file = q('input[type=file]');
  const bad = t => { q('.bad').textContent = t; };
  let md = false, before, touched = false;

  /** An emptied text starts again as plain text, not in the style of what was there. */
  const blank = () => {
    const none = !page.textContent.trim() && !page.querySelector('img, table, li, hr, [data-task]');
    page.classList.toggle('blank', none);
    if (none && page.innerHTML !== '<p><br></p>') { page.innerHTML = '<p><br></p>'; if (page.contains(document.activeElement) || document.activeElement === page) place(page.firstChild); }
  };
  const show = h => {
    page.innerHTML = safe(prepare(h));
    page.querySelectorAll('[data-task]').forEach(t => { t.contentEditable = 'false'; });
    page.querySelectorAll('a').forEach(a => { a.removeAttribute('target'); });
    pictures(page);
    blank();
  };
  function place(node, atEnd = false) { const r = document.createRange(); r.selectNodeContents(node); r.collapse(!atEnd); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  show(html);
  before = toMarkdown(page);
  source.value = raw;
  const setMode = on => {
    md = on;
    page.hidden = on; source.hidden = !on;
    q('[data-md]').setAttribute('aria-pressed', on);
    bar.querySelectorAll('[data-tool], [data-style]').forEach(b => { b.disabled = on; });
  };
  if (draft?.raw != null || plainOnly) { source.value = draft?.raw ?? raw; setMode(true); touched = draft?.raw != null; }
  else if (draft?.html != null) { show(draft.html); touched = true; }
  if (draft) bad('This is what you wrote earlier and had not saved.');
  else if (plainOnly) bad('This text holds something only OpenProject can draw, so it is edited as Markdown.');

  const changed = () => md ? source.value !== raw : touched && toMarkdown(page) !== before;
  const note = () => { touched = true; onDraft(changed() ? (md ? { raw: source.value } : { html: htmlNow() }) : null); };
  const htmlNow = () => { const c = page.cloneNode(true); for (const i of c.querySelectorAll('img')) i.removeAttribute('src'); return [...c.childNodes].map(n => n.nodeType === 1 ? rawHtml(n) : (d => (d.append(n.cloneNode()), d.innerHTML))(document.createElement('i'))).join(''); };

  // ── Formatting ──
  document.execCommand('defaultParagraphSeparator', false, 'p');
  const run = (cmd, arg) => { page.focus(); document.execCommand(cmd, false, arg); };
  const at = tag => { const n = getSelection().anchorNode; return n && page.contains(n) ? (n.nodeType === 1 ? n : n.parentElement).closest(tag) : null; };
  const isIn = tag => { const x = at(tag); return x && page.contains(x) && x !== page ? x : null; };
  /** Text in, html out, with the browser's own undo. */
  const insert = h => run('insertHTML', h);
  const escape = s => { const d = document.createElement('i'); d.textContent = s; return d.innerHTML; };

  const tool = {
    code() { const c = isIn('code'); if (c && !c.closest('pre')) { const r = document.createRange(); r.selectNode(c); const s = getSelection(); s.removeAllRanges(); s.addRange(r); insert(escape(c.textContent)); } else { const t = String(getSelection()); insert(`<code>${escape(t || 'code')}</code>&nbsp;`); } },
    quote() { if (isIn('blockquote')) run('outdent'); else run('formatBlock', 'blockquote'); },
    pre() { const p = isIn('pre'); if (p) run('formatBlock', 'p'); else insert(`<pre><code>${escape(String(getSelection()) || '\n')}</code></pre><p><br></p>`); },
    task() {
      if (!isIn('li')) run('insertUnorderedList');
      const li = isIn('li');
      if (!li) return;
      const has = li.querySelector(':scope > [data-task]');
      if (has) has.remove(); else { const s = document.createElement('span'); s.dataset.task = ' '; s.contentEditable = 'false'; li.prepend(s); }
    },
    link() {
      const a = isIn('a'), sel = getSelection(), keep = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null, text = String(sel);
      const f = document.createElement('form');
      f.className = 'linkbox';
      f.innerHTML = `<input type="text" name="u" inputmode="url" placeholder="Paste a link, or #123" aria-label="Link" value="${escape(a?.getAttribute('href') ?? '')}"><button class="btn primary">Link</button>${a ? '<button type="button" class="btn" data-un>Remove</button>' : ''}`;
      bar.after(f);
      const back = () => { f.remove(); page.focus(); if (keep) { sel.removeAllRanges(); sel.addRange(keep); } };
      f.elements.u.focus();
      f.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); back(); } };
      f.onsubmit = e => {
        e.preventDefault(); e.stopPropagation();
        const v = f.elements.u.value.trim(), wp = /^#?(\d+)$/.exec(v)?.[1];
        back();
        if (!v) return;
        const url = wp ? `/work_packages/${wp}` : /^(https?:|mailto:|\/)/i.test(v) ? v : `https://${v}`;
        if (a) a.setAttribute('href', url); else insert(`<a href="${escape(url).replace(/"/g, '&quot;')}">${escape(text || (wp ? `#${wp}` : v))}</a>${text ? '' : '&nbsp;'}`);
        note();
      };
      f.onclick = e => { if (e.target.closest('[data-un]')) { back(); a.replaceWith(...a.childNodes); note(); } };
    },
    image() { file.click(); },
    table() { insert(`<table class="op-uc-table"><thead><tr>${'<th class="op-uc-table--cell"><br></th>'.repeat(3)}</tr></thead><tbody>${`<tr>${'<td class="op-uc-table--cell"><br></td>'.repeat(3)}</tr>`.repeat(2)}</tbody></table><p><br></p>`); },
  };
  const paintBar = () => {
    if (md || !page.contains(getSelection().anchorNode)) return;
    const on = { bold: document.queryCommandState('bold'), italic: document.queryCommandState('italic'), strikeThrough: document.queryCommandState('strikeThrough'), insertUnorderedList: !!isIn('ul'), insertOrderedList: !!isIn('ol'), code: !!isIn('code') && !isIn('pre'), quote: !!isIn('blockquote'), pre: !!isIn('pre'), link: !!isIn('a'), task: !!isIn('li')?.querySelector(':scope > [data-task]'), table: !!isIn('table') };
    bar.querySelectorAll('[data-tool]').forEach(b => { if (b.dataset.tool in on) b.setAttribute('aria-pressed', on[b.dataset.tool]); });
    q('[data-style]').value = isIn('h1, h2, h3, h4')?.tagName.toLowerCase() ?? 'p';
  };
  document.addEventListener('selectionchange', paintBar);

  bar.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });   // the selection stays in the text
  bar.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('[data-md]')) {
      bad('');
      if (!md) { if (changed()) source.value = toMarkdown(page); setMode(true); source.focus(); return; }
      if (plainOnly) return;
      if (source.value !== raw || touched) try { b.disabled = true; show(await renderMarkdown(source.value, id)); touched = true; } catch (x) { bad(`It couldn't be shown: ${x.message}`); return; } finally { b.disabled = false; }
      setMode(false); note(); page.focus();
      return;
    }
    const t = b.dataset.tool;
    page.focus();
    if (tool[t]) tool[t](); else run(t);
    if (t !== 'link' && t !== 'image') note();
    paintBar();
  });
  q('[data-style]').addEventListener('change', e => { run('formatBlock', e.target.value); note(); });

  // ── Pictures ──
  async function addPictures(files) {
    const tip = q('.ends .quiet'), was = tip.textContent;
    bad('');
    for (const f of files) {
      const say = part => { tip.textContent = `Adding the picture… ${Math.round(part * 100)}%`; };
      say(0);
      try {
        const name = !f.name || f.name === 'image.png' ? `picture-${Date.now()}.png` : f.name;
        const a = await uploadAttachment(id, new File([f], name, { type: f.type }), { onProgress: say });
        if (md) source.setRangeText(`<img class="op-uc-image" src="${a.href}" alt="">`, source.selectionStart, source.selectionEnd, 'end');
        else { insert(`<img class="op-uc-image" data-blob="${a.href}" alt=""><br>`); pictures(page); }
        note();
      } catch (x) { bad(`The picture wasn't added: ${x.message}`); }
    }
    tip.textContent = was;
  }
  file.onchange = () => { addPictures([...file.files]); file.value = ''; };
  const pics = d => [...(d?.files ?? [])].filter(f => f.type.startsWith('image/'));
  host.firstElementChild.addEventListener('paste', e => {
    const p = pics(e.clipboardData);
    if (p.length) { e.preventDefault(); addPictures(p); return; }
    if (md || e.target.closest('.linkbox')) return;
    const h = e.clipboardData.getData('text/html'), t = e.clipboardData.getData('text/plain');
    e.preventDefault();
    if (/^https?:\/\/\S+$/.test(t.trim()) && String(getSelection())) { insert(`<a href="${escape(t.trim())}">${escape(String(getSelection()))}</a>`); note(); return; }   // a link over chosen words
    if (!h || isIn('pre')) { document.execCommand('insertText', false, t); note(); return; }
    // From elsewhere: the structure stays, the looks and the foreign pictures don't.
    const d = document.createElement('div');
    d.innerHTML = safe(h);
    d.querySelectorAll('img').forEach(i => i.remove());
    d.querySelectorAll('*').forEach(x => { for (const a of [...x.attributes]) if (!/^(href|colspan|rowspan)$/.test(a.name)) x.removeAttribute(a.name); });
    d.querySelectorAll('span, font').forEach(x => x.replaceWith(...x.childNodes));
    insert(d.innerHTML); note();
  });
  // Pictures go into the text. Other files are left to the page, which adds them to the story.
  let moving = false;   // a picture of this text, dragged to another place in it
  page.addEventListener('dragstart', () => { moving = true; });
  page.addEventListener('dragend', () => { moving = false; });
  host.firstElementChild.addEventListener('drop', e => { const p = pics(e.dataTransfer); if (moving || !p.length || p.length < e.dataTransfer.files.length) return; e.preventDefault(); addPictures(p); });

  // ── People and stories ──
  mentions({ box: host.firstElementChild, page, source, people: () => people(id), personHtml, stories, storyHtml, picked: note });

  // ── Keys and text ──
  page.addEventListener('click', e => {
    const t = e.target.closest('[data-task]');
    if (t) { t.dataset.task = t.dataset.task === 'x' ? ' ' : 'x'; note(); }
    if (e.target.closest('a')) e.preventDefault();   // being edited, not followed
  });
  page.addEventListener('input', () => { blank(); note(); });
  source.addEventListener('input', note);
  host.firstElementChild.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
    else if (mod && e.key.toLowerCase() === 'k' && !md) { e.preventDefault(); tool.link(); }
    else if (e.key === 'Escape') { e.stopPropagation(); if (onCancel) cancel(); }
    else if (e.key === 'Tab' && !md && isIn('li')) { e.preventDefault(); run(e.shiftKey ? 'outdent' : 'indent'); note(); }
    else if (e.key === 'Tab' && !md && isIn('td, th')) {
      e.preventDefault();
      const cells = [...isIn('table').querySelectorAll('td, th')], i = cells.indexOf(isIn('td, th')) + (e.shiftKey ? -1 : 1);
      if (cells[i]) place(cells[i], true);
      else if (i === cells.length) { const tr = isIn('tr'), n = tr.cloneNode(true); n.querySelectorAll('td, th').forEach(c => { c.innerHTML = '<br>'; }); tr.after(n); place(n.firstElementChild); note(); }
    } else if (e.key === 'Enter' && !e.shiftKey && !md && isIn('li')?.querySelector(':scope > [data-task]')) {
      setTimeout(() => { const li = isIn('li'); if (li && !li.querySelector('[data-task]') && li.previousElementSibling?.querySelector(':scope > [data-task]')) { const s = document.createElement('span'); s.dataset.task = ' '; s.contentEditable = 'false'; li.prepend(s); note(); } });
    }
  });

  // ── Done ──
  const close = () => { document.removeEventListener('selectionchange', paintBar); onDraft(null); };
  function cancel() {   // asked on the button itself: Chrome gives a framed page no confirm()
    const b = q('[data-no]');
    if (!changed() || b.dataset.sure) { close(); onCancel(); return; }
    b.dataset.sure = '1'; b.textContent = 'Discard changes'; b.focus();
    b.onblur = () => { delete b.dataset.sure; b.textContent = 'Cancel'; };
  }
  async function commit() {
    const b = q('[data-save]');
    if (b.disabled) return;
    if (!changed()) { if (onCancel) { close(); onCancel(); } return; }
    b.disabled = true;
    try {
      let text = md ? source.value : toMarkdown(page);
      if (!md) {
        const says = async t => sameText(page, await renderMarkdown(t, id));
        if (!(await says(text))) {
          const asHtml = htmlNow();
          if (await says(asHtml)) text = asHtml;
          else { source.value = text; setMode(true); bad('OpenProject would show this a little differently, so nothing is saved yet. Here it is as Markdown: check it, then save.'); return; }
        }
      }
      await onSave(text, b);
      close();
    } catch (x) { bad(x.message); } finally { if (b.isConnected) b.disabled = false; }
  }
  q('[data-save]').onclick = commit;
  if (onCancel) q('[data-no]').onclick = cancel;
  return { page, focus: () => (md ? source : page).focus(), place };
}
