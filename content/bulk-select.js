// bulk-select.js — a bar over the selected work-package list rows (Ctrl/Shift+click): Move to another
// version, Resolve, add a release to Fixed in version. The right-click menu offers Defer (a move) too. With Jira style, a row can also be dragged: within its group to change its place, onto another status group to change its status too. Runs on <host>/projects/*/work_packages*.
'use strict';

if (!window.__blmBulkSelect) {
  window.__blmBulkSelect = true;

  // The selection is OpenProject's own (click, Ctrl/Cmd+click, Shift+click). Rows hidden by a
  // filter or a collapsed group are left out of it, so nothing unseen gets changed.
  const picked = new Set();
  let byKeys = false;   // selected with Ctrl/Shift: then a single row is enough for the bar
  const inDetails = el => el.closest('.work-packages--details, .work-packages--show-view');
  function readPicked() {
    picked.clear();
    for (const row of document.querySelectorAll('tr[data-work-package-id].-checked:not(.blm-bulk-out, .blm-bulk-gone)')) {
      const id = row.dataset.workPackageId;
      if (/^\d+$/.test(id) && row.getClientRects().length && !inDetails(row)) picked.add(id);
    }
  }
  /** Empties the selection with OpenProject's own shortcut, which opens nothing. */
  function unpick() {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', code: 'KeyD', keyCode: 68, which: 68, ctrlKey: true, bubbles: true }));
    picked.clear();
  }
  // Right-clicked row: Defer acts on it alone when nothing is selected.
  let clicked = null;
  document.addEventListener('contextmenu', e => { clicked = e.target.closest?.('tr[data-work-package-id]')?.dataset.workPackageId ?? null; }, true);
  const targets = () => { readPicked(); return picked.size ? [...picked] : clicked ? [clicked] : []; };
  // With Ctrl/Shift, a click on a value selects its row too, instead of opening the editor.
  document.addEventListener('click', e => {
    if (!e.target.closest?.('tr[data-work-package-id]')) return;
    byKeys = e.ctrlKey || e.metaKey || e.shiftKey;
    setTimeout(syncPicked);
    const field = byKeys && e.target.closest('.inline-edit--display-field');
    if (!field || inDetails(field) || e.target.closest('a')) return;
    e.preventDefault(); e.stopPropagation();
    field.closest('td').dispatchEvent(new MouseEvent('click', e));
  }, true);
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
    :is(#blm-bulk-dlg,#blm-bulk-edit){--b-bg:var(--g-raised,var(--overlay-bgColor,#fff));--b-text:var(--g-text,var(--fgColor-default,#1f2328));
      --b-muted:var(--g-text2,var(--fgColor-muted,#59636e));--b-line:var(--g-sep,var(--g-hairline,var(--borderColor-default,#d1d9e0)));
      --b-fill:var(--g-fill,var(--g-btn,var(--bgColor-muted,#f6f8fa)));--b-accent:var(--g-accent,var(--button-primary-bgColor-rest,#2f5fe0));
      --b-on-accent:var(--g-on-accent,#fff);--b-radius:var(--g-radius,12px);--b-font:var(--g-font,inherit);
      border:1px solid var(--b-line);border-radius:var(--b-radius);padding:20px;min-width:320px;max-width:90vw;
      background:var(--b-bg);color:var(--b-text);font:14px/1.4 var(--b-font);box-shadow:0 12px 40px rgba(0,0,0,.25)}
    html.blm-jira-wp :is(#blm-bulk-dlg,#blm-bulk-edit){--b-accent:#0c66e4;--b-radius:8px}
    html.blm-jira[data-blm-theme="dark"] :is(#blm-bulk-dlg,#blm-bulk-edit){--b-bg:#1e1e2e;--b-text:#cdd6f4;--b-muted:#a6adc8;--b-line:#45475a;
      --b-fill:#313244;--b-accent:#89b4fa;--b-on-accent:#1e1e2e}
    :is(#blm-bulk-dlg,#blm-bulk-edit)::backdrop{background:rgba(0,0,0,.35);backdrop-filter:blur(2px)}
    :is(#blm-bulk-dlg,#blm-bulk-edit) .n{font-weight:600}
    :is(#blm-bulk-dlg,#blm-bulk-edit) select,:is(#blm-bulk-dlg,#blm-bulk-edit) button{font:inherit;color:inherit;border-radius:calc(var(--b-radius) * .6);cursor:pointer}
    :is(#blm-bulk-dlg,#blm-bulk-edit) select{width:100%;margin:12px 0 16px;padding:7px 10px;background:var(--b-fill);border:1px solid var(--b-line)}
    :is(#blm-bulk-dlg,#blm-bulk-edit) .row{display:flex;gap:8px;justify-content:flex-end}
    :is(#blm-bulk-dlg,#blm-bulk-edit) button{padding:6px 14px;border:1px solid var(--b-line);background:var(--b-fill)}
    :is(#blm-bulk-dlg,#blm-bulk-edit) button.apply{background:var(--b-accent);border-color:var(--b-accent);color:var(--b-on-accent);font-weight:600}
    :is(#blm-bulk-dlg,#blm-bulk-edit) button:disabled{opacity:.45;cursor:default}
    :is(#blm-bulk-dlg,#blm-bulk-edit) :focus-visible{outline:2px solid var(--b-accent);outline-offset:2px}
    @keyframes blm-bulk-out{0%{background:var(--g-selected,rgba(47,95,224,.18))}40%{background:var(--g-selected,rgba(47,95,224,.18));opacity:1;transform:none}
      100%{opacity:0;transform:translateX(24px)}}
    @keyframes blm-bulk-busy{50%{background:var(--g-selected,rgba(47,95,224,.18))}}
    tr.blm-bulk-busy td{animation:blm-bulk-busy 1s ease-in-out infinite;opacity:.7;pointer-events:none}
    tr.blm-bulk-out,tr.blm-bulk-out td{animation:blm-bulk-out .6s ease-in forwards;pointer-events:none}
    @media (prefers-reduced-motion:reduce){tr.blm-bulk-out,tr.blm-bulk-out td{animation-duration:.01s}tr.blm-bulk-busy td{animation:none}}
    tr.blm-bulk-gone{display:none!important}
    /* The title opens the story (content.js): a hand, and none of the edit cues (border, the skins' fill) but for keyboard focus, where Enter renames. */
    tr[data-work-package-id]>td.subject .inline-edit--display-field:not(#blm-x, :focus-visible, .work-packages--details *, .work-packages--show-view *){
      cursor:pointer!important;color:inherit!important;border-color:transparent!important;background:transparent!important;box-shadow:none!important}
    /* OpenProject stretches an empty value's "-" over the whole column; the rest of the cell should open the story. (The Jira skin's "Unassigned" is wider than 100px, Story Points can be narrower.)
       Times and dates are left out: OpenProject lays their empty values out differently. */
    tr[data-work-package-id]>td:is(.assignee,.responsible,.status,.priority,.version,.category,.storyPoints,[class*="customField"]) .inline-edit--display-field.-placeholder:not(#blm-x, .work-packages--details *, .work-packages--show-view *){
      box-sizing:border-box!important;width:fit-content!important;min-width:min(100px,100%)!important}
    #blm-bulk-edit{width:460px}
    #blm-bulk-edit .fields{display:grid;grid-template-columns:1fr 1fr;gap:10px 12px;margin:14px 0 16px}
    #blm-bulk-edit label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--b-muted)}
    #blm-bulk-edit :is(select,input){width:100%;box-sizing:border-box;height:34px;margin:0;padding:0 8px;font:inherit;color:var(--b-text);
      background:var(--b-fill);border:1px solid var(--b-line);border-radius:calc(var(--b-radius) * .6)}
    #blm-bulk-edit .err:not(:empty){color:#e5484d;margin:0 0 10px}
    html:is([data-blm-ios-theme="dark"],[data-blm-theme="dark"],[data-blm-ui2-theme="dark"]) #blm-bulk-edit{color-scheme:dark}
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

  async function moveToVersion(verb = 'Defer') {
    const ids = targets();
    loadVersions();
    $('.n').textContent = (ids.length === 1 ? `${verb} #${ids[0]} to:` : `${verb} ${ids.length} selected work packages to:`);
    $('.apply').textContent = verb;
    $('.ver').value = ''; $('.apply').disabled = true;
    dlg.returnValue = '';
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
    renderBar();
    if (failed.length) alert(`Some work packages were not moved:\n${failed.join('\n')}`);
  }

  // ─── Bulk bar: Resolve and Fixed in version ─────────────────────────────────

  /** Resolves with the write's reply ({ skipped } when nothing needed changing). */
  function writeWp(payload) {
    const reqId = `bulk${++seq}-${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (waiters.delete(reqId)) reject(new Error('no answer from the page (reload it)')); }, 60_000);
      waiters.set(reqId, { resolve: r => { clearTimeout(timer); resolve(r); }, reject: e => { clearTimeout(timer); reject(e); } });
      window.postMessage({ source: 'blm-jira-skin', type: 'write-wp', reqId, ...payload }, location.origin);
    });
  }

  /** The href of Resolved among the statuses this work package may move to, or null. */
  async function resolvedHref(id) {
    const { lockVersion } = await api('GET', `/api/v3/work_packages/${id}`);
    const form = await api('POST', `/api/v3/work_packages/${id}/form`, { lockVersion });
    const st = form?._embedded?.schema?.status;
    const allowed = st?._embedded?.allowedValues ?? st?._links?.allowedValues ?? [];
    const hit = allowed.find(v => /^resolved$/i.test(String(v.name ?? v.title ?? '').trim()));
    return hit?._links?.self?.href ?? hit?.href ?? null;
  }

  /** Runs one write per picked row, then says how many were done, skipped or refused. */
  async function bulkRun(label, work, ids, hint = '. Reload to see it in the list.') {
    if (!ids) { readPicked(); ids = [...picked]; }
    if (busy || !ids.length) return;
    busy = `${label}…`; renderBar();
    let ok = 0, skipped = 0; const failed = [];
    for (const id of ids) {
      try { (await work(id)) === false ? skipped++ : ok++; } catch (e) { failed.push(`#${id}: ${e.message}`); }
    }
    busy = ''; fixedOpen = false;
    unpick();
    note = `${label}: ${ok} done${skipped ? `, ${skipped} skipped` : ''}${failed.length ? `, ${failed.length} failed (${failed[0]})` : ''}${ok ? hint : ''}`;
    renderBar();
    setTimeout(() => { note = ''; renderBar(); }, 12_000);
  }

  const releaseList = text => [...new Set(String(text ?? '').split(',').map(x => x.trim()).filter(Boolean))];
  // Same rule as sprintIndexForName in shared/sprint.js.
  const sprintIndex = name => {
    const m = /(?:^|\D)(\d{4}|\d{2})\.(\d{1,2})\.([ABC])(?![A-Za-z0-9])/i.exec(String(name ?? ''));
    return !m || +m[2] < 1 || +m[2] > 12 ? null : Math.ceil((Date.UTC(2000 + +m[1] % 100, +m[2] - 1, 1) - Date.UTC(2026, 3, 23)) / (14 * 86400000)) + 'ABC'.indexOf(m[3].toUpperCase());
  };
  /** The release the sprint named on this page ships, from the Settings anchor; '' when unknown. */
  async function sprintRelease() {
    const cfg = (await chrome.storage.local.get('__blm_fixed_version_cfg')).__blm_fixed_version_cfg;
    const at = sprintIndex(document.querySelector('h1, .toolbar-container, [class*="toolbar-title"]')?.textContent);
    const base = sprintIndex(cfg?.sprint);
    const m = /^\s*(\d+)\.(\d+)\s*$/.exec(String(cfg?.version ?? ''));
    if (at == null || base == null || !m || +m[2] + at - base < 0) return '';
    return `${m[1]}.${String(+m[2] + at - base).padStart(m[2].length, '0')}`;
  }

  let busy = '', note = '', fixedOpen = false, fixedVal = '';
  const bar = document.createElement('div');
  bar.id = 'blm-bulk-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Bulk actions');
  bar.innerHTML = `<style>
    #blm-bulk-bar{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:10000;display:none;align-items:center;gap:8px;flex-wrap:wrap;
      max-width:92vw;padding:8px 12px;border-radius:var(--g-radius,12px);border:1px solid var(--g-accent,#2f5fe0);
      background:var(--g-raised,#fff);color:var(--g-text,#1f2328);font:14px/1.3 var(--g-font,inherit);box-shadow:0 8px 28px rgba(0,0,0,.25)}
    html.blm-jira[data-blm-theme="dark"] #blm-bulk-bar{background:#1e1e2e;color:#cdd6f4;border-color:#89b4fa}
    #blm-bulk-bar button,#blm-bulk-bar input{font:inherit;color:inherit;padding:5px 12px;border-radius:8px;border:1px solid rgba(128,128,128,.45);background:rgba(128,128,128,.12)}
    #blm-bulk-bar button{cursor:pointer;padding:6px 14px}
    #blm-bulk-bar .btns{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}
    #blm-bulk-bar button.go{background:var(--g-accent,#2f5fe0);border-color:var(--g-accent,#2f5fe0);color:var(--g-on-accent,#fff);font-weight:600}
    #blm-bulk-bar input{width:9ch;cursor:text}
    #blm-bulk-bar .msg{margin-inline-end:6px}
    #blm-bulk-bar :focus-visible{outline:2px solid var(--g-accent,#2f5fe0);outline-offset:2px}
  </style><span class="msg"></span><span class="btns"></span>`;

  let shownPick = '';
  /** Repaints the bar only when the selection changes: a repaint would wipe a half-typed release. */
  function syncPicked() {
    readPicked();
    const now = `${byKeys}|${[...picked]}`;
    if (now === shownPick) return;
    shownPick = now; fixedOpen = false;
    renderBar();
  }

  function renderBar() {
    const n = picked.size > 1 || byKeys ? picked.size : 0;
    if (!bar.isConnected) document.body.append(bar);
    const $b = s => bar.querySelector(s);
    bar.style.display = n || note || busy ? 'flex' : 'none';
    $b('.msg').textContent = busy || (!n ? note : fixedOpen ? `Add to Fixed in version of ${n}:` : `${n} selected`);
    const btns = $b('.btns');
    btns.textContent = '';
    if (busy || !n) return;
    const mk = (label, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; if (cls) b.className = cls; b.addEventListener('click', fn); btns.append(b); return b; };
    if (fixedOpen) {
      const inp = document.createElement('input');
      inp.value = fixedVal; inp.placeholder = 'e.g. 2.48'; inp.spellcheck = false; inp.setAttribute('aria-label', 'Release');
      inp.addEventListener('input', () => { fixedVal = inp.value; });
      const add = () => {
        const list = releaseList(inp.value);
        if (list.length) bulkRun('Fixed in version', id => writeWp({ id, field: 'fixedIn', add: list }).then(r => r.skipped ? false : undefined));
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } else if (e.key === 'Escape') { fixedOpen = false; renderBar(); } });
      btns.append(inp);
      mk('Add', add, 'go'); mk('Cancel', () => { fixedOpen = false; renderBar(); });
      inp.focus(); inp.select();
      return;
    }
    mk('Change…', openEdit, 'go');
    mk('Move…', () => moveToVersion('Move'));
    mk('Resolve', () => bulkRun('Resolve', async id => {
      const href = await resolvedHref(id);
      if (!href) return false;
      await writeWp({ id, field: 'status', href });
    }));
    mk('Fixed in…', async () => { fixedOpen = true; fixedVal = ''; renderBar(); fixedVal = await sprintRelease().catch(() => ''); renderBar(); });
    mk('Clear', () => { unpick(); fixedOpen = false; renderBar(); });
  }


  const closeMenu = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));

  // ─── Bulk change: one popup for the selection, in place of OpenProject's Bulk edit page ───
  const edit = document.createElement('dialog');
  edit.id = 'blm-bulk-edit';
  const keep = '<option value="">Keep</option>';
  edit.innerHTML = `<form method="dialog"><div class="n"></div><div class="fields">
    <label>Status<select name="status">${keep}</select></label>
    <label>Assignee<select name="assignee">${keep}</select></label>
    <label>Priority<select name="priority">${keep}</select></label>
    <label>Version<select name="version">${keep}</select></label>
    <label>Story points<input name="storyPoints" type="number" min="0" max="1000" step="1" placeholder="Keep"></label>
    <label>Add label<input name="labelAdd" pattern="[\\w .,\\-]*" placeholder="Keep" spellcheck="false"></label>
    <label>Add to Fixed in version<input name="fixedIn" pattern="[\\w .,\\-]*" placeholder="Keep" spellcheck="false"></label>
  </div><p class="err" role="alert"></p>
  <div class="row"><button type="button" class="cancel">Cancel</button><button class="apply" value="ok" disabled>Apply</button></div></form>`;
  const editForm = edit.querySelector('form');
  const changesOf = () => [...new FormData(editForm)].map(([k, v]) => [k, v.trim()]).filter(([, v]) => v);
  editForm.addEventListener('input', () => { edit.querySelector('.apply').disabled = !changesOf().length; });
  edit.querySelector('.cancel').addEventListener('click', () => edit.close());
  edit.addEventListener('keydown', e => e.stopPropagation());   // typing must not reach the page's shortcuts

  async function fillChoices() {
    const list = async path => (await api('GET', path))._embedded.elements;
    const [statuses, priorities, people, versions] = await Promise.all([
      list('/api/v3/statuses'), list('/api/v3/priorities'),
      list(`/api/v3/projects/${slug()}/available_assignees?pageSize=500`),
      list(`/api/v3/projects/${slug()}/versions?pageSize=200`),
    ]);
    const fill = (name, items) => editForm.elements[name].replaceChildren(new Option('Keep', ''), ...items);
    const option = x => new Option(x.name, x._links.self.href);
    fill('status', statuses.map(x => new Option(x.name, x.name)));   // by name: each story has its own allowed moves
    fill('assignee', [new Option('Unassigned', 'none'), ...people.map(option)]);
    fill('priority', priorities.map(option));
    fill('version', [new Option('(none)', 'none'), ...versions.filter(v => v.status !== 'closed').map(option)]);
  }

  /** One write per changed field; the status goes last, as some statuses lock the others. */
  async function change(id, changes) {
    for (const [field, value] of [...changes].sort((a, b) => (a[0] === 'status') - (b[0] === 'status'))) {
      const write = { id, field, refreshList: true };
      if (field === 'status') {
        write.href = await statusHref(id, value);
        if (!write.href) throw new Error(`can't move to ${value}`);
      } else if (field === 'labelAdd' || field === 'fixedIn') write.add = releaseList(value);
      else if (field === 'storyPoints') write.value = Number(value);
      else write.href = value === 'none' ? null : value;
      await writeWp(write);
    }
  }

  async function openEdit() {
    const ids = targets();
    if (!ids.length || busy || edit.open) return;
    editForm.reset();
    edit.querySelector('.n').textContent = ids.length === 1 ? `Change #${ids[0]}` : `Change ${ids.length} work packages`;
    edit.querySelector('.err').textContent = '';
    edit.querySelector('.apply').disabled = true;
    edit.returnValue = '';   // Escape must not count as the last Apply
    const closed = new Promise(r => edit.addEventListener('close', r, { once: true }));
    edit.showModal();
    fillChoices().catch(e => { edit.querySelector('.err').textContent = `Couldn't load the choices: ${e.message}`; });
    await closed;
    const changes = changesOf();
    if (edit.returnValue === 'ok' && changes.length) await bulkRun('Change', id => change(id, changes), ids, '');
  }

  // OpenProject's "Bulk edit" opens a page of its own: the popup takes its place.
  document.addEventListener('click', e => {
    if (!e.target.closest?.('#work-package-context-menu button[aria-label="Bulk edit"]')) return;
    e.preventDefault(); e.stopPropagation();
    closeMenu();
    openEdit();
  }, true);

  // Adds our items to the top of OpenProject's work-package context menu, cloned from
  // one of its own items so they look native under every skin.
  function extendMenu(menu) {
    const n = targets().length;
    if (!n || menu.querySelector('.blm-bulk-item')) return;
    const sample = menu.querySelector('li a')?.closest('li');
    if (!sample) return;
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
      a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); closeMenu(); run(); });
      return li;
    });
    items[items.length - 1].style.borderBottom = '1px solid rgba(128,128,128,.35)';
    sample.parentElement.prepend(...items);
  }

  function decorate() {
    if (!document.body.contains(dlg)) document.body.append(dlg);
    if (!document.body.contains(edit)) document.body.append(edit);
    applyOrder();
    syncPicked();
    const menu = document.getElementById('work-package-context-menu');
    if (menu) extendMenu(menu);
  }

  // In these list cells a click just above or below the value edits it, as a click on the
  // value does. Only the value's own width counts: the empty space beside it still opens
  // the work package, which is how people open one. (customField6 is Label.)
  const EDIT_CELLS = 'td.status, td.assignee, td.storyPoints, td.customField6, td.priority';
  const EDITOR = 'input, select, ng-select, .inline-edit--active-field';
  /** What a click beside a value is meant for: the field it edits, 'editing' in a cell being edited, else null. */
  function editSpot(e) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return null;    // selects the row
    const cell = e.target.closest?.(EDIT_CELLS);
    if (!cell?.closest('tr[data-work-package-id]') || inDetails(cell)) return null;
    const field = cell.querySelector('.inline-edit--display-field.-editable');
    if (!field) return cell.querySelector(EDITOR) && !e.target.closest(EDITOR) ? 'editing' : null;
    if (field.contains(e.target)) return null;                // OpenProject handles the value itself
    const box = field.getBoundingClientRect();
    const icon = field.previousElementSibling;                // the Jira skin's priority icon is part of the value
    const left = icon?.matches('.blm-jx-icon') ? Math.min(icon.getBoundingClientRect().left, box.left) : box.left;
    return e.clientX >= left && e.clientX <= box.right ? field : null;
  }
  // On window, to run before the skins' own click listeners on document, which would
  // already show the story as opening.
  window.addEventListener('click', e => {
    const spot = editSpot(e);
    if (!spot) return;
    e.stopPropagation();
    if (spot !== 'editing') spot.click();
  }, true);
  window.addEventListener('dblclick', e => { if (editSpot(e)) e.stopPropagation(); }, true);

  // ─── Drag rows within and between groups (Jira style, list grouped by Status) ───
  //  Press and move a row a few pixels, then drop it where a blue line shows: between two rows
  //  of its own group it only changes its place; in another group (the group is highlighted)
  //  it also takes that group's status. A selected row drags every selected row. When the list
  //  isn't grouped by status, no status matches the group's name and nothing is written.
  //  Places are kept in this browser only (OpenProject has no order here), per list.

  const GROUP_HEAD = 'tr.-group-header, tr[class*="group-header"]';
  const NO_DRAG = 'a, button, input, select, textarea, ng-select, [contenteditable], .inline-edit--display-field, .ng-dropdown-panel';
  const CFG_LIST_ORDER = '__blm_list_order';
  const ORDER_KEEP = 100;
  const isRow = n => n?.matches?.('tr[data-work-package-id]');
  const isEdge = n => n.matches(GROUP_HEAD) || n.matches('tr[class*="sums"]');
  const groupHeadOf = tr => {
    for (let n = tr; n; n = n.previousElementSibling) if (n.matches?.(GROUP_HEAD)) return n;
    return null;
  };
  const groupRows = head => {
    const out = [];
    for (let n = head.nextElementSibling; n && !n.matches(GROUP_HEAD); n = n.nextElementSibling) if (isRow(n)) out.push(n);
    return out;
  };
  const groupName = head => {
    const v = head?.querySelector('.group--value') ?? head;
    const clone = v?.cloneNode(true);
    clone?.querySelectorAll('.count, [class*="count"], .blm-jx-group-sum').forEach(n => n.remove());
    return (clone?.textContent ?? '').replace(/\(\d+\)/g, '').replace(/\s+/g, ' ').trim();
  };

  // ─── Saved places
  let listOrder = {};
  const orderKey = () => `${location.pathname}?${new URLSearchParams(location.search).get('query_id') ?? ''}`;
  chrome.storage.local.get(CFG_LIST_ORDER).then(s => { listOrder = s[CFG_LIST_ORDER] ?? {}; applyOrder(); }).catch(() => {});

  function saveOrder() {
    const ids = [...document.querySelectorAll('tr[data-work-package-id]')].map(r => r.dataset.workPackageId);
    listOrder = { ...listOrder, [orderKey()]: { ids, at: Date.now() } };
    const keys = Object.keys(listOrder);
    if (keys.length > ORDER_KEEP) keys.sort((a, b) => (listOrder[a].at ?? 0) - (listOrder[b].at ?? 0)).slice(0, keys.length - ORDER_KEEP).forEach(k => delete listOrder[k]);
    try { chrome.storage.local.set({ [CFG_LIST_ORDER]: listOrder }).catch(() => {}); } catch { /* context gone */ }
  }

  /** Puts each group's rows in their saved order; rows without one keep their place after them. */
  function applyOrder() {
    const ids = listOrder[orderKey()]?.ids;
    if (!ids?.length || !document.documentElement.classList.contains('blm-jira')) return;
    const rank = new Map(ids.map((id, i) => [id, i]));
    for (const head of document.querySelectorAll(GROUP_HEAD)) {
      const rows = groupRows(head);
      const sorted = [...rows].sort((a, b) => (rank.get(a.dataset.workPackageId) ?? Infinity) - (rank.get(b.dataset.workPackageId) ?? Infinity));
      if (sorted.every((r, i) => r === rows[i])) continue;
      let after = rows[rows.length - 1].nextElementSibling;
      for (const r of sorted) r.parentElement.insertBefore(r, after);
    }
  }

  const bumpCount = (head, by) => {
    const n = [...head.querySelectorAll('.count, [class*="count"]')].find(x => /\d/.test(x.textContent));
    if (n) n.textContent = n.textContent.replace(/\d+/, v => String(Math.max(0, +v + by)));
  };

  /** Moves rows into `head`'s group, before `before` (the group's end when null or gone). */
  function placeRows(rows, head, before) {
    let ref = before && before.isConnected && groupHeadOf(before) === head ? before : null;
    if (!ref) {
      ref = head.nextElementSibling;
      while (ref && !isEdge(ref)) ref = ref.nextElementSibling;
    }
    for (const r of rows) {
      const from = groupHeadOf(r);
      if (r === ref) { ref = r.nextElementSibling; continue; }
      r.parentElement.insertBefore(r, ref);
      r.classList.remove('blm-bulk-busy');
      if (from && from !== head) { bumpCount(from, -1); bumpCount(head, 1); }
    }
    saveOrder();
  }

  /** The href of the status named `name` among those this work package may move to, or null. */
  async function statusHref(id, name) {
    const { lockVersion } = await api('GET', `/api/v3/work_packages/${id}`);
    const form = await api('POST', `/api/v3/work_packages/${id}/form`, { lockVersion });
    const st = form?._embedded?.schema?.status;
    const allowed = st?._embedded?.allowedValues ?? st?._links?.allowedValues ?? [];
    const hit = allowed.find(v => String(v.name ?? v.title ?? '').trim().toLowerCase() === name.toLowerCase());
    return hit?._links?.self?.href ?? hit?.href ?? null;
  }

  let dropNote = null;
  function toast(text) {
    dropNote?.remove();
    dropNote = document.createElement('div');
    dropNote.setAttribute('role', 'status');
    dropNote.textContent = text;
    dropNote.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:10001;padding:8px 14px;border-radius:8px;background:#172b4d;color:#fff;font:500 13px/18px system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.3)';
    document.body.append(dropNote);
    const mine = dropNote;
    setTimeout(() => { if (dropNote === mine) { mine.remove(); dropNote = null; } }, 5000);
  }

  const rowsOfId = id => [...document.querySelectorAll(`tr[data-work-package-id="${id}"]`)];

  /** Another group: writes the status, then places the rows that were saved. */
  async function moveToStatus(ids, head, before) {
    const name = groupName(head);
    ids.forEach(id => rowsOfId(id).forEach(r => r.classList.add('blm-bulk-busy')));
    let ok = 0; const failed = [], moved = [];
    for (const id of ids) {
      try {
        const href = await statusHref(id, name);
        if (!href) throw new Error(`can't move to ${name}`);
        await writeWp({ id, field: 'status', href, refreshList: true });
        ok++;
        moved.push(id);
      } catch (e) { failed.push(`#${id}: ${e.message}`); }
      rowsOfId(id).forEach(r => r.classList.remove('blm-bulk-busy'));
    }
    // OpenProject may reload its list by itself; if not, the rows are moved here. Either way
    // the saved places then put them where they were dropped.
    const stillThere = moved.flatMap(rowsOfId);
    if (stillThere.length) placeRows(stillThere, head, before);
    else saveOrderFor(moved, head, before);
    toast(failed.length ? `${ok ? `${ok} moved to ${name}; ` : ''}${failed[0]}${failed.length > 1 ? ` (+${failed.length - 1} more)` : ''}` : `${ok} moved to ${name}`);
  }

  /** The list was rebuilt under us: remember the dropped places among the saved ids. */
  function saveOrderFor(ids, head, before) {
    const all = (listOrder[orderKey()]?.ids ?? [...document.querySelectorAll('tr[data-work-package-id]')].map(r => r.dataset.workPackageId))
      .filter(id => !ids.includes(id));
    const at = before ? all.indexOf(before.dataset.workPackageId) : -1;
    all.splice(at < 0 ? all.length : at, 0, ...ids);
    listOrder = { ...listOrder, [orderKey()]: { ids: all, at: Date.now() } };
    try { chrome.storage.local.set({ [CFG_LIST_ORDER]: listOrder }).catch(() => {}); } catch { /* context gone */ }
    applyOrder();
  }

  /** Where a pointer at (x, y) would drop: { head, before, line } or null. */
  function dropAt(x, y, dragged) {
    const tr = document.elementFromPoint(x, y)?.closest?.('tr');
    if (!tr) return null;
    const head = groupHeadOf(tr);
    if (!head) return null;
    const rows = groupRows(head).filter(r => !dragged.includes(r));
    let before, line;
    if (tr.matches(GROUP_HEAD) || !isRow(tr)) {
      before = rows[0] ?? null;
      line = (before ?? head).getBoundingClientRect();
      line = { y: before ? line.top : line.bottom, rect: line };
    } else if (dragged.includes(tr)) {
      return { head, before: tr.nextElementSibling && isRow(tr.nextElementSibling) ? tr.nextElementSibling : null, line: null };
    } else {
      const rect = tr.getBoundingClientRect();
      const upper = y < rect.top + rect.height / 2;
      const next = rows[rows.indexOf(tr) + 1] ?? null;
      before = upper ? tr : next;
      line = { y: upper ? rect.top : rect.bottom, rect };
    }
    return { head, before, line };
  }

  document.addEventListener('pointerdown', down => {
    if (down.button !== 0 || !document.documentElement.classList.contains('blm-jira')) return;
    const row = down.target.closest?.('tr[data-work-package-id]');
    if (!row || down.target.closest(NO_DRAG)) return;
    const fromHead = groupHeadOf(row);
    if (!fromHead) return;                                     // not a grouped list
    const id = row.dataset.workPackageId;
    readPicked();
    const ids = picked.has(id) ? [...picked] : [id];
    const dragged = ids.flatMap(rowsOfId);
    let ghost = null, lineEl = null, over = null, drop = null;

    const mark = d => {
      drop = d;
      const head = d && d.head !== fromHead ? d.head : null;
      if (over !== head) { over?.classList.remove('blm-drop-target'); over = head; over?.classList.add('blm-drop-target'); }
      if (!d?.line) { lineEl?.remove(); lineEl = null; return; }
      if (!lineEl) { lineEl = document.createElement('div'); lineEl.className = 'blm-drop-line'; document.body.append(lineEl); }
      lineEl.style.cssText = `top:${d.line.y - 1}px;left:${d.line.rect.left}px;width:${d.line.rect.width}px`;
    };
    const move = e => {
      if (!ghost) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 6) return;
        ghost = document.createElement('div');
        ghost.className = 'blm-drag-ghost';
        ghost.textContent = ids.length > 1 ? `${ids.length} work packages` : `#${id} ${row.querySelector('td.subject')?.textContent.trim().slice(0, 48) ?? ''}`;
        document.body.append(ghost);
        document.documentElement.classList.add('blm-status-dragging');
        dragged.forEach(r => r.classList.add('blm-drag-source'));
      }
      ghost.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 10}px)`;
      mark(dropAt(e.clientX, e.clientY, dragged));
    };
    const end = e => {
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', end, true);
      if (!ghost) return;
      const target = e.type === 'pointerup' ? drop : null;
      ghost.remove();
      mark(null);
      dragged.forEach(r => r.classList.remove('blm-drag-source'));
      document.documentElement.classList.remove('blm-status-dragging');
      // the click that ends a drag must not open the work package
      window.addEventListener('click', ev => ev.stopPropagation(), { capture: true, once: true });
      if (!target) return;
      if (target.head === fromHead) placeRows(dragged.filter(r => groupHeadOf(r) === fromHead), fromHead, target.before);
      else moveToStatus(ids, target.head, target.before);
    };
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
  });

  const dragStyle = document.createElement('style');
  dragStyle.textContent = `
    html.blm-status-dragging, html.blm-status-dragging * { cursor: grabbing !important; user-select: none !important; }
    tr.blm-drag-source > td { opacity: .45; }
    tr.blm-drop-target > td { background: rgba(12,102,228,.14) !important; }
    .blm-drop-line { position: fixed; z-index: 10001; height: 2px; background: #0c66e4; pointer-events: none; border-radius: 1px; }
    .blm-drag-ghost { position: fixed; left: 0; top: 0; z-index: 10002; pointer-events: none; max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      padding: 6px 12px; border-radius: 8px; background: #fff; color: #172b4d; font: 500 13px/18px system-ui, sans-serif; box-shadow: 0 8px 24px rgba(9,30,66,.3); border: 1px solid #0c66e4; }`;
  document.documentElement.append(dragStyle);

  // OpenProject marks selected rows with a class; a filter hides them with an attribute.
  new MutationObserver(changes => { if (changes.some(c => c.target.tagName === 'TR')) syncPicked(); })
    .observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['class', 'data-blm-q-out'] });
  let t;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(decorate, 30); })
    .observe(document.documentElement, { childList: true, subtree: true });
  decorate();
}
