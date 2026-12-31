// native-boot.js — the "Cards" style (Settings → Appearance → Style, __blm_native).
//
// Registered by background.js on the whole backlog host, only while that style is on. On the pages
// we have our own version of (ROUTE) it stops OpenProject's page before any of its scripts
// run, and shows pages/worklist.html in a full-window frame instead. The address bar keeps
// OpenProject's own URLs: the frame asks this script to push them, and Back / Forward are
// passed on to it. Every other page (Gantt, boards, wiki…) is left alone, except that
// a click there on a link to a list loads the page for real, so this script gets to run.
//
// sessionStorage 'blm-native-off' in this tab: our page couldn't show this one (signed out, frame
// blocked), so OpenProject's gets the next load. Used up by it.

(() => {
  'use strict';
  if (window.top !== window || globalThis.__blmNativeBoot) return;
  globalThis.__blmNativeBoot = true;

  const OFF = 'blm-native-off';
  const READY_MS = 8000;
  // Lists with their split view, full story pages, Backlogs, the notification centre, the project list.
  const ROUTE = /^((\/projects\/[^/]+)?\/work_packages(\/(details\/)?\d+(\/(overview|activity|files|relations|watchers))?)?|\/projects\/[^/]+\/backlogs|\/notifications(\/details\/\d+(\/[a-z_]+)?)?|\/projects)\/?$/;
  // Any other parameter (query_props = unsaved filters, name = a built-in view) is one we can't read. `story` is ours, on Backlogs.
  const isOurs = u => u.origin === location.origin && ROUTE.test(u.pathname) && [...u.searchParams.keys()].every(k => k === 'query_id' || k === 'story');
  const here = isOurs(new URL(location.href));

  const off = sessionStorage.getItem(OFF);
  sessionStorage.removeItem(OFF);
  if (off || !here) {
    addEventListener('click', e => {
      if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const a = e.target.closest?.('a[href]');
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || !isOurs(new URL(a.href, location.href))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      location.assign(a.href);
    }, true);
    return;
  }

  function showOriginal() {
    sessionStorage.setItem(OFF, '1');
    location.reload();
  }

  // Replaces the document while it is still arriving: its parser is dropped, so no script of it runs.
  // Not window.stop(): that also ends the scripts, but Chrome then never paints the page.
  document.open();
  document.write('<!DOCTYPE html><html lang="en"><head><link rel="icon" href="/favicon.ico"></head><body style="margin: 0"></body></html>');
  document.close();

  const frame = document.createElement('iframe');
  frame.title = 'Work packages';
  frame.src = `${chrome.runtime.getURL('pages/worklist.html')}?u=${encodeURIComponent(location.pathname + location.search)}`;
  frame.style.cssText = 'position: fixed; inset: 0; width: 100%; height: 100%; border: 0; z-index: 1000; color-scheme: normal';
  document.body.append(frame);

  // The frame's address carries a one-time id (use_dynamic_url); its messages come from the real one.
  const frameOrigin = `chrome-extension://${chrome.runtime.id}`;
  const slow = setTimeout(showOriginal, READY_MS);

  addEventListener('message', e => {
    if (e.source !== frame.contentWindow || e.origin !== frameOrigin) return;
    const m = e.data ?? {};
    if (m.type === 'ready') { clearTimeout(slow); frame.focus(); }
    if (m.type === 'title') document.title = String(m.title);
    if (m.type === 'original') showOriginal();
    if (m.type === 'settings') globalThis.blmOpenDrawer?.(`${chrome.runtime.getURL('pages/sidepanel.html')}?embedded=1`, 'Quick settings', '380px');
    // The Burndown drawer lives in this world (content/quick-settings-host.js), over the frame.
    if (m.type === 'burndown') globalThis.blmOpenDrawer?.(`${chrome.runtime.getURL('pages/viewer.html')}?${new URLSearchParams(String(m.params))}`, 'Burndown chart', '1180px', { canvas: String(m.canvas), spring: String(m.spring), dark: m.dark === true, warm: m.warm === true });
    if (m.type === 'url') {
      const u = new URL(String(m.path), location.origin);
      if (isOurs(u) && u.href !== location.href) history[m.replace ? 'replaceState' : 'pushState'](null, '', u.pathname + u.search);
    }
  });
  addEventListener('popstate', () => frame.contentWindow?.postMessage({ type: 'pop', path: location.pathname + location.search }, frameOrigin));
})();
