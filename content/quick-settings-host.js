// quick-settings-host.js — the right-hand drawer for extension pages.
//
// Runs on: every http(s) page (top frame only). Does nothing until the popup's
// settings button sends { type: 'blm-quick-settings' } — page scripts can't send
// extension messages, so a site can't open it. The drawer is an iframe of an
// extension page inside a closed shadow root; it closes on ×, Escape, or a
// click on the dimmed page behind it. Chrome's own side panel can't be placed on
// the right by an extension (that's a browser setting), hence this drawer.
// content.js opens the Burndown chart through globalThis.blmOpenDrawer, which lives
// in the extension's isolated world and is invisible to page scripts.
//
// Over the Cards pages (content/native-boot.js) the drawer is a sheet like the story's: it
// floats, springs in, is loaded while the pointer is on its button, and is kept when closed.

(() => {
  'use strict';

  if (window.top !== window) return;   // loaded as a classic script by the dashboard pages, whose drawer iframes must not open their own

  let host = null;
  let kept = null;   // { host, src, frame, back }: the Cards sheet, open or waiting to be opened again

  function close() {
    if (!host) return;
    const h = host;
    host = null;
    h.dataset.open = 'false';
    if (h === kept?.host) { h.inert = true; kept.back?.focus?.(); return; }
    setTimeout(() => h.remove(), 200);
  }

  /**
   * `sheet`, over a Cards page: { canvas, spring, dark, warm }: its background colour, its easing ('' to stand still),
   * its theme; warm only loads the page inside, out of sight, for the openDrawer() that is likely to follow.
   */
  function openDrawer(src, label, width, sheet = null) {
    if (sheet?.warm && (host || kept?.src === src)) return;
    if (host) { close(); return; }                       // the opener toggles
    if (sheet && kept?.src === src && kept.host.isConnected) { showKept(); return; }
    if (sheet) kept?.host.remove();
    const el = document.createElement('div');
    el.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647;';
    const root = el.attachShadow({ mode: 'closed' });
    // Dark on a dark dashboard page (data-theme) or a dark Jira-style backlog (data-blm-theme).
    const { theme, blmTheme } = document.documentElement.dataset;
    const dark = sheet ? sheet.dark : theme === 'dark' || blmTheme === 'dark';
    root.innerHTML = `
      <style>
        .scrim { position: fixed; inset: 0; background: ${dark ? 'rgba(17, 17, 27, 0.6)' : 'rgba(9, 30, 66, 0.25)'}; opacity: 0;
          transition: opacity 180ms cubic-bezier(0.2, 0, 0, 1); }
        .drawer { position: fixed; top: 0; right: 0; height: 100vh; width: min(${width}, 100vw);
          box-shadow: ${dark ? '-8px 0 24px rgba(17, 17, 27, 0.6)' : '-8px 0 24px rgba(9, 30, 66, 0.18)'}; transform: translateX(100%);
          transition: transform 200ms cubic-bezier(0.2, 0, 0, 1); background: transparent; }
        iframe { border: 0; width: 100%; height: 100%; display: block; color-scheme: normal; }
        :host([data-open="true"]) .scrim { opacity: 1; }
        :host([data-open="true"]) .drawer { transform: none; }
        .drawer.sheet { top: 10px; right: 10px; height: calc(100vh - 20px); width: min(${width}, calc(100vw - 20px)); overflow: clip; border-radius: 28px; will-change: transform, opacity;
          box-shadow: 0 0 0 1px ${dark ? 'rgba(200, 215, 255, .12)' : 'rgba(28, 44, 92, .08)'}, 0 24px 80px rgba(12, 16, 30, ${dark ? .7 : .34}); opacity: .005; transform: translateX(44%);
          transition: transform 240ms cubic-bezier(.4, 0, 1, 1), opacity 200ms cubic-bezier(.4, 0, 1, 1); }   /* no scale: the frame inside would be drawn anew for every size */
        .scrim:has(+ .sheet) { background: rgba(12, 16, 30, ${dark ? .55 : .3}); transition: opacity 240ms ease-out; }
        :host([data-open="true"]) .sheet { opacity: 1; transition: transform 540ms var(--spring), opacity 160ms ease-out; }
        .still, .scrim:has(+ .still) { transition: none !important; }
        @media (prefers-reduced-motion: reduce) { .scrim, .drawer { transition: none !important; } }
      </style>
      <div class="scrim"></div>
      <div class="drawer" role="dialog"></div>`;
    const drawer = root.querySelector('.drawer');
    if (sheet) {
      drawer.classList.add('sheet');
      drawer.classList.toggle('still', !sheet.spring);
      drawer.style.setProperty('--spring', sheet.spring || 'linear');
      drawer.style.backgroundColor = sheet.canvas;   // what is seen until the page inside has painted
    }
    drawer.setAttribute('aria-label', label);
    const frame = document.createElement('iframe');
    frame.title = label;
    frame.src = src;
    drawer.append(frame);
    root.querySelector('.scrim').addEventListener('click', close);
    document.documentElement.append(el);
    if (sheet) {
      kept = { host: el, src, frame, loaded: false, back: null };
      const mine = kept;
      frame.addEventListener('load', () => { mine.loaded = true; if (host === el) tellOpen(); });
      el.inert = true;   // drawn, though nobody can see it (.005): hidden or at 0, its first frame would come while it slides in
      if (!sheet.warm) requestAnimationFrame(() => requestAnimationFrame(() => { if (kept === mine && !host) showKept(); }));
    } else {
      host = el;
      requestAnimationFrame(() => requestAnimationFrame(() => { if (host) host.dataset.open = 'true'; }));
      frame.addEventListener('load', () => frame.focus());
    }

    // The panel asks to close (× or Escape). Only a message from the panel itself
    // counts: its frame's window and its extension origin, never the host page.
    const panelOrigin = `chrome-extension://${chrome.runtime.id}`;   // not frame.src's: with use_dynamic_url that is a one-time id
    const onMessage = e => {
      if (!frame.contentWindow || e.source !== frame.contentWindow || e.origin !== panelOrigin) return;
      if (e.data?.type !== 'blm-drawer-close') return;
      if (!sheet) window.removeEventListener('message', onMessage);
      close();
    };
    window.addEventListener('message', onMessage);
  }

  function showKept() {
    host = kept.host;
    kept.back = document.activeElement;
    host.inert = false;
    host.dataset.open = 'true';
    if (kept.loaded) tellOpen();
  }
  /** The page inside may do now what it leaves alone while it is only loaded: follow a new version, fetch its history. */
  function tellOpen() {
    kept.frame.contentWindow?.postMessage({ type: 'blm-drawer-open' }, `chrome-extension://${chrome.runtime.id}`);
    kept.frame.focus();
  }

  globalThis.blmOpenDrawer = openDrawer;

  document.addEventListener('keydown', e => { if (e.key === 'Escape' && host) close(); });

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'blm-quick-settings') return;
    openDrawer(chrome.runtime.getURL('pages/sidepanel.html') + '?embedded=1', 'Quick settings', '380px');
    reply({ ok: true });
  });
})();
