// worklist-resolve.js — what is asked or added when a story of the Cards style is resolved or closed: subtasks
// still open, a missing Fixed in version, and 100 % for a finished task. The same rules, and the same switches in
// Settings, as content/progress-hook.js has for OpenProject's own pages (it runs inside them and can't import this).

import { fetchSubtasksOf, fetchRelations, fetchWorkPackagesByIds, idFromHref } from '../shared/api.js';
import { releaseFor, releaseList } from '../shared/sprint.js';

export const RULES = { subtasks: true, fixed: true, progress: true, cfg: { sprint: '26.10.B', version: '2.47', types: 'Bug, User story', related: true } };   // cfg: as FIXED_DEFAULTS in dashboard.js

const FIXED = 'customField7';   // "Fixed in version", e.g. "2.47, 2.48"
const CHECK_MS = 2000;          // a check that takes longer is left out: a status change never waits on us for long
const isDone = name => /^(resolved|closed|done)$/i.test(name);
const isOver = name => isDone(name) || /^rejected$/i.test(name);
const title = (wp, key) => String(wp._links?.[key]?.title ?? '').trim();
const inTime = p => Promise.race([p, new Promise(r => setTimeout(r, CHECK_MS, null))]).catch(() => null);

/** Fields OpenProject doesn't fill itself: 100 % for a finished task, and back to 0 when it is opened again. */
function progressFor(wp, status, schema) {
  if (!/^task$/i.test(title(wp, 'type')) || wp._links?.children?.length || !schema?.write?.percentageDone) return {};
  const has = wp.percentageDone ?? 0;
  if (isDone(status)) return has < 100 ? { percentageDone: 100 } : {};
  return isDone(title(wp, 'status')) && has === 100 ? { percentageDone: 0 } : {};
}

/** The type and number of a related work package of one of `types`, or null. */
async function relatedOf(id, types) {
  const ids = (await fetchRelations(id)).flatMap(r => [r._links?.from?.href, r._links?.to?.href]).map(idFromHref).filter(x => x && x !== String(id));
  const hit = (await fetchWorkPackagesByIds([...new Set(ids)])).find(w => types.has(String(w.type).toLowerCase()));
  return hit ? `It is related to ${hit.type} #${hit.id}` : null;
}

/** What to ask about Fixed in version, or null: the field is there, and lacks the release its sprint ships. */
async function fixedFor(wp, status, schema, cfg) {
  if (!/^resolved$/i.test(status) || !schema?.write?.[FIXED]) return null;
  const formatted = schema.types?.[FIXED] === 'Formattable', have = releaseList(formatted ? wp[FIXED]?.raw : wp[FIXED]);
  const sprint = title(wp, 'version'), release = releaseFor(sprint, cfg);
  if (release ? have.includes(release) : have.length) return null;
  const types = new Set(String(cfg.types ?? '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean)), type = title(wp, 'type'), mine = types.has(type.toLowerCase());
  types.delete('user story');   // only its own: nearly everything is related to some story
  const why = mine ? `This is a ${type}` : cfg.related ? await relatedOf(wp.id, types) : null;
  return why && { why, sprint, release, formatted, label: schema.names?.[FIXED] ?? 'Fixed in version', value: releaseList([...have, release].filter(Boolean).join(',')).join(', ') };
}

const openOf = async id => (await fetchSubtasksOf([id])).filter(k => !isOver(title(k, 'status')));

/**
 * @param {Object} o
 *   wp, status     the story and the name of the status it is to get
 *   rules          RULES, as Settings has them
 *   schema()       its schema, as readSchema() gives it, or a promise of it
 *   hasKids        it may have subtasks
 *   waiting()      called when an answer has to be fetched first
 *   esc, glyph     worklist.js's helpers
 * @returns {Promise<Object|null>}  the fields to save along with the status, or null: leave it as it is
 */
export async function beforeStatus({ wp, status, rules, schema, hasKids, waiting, esc, glyph }) {
  if (!isDone(status) && !isDone(title(wp, 'status'))) return {};
  waiting();
  const known = await inTime(Promise.resolve(schema()));
  const [open, fixed] = await Promise.all([
    rules.subtasks && hasKids && isDone(status) ? inTime(openOf(wp.id)) : null,
    rules.fixed ? inTime(fixedFor(wp, status, known, rules.cfg)) : null,
  ]);
  const extra = rules.progress ? progressFor(wp, status, known) : {};
  if (!open?.length && !fixed) return extra;
  const said = await ask({ wp, status, open: open ?? [], fixed, esc, glyph });
  if (!said) return null;
  return said.value ? { ...extra, [FIXED]: fixed.formatted ? { format: 'markdown', raw: said.value } : said.value } : extra;
}

/** One dialog for both questions; { value } to go ahead, null to leave everything as it is. */
function ask({ wp, status, open, fixed, esc, glyph }) {
  return new Promise(resolve => {
    const d = document.createElement('dialog'), n = open.length, verb = { resolved: 'Resolve', closed: 'Close' }[status.toLowerCase()] ?? status;
    d.className = 'askbox';
    d.setAttribute('aria-labelledby', 'askhead');
    d.innerHTML = `<form method="dialog"><h2 id="askhead">${n ? `${esc(verb)} #${wp.id} with ${n} open subtask${n === 1 ? '' : 's'}?` : `${esc(verb)} #${wp.id}: set ${esc(fixed.label)}?`}</h2>
      ${n ? `<ul>${open.map(k => `<li title="${esc(title(k, 'status'))}">${glyph(title(k, 'status'))}<small>${k.id}</small><span>${esc(k.subject)}</span><small>${esc(title(k, 'status'))}</small></li>`).join('')}</ul>` : ''}
      ${fixed ? `<label class="typed">${esc(fixed.label)}<input type="text" name="value" value="${esc(fixed.value)}" placeholder="2.48" spellcheck="false" autocomplete="off"></label>
        <p class="quiet">${esc(fixed.why)}. ${fixed.release ? `Sprint ${esc(fixed.sprint)} ships ${esc(fixed.release)}.` : fixed.sprint ? `No release is known for ${esc(fixed.sprint)}.` : 'It has no sprint, so no release is known.'}</p>` : ''}
      <div class="ends"><button type="button" class="btn" data-no>Cancel</button>${fixed ? `<button type="button" class="btn" data-skip>${esc(verb)} without</button>` : ''}<button class="btn primary">${fixed ? `Save and ${esc(verb.toLowerCase())}` : `${esc(verb)} anyway`}</button></div></form>`;
    const back = document.activeElement, input = d.querySelector('input');
    const done = said => { d.close(); d.remove(); if (back?.isConnected) back.focus({ preventScroll: true }); resolve(said); };
    d.querySelector('form').onsubmit = e => { e.preventDefault(); done({ value: releaseList(input?.value).join(', ') }); };
    d.querySelector('[data-no]').onclick = () => done(null);
    if (fixed) d.querySelector('[data-skip]').onclick = () => done({ value: '' });
    d.oncancel = e => { e.preventDefault(); done(null); };
    d.onclick = e => { e.stopPropagation(); if (e.target === d) done(null); };
    d.onkeydown = e => e.stopPropagation();   // the page's own keys rest while it is open
    document.body.append(d);
    d.showModal();
    (n ? d.querySelector('[data-no]') : input).focus();
    if (!n) input.setSelectionRange(input.value.length, input.value.length);
  });
}
