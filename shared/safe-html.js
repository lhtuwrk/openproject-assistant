// safe-html.js — OpenProject's rendered rich text (descriptions, comments), made safe to put in an extension page.

'use strict';

/** A link resolved against the backlog, kept only for web and mail schemes. */
function safeUrl(href, origin) {
  if (!href) return null;
  try {
    const u = new URL(href, `${origin}/`);
    return ['https:', 'http:', 'mailto:'].includes(u.protocol) ? u.href : null;
  } catch { return null; }
}

/**
 * Drops scripts, frames, forms, styles and handlers. Backlog pictures lose their src and get
 * data-blob instead: the page loads them with the session cookie (fetchBacklogBlob).
 * @param {string} html
 * @param {string} origin  the backlog origin
 * @returns {string}
 */
export function safeHtml(html, origin) {
  const doc = new DOMParser().parseFromString(`<div>${html ?? ''}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  root.querySelectorAll('script, style, iframe, frame, frameset, object, embed, form, input, button, select, textarea, link, meta, base, svg, math, noscript, noembed, noframes, template, title, xmp, plaintext')
    .forEach(n => n.remove());
  for (const el of root.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'srcset' || n === 'style' || n === 'id' || n === 'name') el.removeAttribute(a.name);
    }
    if (el.tagName === 'A' || el.tagName === 'AREA') {
      const url = safeUrl(el.getAttribute('href'), origin);
      if (url) el.setAttribute('href', url); else el.removeAttribute('href');
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
    if (el.tagName === 'IMG') {
      const src = el.getAttribute('src') ?? '';
      el.removeAttribute('src');
      if (src.startsWith('/') || src.startsWith(`${origin}/`)) el.dataset.blob = src;
      el.setAttribute('alt', el.getAttribute('alt') ?? '');
    }
  }
  return root.innerHTML;
}
