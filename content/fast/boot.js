// boot.js — the fast pages of the Jira style and of OpenProject's own look (Settings → Appearance → Fast pages, __blm_jira_fast).
//
// Registered by background.js on the whole backlog host, before the other scripts, only while Jira
// style or OpenProject's own look (skin "none") is chosen and that switch is on. On the pages we have our own version of (ROUTE) it stops OpenProject's
// page before any of its scripts run and hands over to app.js, which draws the same page, with the same
// class names and OpenProject's own style sheets, without its Angular app. jira-skin.js, content.js and
// the others then work on it as they do on the original, so it looks and behaves the same.
//
// What we have no version of opens OpenProject's own page, in the same look: app.js leaves in
// sessionStorage OFF ("this tab's next load is the original") and CLICK (what to press there once it is in).

(() => {
  'use strict';
  if (window.top !== window || globalThis.__blmFastBoot) return;
  globalThis.__blmFastBoot = true;

  const OFF = 'blm-fast-off', CLICK = 'blm-fast-click';
  const BACKLOGS = /^\/projects\/[^/]+\/backlogs\/?$/;   // written whole by the server: only its scripts are ours, see backlogs.js
  // Lists with their split view, and full story pages. "new" and "copy" are forms of OpenProject's own.
  const ROUTE = /^(\/projects\/[^/]+)?\/work_packages(\/(details\/)?\d+(\/(overview|activity|files|relations|watchers))?)?\/?$/;
  const PARAMS = new Set(['query_id', 'query_props']);
  /** A Gantt chart, cards or a baseline in the address: only OpenProject draws those. */
  function plain(props) {
    if (!props) return true;
    try { const p = JSON.parse(props); return !p.tv && (!p.dr || p.dr === 'list') && !p.ts; } catch { return false; }
  }
  const isOurs = u => u.origin === location.origin && ROUTE.test(u.pathname) && [...u.searchParams.keys()].every(k => PARAMS.has(k)) && plain(u.searchParams.get('query_props'));
  globalThis.__blmFastRoute = isOurs;

  const backlogs = BACKLOGS.test(location.pathname);

  const off = sessionStorage.getItem(OFF), press = sessionStorage.getItem(CLICK);
  sessionStorage.removeItem(OFF);
  sessionStorage.removeItem(CLICK);

  if (off || !(backlogs || isOurs(new URL(location.href)))) {
    // A link from here to a page of ours loads it for real, so that this script gets to run on it.
    addEventListener('click', e => {
      if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const a = e.target.closest?.('a[href]');
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.closest('.op-app-menu--dropdown, [data-wp-state]')) return;
      const to = new URL(a.href, location.href);
      // On the original of such a page OpenProject follows its links itself; the menus lead back to ours.
      if (!isOurs(to) || (ROUTE.test(location.pathname) && !a.closest('#main-menu, .op-app-header'))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      location.assign(to.href);
    }, true);
    if (press) {
      const until = Date.now() + 20_000, look = setInterval(() => {
        const el = document.querySelector(press);
        if (el) el.click();
        if (el || Date.now() > until) clearInterval(look);
      }, 150);
    }
    return;
  }

  // OpenProject's html still arrives, with its bar, side menu and style sheets; none of its scripts may run
  // on it, or be loaded. The rule can't be taken back, which is why the original is always a new page load.
  // Our own scripts aren't the page's and are not held by it. (Replacing the document instead would lose
  // the other content scripts: Chrome doesn't run those still due at document_start on the new one.)
  const head = document.createElement('head'), rule = document.createElement('meta');
  rule.httpEquiv = 'Content-Security-Policy';
  rule.content = "script-src 'none'; object-src 'none'; base-uri 'self'";
  head.append(rule);
  document.documentElement.append(head);
  head.remove();

  globalThis.__blmFast = true;
  document.documentElement.classList.add('blm-fast');   // for base.css

  /** OpenProject's own page instead; `click` is pressed there once it is in. */
  globalThis.blmFastOriginal = (click, href) => {
    sessionStorage.setItem(OFF, '1');
    if (click) sessionStorage.setItem(CLICK, click);
    if (href && href !== location.href) location.assign(href); else location.reload();
  };
  import(chrome.runtime.getURL(`content/fast/${backlogs ? 'backlogs' : 'app'}.js`)).catch(e => { console.warn('[blm] fast page:', e); globalThis.blmFastOriginal(); });
})();
