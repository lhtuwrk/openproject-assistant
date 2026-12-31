// worklist-story.js — what can be done with an open story of the Cards style besides changing its fields: relations,
// watchers, files, its parent, subtasks that exist already, OpenProject's custom actions, and the ⋯ menu (copy, move,
// delete). worklist.js draws the story and passes its own helpers in; each function here is one of its data-act actions.

import {
  createRelation, deleteRelation, addWatcher, removeWatcher, fetchAvailableWatchers, deleteAttachment, deleteWorkPackage, runCustomAction,
  fetchWorkPackage, searchWorkPackages, idFromHref,
} from '../shared/api.js';

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * @param {Object} o
 *   $, esc, icon, HOST, RELATION, showMenu, toast, personHtml, storyHtml   worklist.js's helpers
 *   wps, extras, kidsOf      what it knows: work packages, what the tabs show, subtasks
 *   now()                    the id of the open story
 *   me()                     the signed-in user's id
 *   link(id, tail)           the address of OpenProject's own page for a story
 *   setParent(id, link)      moves a story under another one, with Undo
 *   repaint(id), reload(id)  draws the open story again; reads what its tabs show again
 *   fresh(id)                reads the story itself again, and the list
 *   gone(id)                 takes a deleted story off the page
 */
export function createStory({ $, esc, icon, HOST, RELATION, showMenu, toast, personHtml, storyHtml, wps, extras, kidsOf, now, me, link, setParent, repaint, reload, fresh, gone }) {
  const said = (what, e) => toast(`${what}: ${e.message}`);
  const plain = text => ({ title: text, html: `<span>${esc(text)}</span>` });

  /** A menu with a search on top. find(text) gives the choices: [{ title, html, run }]. */
  function choose(anchor, { hint, empty = 'Nobody left to add.', top = '', wide = false, wait = 0, find }) {
    const menu = $('menu'), ask = {};
    menu.ask = ask;   // a slower answer for a menu opened before this one is dropped
    menu.innerHTML = `${top}<label class="field">${icon('i-search')}<input type="search" placeholder="${esc(hint)}" aria-label="${esc(hint)}" autocomplete="off"></label><div class="opts${wide ? ' wide' : ''}"><div class="hint">Loading…</div></div>`;
    const place = showMenu(anchor), box = menu.querySelector('.opts'), input = menu.querySelector('input');
    let options = [], timer = 0, seq = 0;
    const paint = async () => {
      const mine = ++seq, q = clean(input.value);
      let html;
      try {
        const found = await find(q);
        if (mine !== seq) return;
        options = found;
        html = options.map((o, i) => `<button type="button" data-i="${i}" data-title="${esc(o.title.toLowerCase())}" title="${esc(o.title)}">${o.html}</button>`).join('') || `<div class="hint">${q ? 'No match.' : esc(empty)}</div>`;
      } catch (e) { options = []; html = `<div class="hint">${esc(e.message)}</div>`; }
      if (mine !== seq || menu.ask !== ask || !menu.matches(':popover-open')) return;
      box.innerHTML = html;
      place();
    };
    input.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(paint, wait);
      if (wait) { seq++; options = []; box.innerHTML = '<div class="hint">Searching…</div>'; }   // Enter must not take a choice from before
    };
    box.onclick = e => {
      const o = options[e.target.closest('[data-i]')?.dataset.i];
      if (o) { const run = o.run; menu.hidePopover(); run(); }
    };
    paint();
    input.focus();
  }

  /** Stories by number or by words of their title. `skip`: ids that can't be chosen. */
  const stories = (skip, run, first = []) => async q => !q ? first
    : (await searchWorkPackages(q)).filter(s => !skip.has(s.id)).map(s => ({ title: `#${s.id} ${clean(s.title)}`, html: storyHtml(s), run: () => run(s) }));
  const TYPE_IT = { hint: 'Number or title', empty: 'Type a number or words of a title.', wide: true, wait: 200 };

  /** Asks before something that can't be undone. */
  function sure({ title, text, list = [], go }) {
    return new Promise(resolve => {
      const d = document.createElement('dialog'), back = document.activeElement;
      d.className = 'askbox';
      d.setAttribute('aria-labelledby', 'surehead');
      d.innerHTML = `<form method="dialog"><h2 id="surehead">${esc(title)}</h2><p class="quiet">${esc(text)}</p>
        ${list.length ? `<ul>${list.map(k => `<li class="bare"><small>${esc(k.id)}</small><span>${esc(k.title)}</span></li>`).join('')}</ul>` : ''}
        <div class="ends"><button type="button" class="btn" data-no>Cancel</button><button class="btn primary stop">${esc(go)}</button></div></form>`;
      const done = yes => { d.close(); d.remove(); if (back?.isConnected) back.focus({ preventScroll: true }); resolve(yes); };
      d.querySelector('form').onsubmit = e => { e.preventDefault(); done(true); };
      d.querySelector('[data-no]').onclick = () => done(false);
      d.oncancel = e => { e.preventDefault(); done(false); };
      d.onclick = e => { e.stopPropagation(); if (e.target === d) done(false); };
      d.onkeydown = e => e.stopPropagation();   // the page's own keys rest while it is open
      document.body.append(d);
      d.showModal();
      d.querySelector('[data-no]').focus();   // the safe choice: Enter doesn't delete
    });
  }

  async function destroy(id) {
    const wp = wps.get(id), kids = (wp._links.children ?? []).map(k => ({ id: idFromHref(k.href), title: clean(k.title) }));
    const yes = await sure({
      title: `Delete #${id}?`, go: kids.length ? 'Delete all of it' : 'Delete', list: kids,
      text: `“${clean(wp.subject)}” is deleted from OpenProject for everyone. This can't be undone.${kids.length ? ' Its subtasks, and all below them, are deleted too:' : ''}`,
    });
    if (!yes) return;
    try { await deleteWorkPackage(id); } catch (e) { said(`#${id} wasn't deleted`, e); return; }
    gone(id);
    toast(`#${id} is deleted`);
  }

  const relate = async (id, to, type, opts) => { try { const r = await createRelation(id, to, type, opts); reload(id); return r; } catch (e) { said('The relation wasn\'t added', e); return null; } };
  const unrelate = async (id, rid) => { try { await deleteRelation(rid); } catch (e) { said('The relation wasn\'t removed', e); return false; } finally { reload(id); } return true; };
  const watch = async (id, href) => { try { await addWatcher(id, href); } catch (e) { said('Nobody was added', e); return false; } finally { fresh(id); reload(id); } return true; };
  const unwatch = async (id, user) => { try { await removeWatcher(id, user); } catch (e) { said('Nobody was removed', e); return false; } finally { fresh(id); reload(id); } return true; };

  return {
    // ── Relations ──
    relate(b) {
      const id = now(), skip = new Set([id, ...(extras.get(id)?.relations ?? []).map(r => r.id)]);
      choose(b, {
        ...TYPE_IT, top: `<select class="kind" aria-label="Kind of relation">${Object.entries(RELATION).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select>`,
        find: stories(skip, async s => {
          const type = $('menu').querySelector('.kind').value, r = await relate(id, s.id, type);
          if (r) toast(`${RELATION[type]} #${s.id}`, { label: 'Undo', run: () => unrelate(id, r.id) });
        }),
      });
    },
    async unrelate(b) {
      const id = now(), x = extras.get(id), r = x.relations.find(o => String(o.rid) === b.dataset.rel);
      x.relations = x.relations.filter(o => o !== r);
      repaint(id);
      if (await unrelate(id, r.rid)) toast(`No longer: ${r.kind} #${r.id}`, { label: 'Undo', run: () => relate(id, r.id, r.type, { description: r.description }) });
    },

    // ── Watchers ──
    watch: () => { const id = now(), l = wps.get(id)._links; if (l.unwatch) unwatch(id, idFromHref(l.unwatch.href)); else watch(id, l.watch.payload?.user?.href ?? `/api/v3/users/${me()}`); },
    addwatcher(b) {
      const id = now(), have = new Set((extras.get(id)?.watchers ?? []).map(w => String(w.id)));
      let all = null;
      choose(b, {
        hint: 'Search people',
        async find(q) {
          all ??= (await fetchAvailableWatchers(id)).filter(u => !have.has(String(u.id)));
          return all.filter(u => u.name.toLowerCase().includes(q.toLowerCase())).slice(0, 50)
            .map(u => ({ title: clean(u.name), html: personHtml(u._links.self.href, clean(u.name)), run: async () => { if (await watch(id, u._links.self.href)) toast(`${clean(u.name)} is watching`, { label: 'Undo', run: () => unwatch(id, u.id) }); } }));
        },
      });
    },
    async unwatcher(b) {
      const id = now(), x = extras.get(id), w = x.watchers.find(u => String(u.id) === b.dataset.watcher);
      x.watchers = x.watchers.filter(u => u !== w);
      repaint(id);
      if (await unwatch(id, w.id)) toast(`${clean(w.name)} no longer watches`, { label: 'Undo', run: () => watch(id, w._links.self.href) });
    },

    // ── Files ──
    async unfile(b) {
      const id = now(), f = extras.get(id).files.find(a => a.id === b.dataset.file);
      if (!await sure({ title: 'Delete this file?', text: `“${f.name}” is deleted from the story for everyone. This can't be undone.`, go: 'Delete' })) return;
      try { await deleteAttachment(f.id); } catch (e) { said('The file wasn\'t deleted', e); return; }
      const x = extras.get(id);
      if (x?.files) x.files = x.files.filter(a => a.id !== f.id);
      repaint(id);
      toast(`${f.name} is deleted`);
      reload(id);
    },

    // ── Above and below it ──
    parent(b) {
      const id = now(), up = idFromHref(wps.get(id)._links.parent?.href);
      choose(b, { ...TYPE_IT, find: stories(new Set([id, up, ...(kidsOf.get(id) ?? [])]), s => setParent(id, { href: `/api/v3/work_packages/${s.id}`, title: clean(s.title) }), up ? [{ ...plain('No parent'), run: () => setParent(id, { href: null }) }] : []) });
    },
    adopt(b) {
      const id = now(), up = idFromHref(wps.get(id)._links.parent?.href);
      choose(b, {
        ...TYPE_IT, find: stories(new Set([id, up, ...(kidsOf.get(id) ?? [])]), async s => {
          try { if (!wps.has(s.id)) wps.set(s.id, await fetchWorkPackage(s.id)); } catch (e) { said(`#${s.id} wasn't added`, e); return; }
          setParent(s.id, { href: `/api/v3/work_packages/${id}`, title: clean(wps.get(id).subject) });
        }),
      });
    },
    unkid: b => destroy(b.dataset.kid),

    // ── All of it ──
    async custom(b) {
      const id = now(), name = b.textContent;
      b.disabled = true;
      try { await runCustomAction(b.dataset.href, id); toast(`#${id}: ${name}`); } catch (e) { said(`“${name}” didn't work`, e); } finally { if (b.isConnected) b.disabled = false; }
      fresh(id);
      reload(id);
    },
    extra(b) {
      const id = now(), l = wps.get(id)?._links ?? {}, menu = $('menu');
      const items = [
        l.copy && [link(id, 'copy'), 'Duplicate…'],
        l.copy && [`${HOST}/work_packages/move/new?copy=true&ids[]=${id}`, 'Duplicate into another project…'],
        l.move && [`${HOST}${l.move.href}`, 'Move to another project…'],
        l.pdf && [`${HOST}${l.pdf.href}`, 'Download as PDF'],
      ].filter(Boolean);
      menu.ask = {};
      menu.innerHTML = `<div class="opts">${items.map(([href, t]) => `<a href="${esc(href)}" data-title="${esc(t.toLowerCase())}">${t}</a>`).join('')}${l.delete ? '<button type="button" class="stop" data-title="delete">Delete…</button>' : ''}${items.length || l.delete ? '' : '<div class="hint">You can\'t copy, move or delete this story.</div>'}</div>`;
      showMenu(b);
      menu.querySelector('.stop')?.addEventListener('click', () => { menu.hidePopover(); destroy(id); });
      menu.querySelector('.opts :is(a, button)')?.focus();
    },
  };
}
