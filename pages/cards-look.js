// cards-look.js — the reader's background colour for the pages of the Cards style (Settings → Background colour), and
// the Cards look for the Burndown page while it is open over them (viewer.html?look=cards, from worklist.js).
// A classic script in <head>: what it sets is there before the first paint.

'use strict';

/** A hex, or anything else for the usual blue. cards-tokens.css takes only its hue and some of its strength. */
globalThis.blmCardsTint = hex => {
  const root = document.documentElement, on = /^#[0-9a-f]{6}$/i.test(hex ?? ''), rgb = on ? hex.match(/[0-9a-f]{2}/gi).map(h => parseInt(h, 16)) : [];
  if (on) root.dataset.bg = Math.max(...rgb) - Math.min(...rgb) < 24 ? 'grey' : 'colour'; else delete root.dataset.bg;
  root.style.setProperty('--tint', on ? hex : '');
};

{
  const q = new URLSearchParams(location.search);
  if (q.get('look') === 'cards') {
    document.documentElement.classList.add('cards', 'embedded');   // before the first layout: the side rail's room would shrink away under the chart
    globalThis.blmCardsTint(q.get('bg'));
    document.write('<link rel="stylesheet" href="cards-tokens.css"><link rel="stylesheet" href="viewer-cards.css">');
  }
}
