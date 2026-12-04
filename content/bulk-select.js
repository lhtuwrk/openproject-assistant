// bulk-select.js — checkboxes on work-package list rows plus actions on the
// checked ones from the right-click menu: Defer moves them to another version. Runs on <host>/projects/*/work_packages*.
'use strict';

if (!window.__blmBulkSelect) {
  window.__blmBulkSelect = true;

  const picked = new Set();
  // Right-clicked row: Defer acts on it alone when nothing is ticked.
  let clicked = null;
  document.addEventListener('contextmenu', e => { clicked = e.target.closest?.('tr[data-work-package-id]')?.dataset.workPackageId ?? null; }, true);
  const targets = () => picked.size ? [...picked] : clicked ? [clicked] : [];
  const slug = () => location.pathname.match(/\/projects\/([^/]+)/)?.[1];

  async function api(method, path, body) {
    const res = await fetch(path, {
      method, credentials: 'include',
      headers: { Accept: 'application/hal+json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.message ?? `HTTP ${res.status}`);
    return data;
  }

  // Version picker shown from the context menu item.
  const dlg = document.createElement('dialog');
  dlg.id = 'blm-bulk-dlg';
  // iOS and UI 2.0 both expose --g-* tokens on <html>; the Jira skin gets its own
  // values (Catppuccin Mocha when dark); with no skin, OpenProject's Primer variables.
  dlg.innerHTML = `<style>
    #blm-bulk-dlg{--b-bg:var(--g-raised,var(--overlay-bgColor,#fff));--b-text:var(--g-text,var(--fgColor-default,#1f2328));
      --b-muted:var(--g-text2,var(--fgColor-muted,#59636e));--b-line:var(--g-sep,var(--g-hairline,var(--borderColor-default,#d1d9e0)));
      --b-fill:var(--g-fill,var(--g-btn,var(--bgColor-muted,#f6f8fa)));--b-accent:var(--g-accent,var(--button-primary-bgColor-rest,#2f5fe0));
      --b-on-accent:var(--g-on-accent,#fff);--b-radius:var(--g-radius,12px);--b-font:var(--g-font,inherit);
      border:1px solid var(--b-line);border-radius:var(--b-radius);padding:20px;min-width:320px;max-width:90vw;
      background:var(--b-bg);color:var(--b-text);font:14px/1.4 var(--b-font);box-shadow:0 12px 40px rgba(0,0,0,.25)}
    html.blm-jira-wp #blm-bulk-dlg{--b-accent:#0c66e4;--b-radius:8px}
    html.blm-jira[data-blm-theme="dark"] #blm-bulk-dlg{--b-bg:#1e1e2e;--b-text:#cdd6f4;--b-muted:#a6adc8;--b-line:#45475a;
      --b-fill:#313244;--b-accent:#89b4fa;--b-on-accent:#1e1e2e}
    #blm-bulk-dlg::backdrop{background:rgba(0,0,0,.35);backdrop-filter:blur(2px)}
    #blm-bulk-dlg .n{font-weight:600}
    #blm-bulk-dlg select,#blm-bulk-dlg button{font:inherit;color:inherit;border-radius:calc(var(--b-radius) * .6);cursor:pointer}
    #blm-bulk-dlg select{width:100%;margin:12px 0 16px;padding:7px 10px;background:var(--b-fill);border:1px solid var(--b-line)}
    #blm-bulk-dlg .row{display:flex;gap:8px;justify-content:flex-end}
    #blm-bulk-dlg button{padding:6px 14px;border:1px solid var(--b-line);background:var(--b-fill)}
    #blm-bulk-dlg button.apply{background:var(--b-accent);border-color:var(--b-accent);color:var(--b-on-accent);font-weight:600}
    #blm-bulk-dlg button:disabled{opacity:.45;cursor:default}
    #blm-bulk-dlg :focus-visible{outline:2px solid var(--b-accent);outline-offset:2px}
    @keyframes blm-bulk-out{0%{background:var(--g-selected,rgba(47,95,224,.18))}40%{background:var(--g-selected,rgba(47,95,224,.18));opacity:1;transform:none}
      100%{opacity:0;transform:translateX(24px)}}
    @keyframes blm-bulk-busy{50%{background:var(--g-selected,rgba(47,95,224,.18))}}
    tr.blm-bulk-busy td{animation:blm-bulk-busy 1s ease-in-out infinite;opacity:.7;pointer-events:none}
    tr.blm-bulk-out,tr.blm-bulk-out td{animation:blm-bulk-out .6s ease-in forwards;pointer-events:none}
    @media (prefers-reduced-motion:reduce){tr.blm-bulk-out,tr.blm-bulk-out td{animation-duration:.01s}tr.blm-bulk-busy td{animation:none}}
    tr.blm-bulk-gone{display:none!important}
    .blm-bulk-cb{margin:0 6px 0 0;vertical-align:middle;cursor:pointer;accent-color:var(--g-accent,auto)}
  </style><form method="dialog"><div class="n"></div>
  <select class="ver" aria-label="Version"><option value="">Choose a version…</option></select>
  <div class="row"><button value="cancel">Cancel</button><button class="apply" value="ok" disabled>Defer</button></div></form>`;
  const $ = s => dlg.querySelector(s);
  $('.ver').addEventListener('change', () => { $('.apply').disabled = !$('.ver').value; });

  let versionsLoaded = false;
  async function loadVersions() {
    if (versionsLoaded || !slug()) return;
    versionsLoaded = true;
    try {
      const data = await api('GET', `/api/v3/projects/${slug()}/versions?pageSize=200`);
      const sel = $('.ver');
      sel.add(new Option('(none)', 'none'));
      for (const v of data._embedded.elements.filter(v => v.status !== 'closed')) sel.add(new Option(v.name, v._links.self.href));
    } catch (e) { versionsLoaded = false; console.warn('[BacklogMonitor] versions:', e); }
  }

  // A hidden row's share comes off its group's "(7)" count and off every sum it fed:
  // its group's sums row and the table's grand total.
  const NUM = /-?\d+(?:[.,]\d+)?/;
  const numOf = el => { const m = el?.textContent.trim().match(NUM); return m && /^-?\d/.test(el.textContent.trim()) ? parseFloat(m[0].replace(',', '.')) : null; };
  function addToNum(el, delta) {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const m = n.data.match(NUM);
      if (!m) continue;
      const v = Math.round((parseFloat(m[0].replace(',', '.')) + delta) * 100) / 100;
      n.data = n.data.replace(NUM, m[0].includes(',') ? String(v).replace('.', ',') : String(v));
      return;
    }
  }
  function subtractRow(row) {
    let header = row.previousElementSibling;
    while (header && !header.matches('tr.-group-header, tr[class*="group-header"]')) header = header.previousElementSibling;
    const count = header?.querySelector('.count');
    if (count) addToNum(count, -1);
    const sums = [...document.querySelectorAll('tr[class*="sums"]')].filter(tr => tr.parentElement !== row.parentElement);
    for (let n = row.nextElementSibling; n && !n.matches('tr.-group-header, tr[class*="group-header"]'); n = n.nextElementSibling) {
      if (n.matches('tr[class*="sums"]')) { sums.push(n); break; }
    }
    const cells = row.children;
    for (const sum of sums) {
      [...sum.children].forEach((td, i) => {
        // shortcut: plain numbers only ("5", "3.5 h"); durations like "1h 30m" stay stale until reload.
        const v = numOf(cells[i]);
        if (v && numOf(td) != null) addToNum(td, -v);
      });
    }
  }

  // Writes go through progress-hook.js in the page's world, so OpenProject's own
  // cache and list refresh after them, no reload needed.
  const waiters = new Map();
  let seq = 0;
  window.addEventListener('message', e => {
    if (e.source !== window || e.data?.source !== 'blm-progress-hook' || e.data.type !== 'write-result') return;
    const w = waiters.get(e.data.reqId);
    if (!w) return;
    waiters.delete(e.data.reqId);
    e.data.ok ? w.resolve() : w.reject(new Error(e.data.message || `HTTP ${e.data.status}`));
  });
  function writeVersion(id, href) {
    const reqId = `bulk${++seq}-${Date.now()}`;
    return new Promise((resolve, reject) => {
      waiters.set(reqId, { resolve, reject });
      setTimeout(() => { if (waiters.delete(reqId)) reject(new Error('no answer from the page (reload it)')); }, 60_000);
      window.postMessage({ source: 'blm-jira-skin', type: 'write-wp', reqId, id, field: 'version', href }, location.origin);
    });
  }

  async function moveToVersion() {
    const ids = targets();
    loadVersions();
    $('.n').textContent = (ids.length === 1 ? `Defer #${ids[0]} to:` : `Defer ${ids.length} selected work packages to:`);
    $('.ver').value = ''; $('.apply').disabled = true;
    dlg.showModal();
    await new Promise(r => dlg.addEventListener('close', r, { once: true }));
    if (dlg.returnValue !== 'ok') return;
    const v = $('.ver').value;
    const href = v === 'none' ? null : v;
    const rowsOf = id => document.querySelectorAll(`tr[data-work-package-id="${id}"]`);
    // Rows pulse at once while saving; each slides out as soon as its own save lands.
    // OpenProject's list exposes no way to re-query from outside, so deferred rows are
    // hidden here; hidden, not removed, since OpenProject owns those nodes.
    ids.forEach(id => rowsOf(id).forEach(row => row.classList.add('blm-bulk-busy')));
    const results = await Promise.allSettled(ids.map(id => writeVersion(id, href).then(() => {
      picked.delete(id);
      for (const row of rowsOf(id)) {
        row.classList.replace('blm-bulk-busy', 'blm-bulk-out');
        row.addEventListener('animationend', () => { row.classList.add('blm-bulk-gone'); subtractRow(row); }, { once: true });
      }
    }, err => { rowsOf(id).forEach(row => row.classList.remove('blm-bulk-busy')); throw err; })));
    const failed = results.flatMap((r, i) => r.status === 'rejected' ? [`#${ids[i]}: ${r.reason.message}`] : []);
    document.querySelectorAll('.blm-bulk-cb').forEach(cb => { cb.checked = picked.has(cb.closest('tr')?.dataset.workPackageId); });
    if (failed.length) alert(`Some work packages were not deferred:\n${failed.join('\n')}`);
  }


  // Adds our items to the top of OpenProject's work-package context menu, cloned from
  // one of its own items so they look native under every skin.
  function extendMenu(menu) {
    const n = targets().length;
    if (!n || menu.querySelector('.blm-bulk-item')) return;
    const sample = menu.querySelector('li a')?.closest('li');
    if (!sample) return;
    const close = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    const items = [
      [n > 1 ? `Defer ${n} selected…` : 'Defer…', moveToVersion],
    ].map(([label, run]) => {
      const li = sample.cloneNode(true);
      li.classList.add('blm-bulk-item');
      const a = li.querySelector('a');
      a.removeAttribute('href');
      // Keep OpenProject's item layout: swap the title, drop the icon.
      const title = [...a.querySelectorAll('span')].find(sp => !sp.closest('op-icon, .icon, [class*="icon-"]'));
      a.querySelectorAll('op-icon, i, svg').forEach(i => i.remove());
      if (title) title.textContent = label; else a.textContent = label;
      a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); close(); run(); });
      return li;
    });
    items[items.length - 1].style.borderBottom = '1px solid rgba(128,128,128,.35)';
    sample.parentElement.prepend(...items);
  }

  function decorate() {
    if (!document.body.contains(dlg)) document.body.append(dlg);
    const menu = document.getElementById('work-package-context-menu');
    if (menu) extendMenu(menu);
    for (const row of document.querySelectorAll('tr[data-work-package-id]')) {
      if (row.querySelector('.blm-bulk-cb')) continue;
      const id = row.dataset.workPackageId;
      if (!/^\d+$/.test(id)) continue;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'blm-bulk-cb';
      cb.setAttribute('aria-label', `Select #${id}`);
      cb.checked = picked.has(id);
      cb.addEventListener('click', e => e.stopPropagation()); // don't open the split view
      cb.addEventListener('change', () => { cb.checked ? picked.add(id) : picked.delete(id); loadVersions(); });
      row.querySelector('td')?.prepend(cb);
    }
  }

  let t;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(decorate, 30); })
    .observe(document.documentElement, { childList: true, subtree: true });
  decorate();
}
