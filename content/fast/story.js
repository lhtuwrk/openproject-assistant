// story.js — one work package on the fast pages (see boot.js): beside the list, or alone on its page.
// OpenProject's markup, filled in parts (data-part), so a change touches only what it changed.
// jira-skin.js adds the child work items, the file cards, the activity filter and the sidebar of the
// full page to it, as it does on the original.

import { $, esc, clean, idOf, icon, get, send, once, put, when, longDay, hours, face, cfg, toast, today, jira } from './kit.js';
import { field, nameOf, schemaOf, loadSchema, choices, writable, readHours, isoHours } from './fields.js';
import { createButton } from './list.js';
import { showMenu } from './shell.js';

let app = null;            // what app.js lends us: wps, go(), url(), write()…
let host = null, id = null, tab = null, full = false;   // where the story shown is, and which
const more = new Map();    // id -> { activities, relations, watchers, files } once read; null: couldn't be
const wp = () => app.wps.get(id);

const TABS = [['overview', 'Overview'], ['activity', 'Activity'], ['files', 'Files'], ['relations', 'Relations'], ['watchers', 'Watchers']];

/** Html written by OpenProject (it cleans what people write), without anything that could run. */
function tame(html) {
  const t = document.createElement('template');
  t.innerHTML = html ?? '';
  t.content.querySelectorAll('script, style, iframe, object, embed, form, base, meta, link').forEach(e => e.remove());
  for (const e of t.content.querySelectorAll('*')) for (const a of [...e.attributes]) if (/^on/i.test(a.name) || (/^(href|src|xlink:href|formaction)$/i.test(a.name) && /^[\s\u0000-\u001f]*(javascript|vbscript|data:text)/i.test(a.value))) e.removeAttribute(a.name);
  return t.innerHTML;
}

// ─── The frame of it ──────────────────────────────────────────────────────────

const editField = (key, cls = '', small = '') => `<op-editable-attribute-field><div class="inline-edit--container ${key} ${cls}${small}" data-part="field" data-key="${key}"></div></op-editable-attribute-field>`;
const subjectRow = `<div class="work-packages--subject-type-row"><div class="work-packages--type-selector work-packages--subject-element">${editField('type', 'work-packages--type-selector work-packages--subject-element -no-label')}</div><div class="work-packages--details--subject work-packages--subject-element">${editField('subject', 'work-packages--details--subject work-packages--subject-element -no-label')}</div></div>`;
const singleView = '<wp-single-view><div data-selector="wp-single-view" class="work-package--single-view"><div class="wp-info-wrapper"><wp-status-button><div class="op-wp-status-button" data-part="status"></div></wp-status-button><div class="work-packages--info-row" data-part="info"></div><wp-custom-actions class="custom-actions" data-part="actions"></wp-custom-actions></div><div class="attributes-group description-group"><div class="single-attribute work-packages--details--description">' + editField('description', '-no-label') + '</div></div><div data-part="groups" style="display: contents"></div></div></wp-single-view>';
const resizer = '<div class="work-packages--details--resizer hidden-for-mobile hide-when-print"><wp-resizer><resizer><div class="work-packages--resizer icon-resizer-vertical-lines"></div></resizer></wp-resizer></div>';

const splitHtml = `<op-wp-split-view><div class="work-packages--details loading-indicator--location">
  <op-wp-tabs data-part="tabs"></op-wp-tabs>
  <div class="work-packages--details-content work-packages-tab-view--overflow"><edit-form class="work-packages--details-form"><div class="work-packages--details-header"><div class="work-packages--details-header-left"><wp-breadcrumb class="work-packages--breadcrumb" data-part="parent"></wp-breadcrumb><div class="wp-show--header-container"><wp-subject class="subject-header">${subjectRow}</wp-subject></div></div></div><div class="work-package-details-tab" data-part="pane"></div></edit-form></div>
  <div class="work-packages--details-toolbar-container"><wp-details-toolbar><div class="work-packages--details-toolbar" data-part="bar"></div></wp-details-toolbar></div>${resizer}
</div></op-wp-split-view>`;

const fullHtml = `<openproject-base id="blm-fast-full"><div class="openproject-base--ui-view"><ui-view><work-packages-base><div class="work-packages-page--ui-view"><ui-view><wp-full-view-entry class="work-packages-page--ui-view"><div class="work-packages--show-view">
  <wp-breadcrumb data-part="parent"></wp-breadcrumb>
  <div class="toolbar-container"><div id="toolbar"><div class="wp-show--header-container"><op-back-button><button type="button" class="op-back-button button hide-when-print work-packages-back-button op-back-button_mobile-limited-width" title="Back" data-back>${icon('op-back-button--icon button--icon icon-back-up')}</button></op-back-button><div class="subject-header"><wp-subject>${subjectRow}</wp-subject></div></div><ul id="toolbar-items" class="toolbar-items hide-when-print"><li class="toolbar-item hidden-for-mobile">${createButton}</li><li class="toolbar-item" data-part="watch"></li><li class="toolbar-item hidden-for-mobile"><button type="button" class="button toolbar-icon" id="work-packages-zen-mode-toggle-button" title="Activate zen mode">${icon('icon-zen-mode button--icon')}</button></li><li id="action-show-more-dropdown-menu" class="toolbar-item action_menu_main"><button type="button" class="button dropdown-relative toolbar-icon" title="More" data-more>${icon('button--icon icon-show-more')}</button></li></ul></div></div>
  <div class="work-packages-full-view--split-container"><div class="work-packages-full-view--split-left"><div class="work-packages--panel-inner">${singleView}</div></div><div class="work-packages-full-view--split-right work-packages-tab-view--overflow"><div class="work-packages--panel-inner"><op-wp-tabs data-part="tabs"></op-wp-tabs><div class="tabcontent" data-part="pane"></div></div>${resizer.replace('work-packages--details--resizer', 'work-packages-full-view--resizer')}</div></div>
</div></wp-full-view-entry></ui-view></div></work-packages-base></ui-view></div></openproject-base>`;

const part = name => host?.querySelector(`[data-part="${name}"]`);

// ─── Its parts ────────────────────────────────────────────────────────────────

function parentHtml(w) {
  const can = w._links.changeParent, up = w._links.parent;
  const inner = up?.href
    ? `<li><span>Parent:</span></li><li><wp-breadcrumb-parent><a class="op-wp-breadcrumb-parent nocut" title="${esc(clean(up.title))}" href="${esc(app.url(idOf(up.href), 'full'))}"><span>${esc(clean(up.title))}</span></a>${can ? `<button type="button" class="spot-link wp-relation--parent-change -no-decoration hide-when-print" title="Change parent" data-original=".wp-relation--parent-change">${icon('icon-small icon-edit icon5 icon-no-color')}</button><button type="button" class="spot-link wp-relation--parent-remove hide-when-print -no-decoration" title="Remove parent" data-orphan>${icon('icon-small icon-no-color icon-remove icon4')}</button>` : ''}</wp-breadcrumb-parent></li>`
    : `<li><wp-breadcrumb-parent>${can ? `<button type="button" class="spot-link wp-relation--parent-change -no-decoration hide-when-print" title="Set parent" data-original=".wp-relation--parent-change"><span>Set parent</span>${icon('icon-small icon-add icon4')}</button>` : ''}</wp-breadcrumb-parent></li>`;
  return `<div class="op-wp-breadcrumb -show"><ul class="op-breadcrumb">${inner}</ul></div>`;
}
const statusHtml = w => { const s = clean(w._links.status?.title), can = writable(w, 'status'); return `<button type="button" class="op-wp-status-button--button button __hl_background_status_${idOf(w._links.status?.href)}" title="${esc(s)}" aria-label="Edit the status of the work package"${can ? '' : ' disabled'}><span aria-hidden="true" class="op-wp-status-button--text button--text">${esc(s)}</span>${icon('button--icon icon-small icon-pulldown')}</button>`; };
const infoHtml = w => `<span>#${w.id}</span><span>: </span><span>Created by</span><span>&nbsp;</span><op-user-link class="user-link">${full ? `<a href="${esc(w._links.author?.href?.replace('/api/v3', '') ?? '#')}" title="Author: ${esc(clean(w._links.author?.title))}">${esc(clean(w._links.author?.title))}</a>` : esc(clean(w._links.author?.title))}</op-user-link><span>. </span><span>Last updated on</span><span>&nbsp;</span>${when(w.updatedAt)}<span>.</span>`;

function groupsHtml(w) {
  const s = schemaOf(w), date = s.date ? 'date' : 'combinedDate';
  return (s._attributeGroups ?? []).filter(g => Array.isArray(g.attributes)).map(g => {
    const keys = g.attributes.map(k => k === 'date' ? date : k).filter(k => k === 'combinedDate' || s[k]);
    return keys.length ? `<div class="attributes-group" data-group-name="${esc(g.name)}"><div class="attributes-group--header"><div class="attributes-group--header-container"><h3 class="attributes-group--header-text">${esc(g.name)}</h3></div></div><wp-attribute-group class="wp-attribute-group">${keys.map(k => `<div class="wp-attribute-group--attribute attributes-key-value${s[k]?.type === 'Formattable' ? ' -span-all-columns' : ''}"><div class="attributes-key-value--key"><wp-replacement-label><span tabindex="-1" class="wp-replacement-label">${esc(nameOf(w, k))}${s[k]?.required && s[k]?.writable ? ' <span class="required">*</span>' : ''}</span></wp-replacement-label></div><div class="attributes-key-value--value-container">${editField(k, '', '-small')}</div></div>`).join('')}</wp-attribute-group></div>` : '';
  }).join('');
}

function tabsHtml(w) {
  const x = more.get(id);
  const count = { relations: (x?.relations?.length ?? 0) + (x?.kids?.length ?? 0), watchers: x?.watchers?.length ?? 0, files: x?.files?.length ?? 0 };
  const shown = TABS.filter(([t]) => !full || t !== 'overview').filter(([t]) => t !== 'watchers' || !w || w._links.watchers || w._links.addWatcher);
  return `<op-scrollable-tabs class="op-work-package-tabs"><div class="op-scrollable-tabs"><div class="op-scrollable-tabs--tab-container"><ul class="op-tab-row">${shown.map(([t, n]) => `<li class="op-tab-row--tab" data-tab-id="${t}"><a role="button" class="op-tab-row--link${t === tab ? ' op-tab-row--link_selected' : ''}" title="${n}" href="${esc(full ? app.url(id, 'full', t) : app.url(id, 'split', t))}"><span>${n}</span>${count[t] ? `<span data-qa-selector="tab-count"> (${count[t]})</span>` : ''}</a></li>`).join('')}</ul></div><ul class="op-scrollable-tabs--actions">${full ? '' : `<li class="tab-icon"><button type="button" class="spot-link work-packages--details-fullscreen-icon" title="Show fullscreen view" data-full>${icon('icon-context icon-no-color icon-to-fullscreen')}</button></li><li class="tab-icon"><button type="button" class="spot-link work-packages--details-close-icon" title="Close details view" data-shut>${icon('icon-context icon-no-color icon-close')}</button></li>`}</ul></div></op-scrollable-tabs>`;
}

const watchHtml = (w, small) => { const on = !!w._links.unwatch; return w._links.watch || on ? `<wp-watcher-button><button type="button" class="button toolbar-icon${on ? ' -active' : ''}" id="watch-button" title="${on ? 'Unwatch' : 'Watch'} work package" data-watch>${icon(`button--icon icon-${on ? 'watched' : 'unwatched'}`)}${small ? '' : `<span class="button--text">${on ? 'Unwatch' : 'Watch'}</span>`}</button></wp-watcher-button>` : ''; };

// Two columns of fields where there is room. An observer, as asking for the width would lay the page out at once.
const widths = new ResizeObserver(all => { for (const { target, contentRect } of all) target.classList.toggle('work-package--single-view_with-columns', contentRect.width > 750); });

/** Writes what is known of the story into its places. Fields being edited are left alone. */
function paint() {
  if (!host) return;
  const w = wp();
  put(part('tabs'), tabsHtml(w));
  if (!w || !schemaOf(w)) return;
  put(part('parent'), parentHtml(w));
  put(part('status'), statusHtml(w));
  put(part('info'), infoHtml(w));
  put(part('actions'), (w._links.customActions ?? []).map(a => `<wp-custom-action><button type="button" class="custom-action--button button -narrow hide-when-print" title="${esc(clean(a.title))}" data-action="${esc(a.href)}">${esc(clean(a.title))}</button></wp-custom-action>`).join(''));
  if (full) put(part('watch'), watchHtml(w, true));
  else put(part('bar'), `${watchHtml(w)}<button type="button" class="button dropdown-relative" accesskey="7" data-more><span class="button--text">More</span>${icon('button--dropdown-indicator')}</button>`);
  // Each group is a child of the view itself, as OpenProject has it: jira-skin.js moves them into its sidebar.
  const view = host.querySelector('.work-package--single-view');
  if (view) {
    if (!view._seen) { view._seen = true; widths.observe(view); }
    const html = groupsHtml(w);
    if (view._groups !== html) {
      view._groups = html;
      host.querySelectorAll('.attributes-group[data-group-name]').forEach(g => g.remove());
      const t = document.createElement('template');
      t.innerHTML = html;
      (host.querySelector('.blm-jx-side') ?? view).append(t.content);
    }
  }
  for (const box of host.querySelectorAll('[data-part="field"]')) {
    if (box.querySelector('.inline-edit--active-field, .editor')) continue;
    const key = box.dataset.key;
    put(box, `<div tabindex="-1">${key === 'description' ? descriptionHtml(w) : field(w, key)}</div>`);
  }
  if (full) document.title = `${clean(w._links.type?.title)}: ${w.subject} (#${w.id}) | OpenProject`;
}
function descriptionHtml(w) {
  const html = w.description?.html?.trim(), can = writable(w, 'description');
  return `<span class="inline-edit--display-field description${html ? '' : ' -placeholder'}${can ? ' -editable' : ' -read-only'}" data-field-name="description" tabindex="0" aria-label="Description${can ? ': Edit' : ''}"${can ? ' role="button"' : ''}><div class="read-value--html highlight op-uc-container op-uc-container_reduced-headings -multiline">${html ? tame(html) : can ? 'Description: Click to edit...' : '-'}</div></span>`;
}

// ─── The tabs ─────────────────────────────────────────────────────────────────

let first = false;   // the tab was just opened
function paintPane(anew = false) {
  first ||= anew;
  const pane = part('pane'), x = more.get(id), w = wp();
  if (!pane || !w) return;
  if (tab === 'overview') { if (anew || !pane.querySelector('wp-single-view')) { pane._html = null; pane.innerHTML = `<op-wp-tab><wp-overview-tab>${singleView}</wp-overview-tab></op-wp-tab>`; } paint(); return; }
  if (anew) { pane._html = null; pane.innerHTML = ''; }
  if (pane.querySelector('.editor')) return;   // something is being written
  if (tab !== 'files' && !x) { put(pane, ''); return; }
  const opened = first;
  first = false;
  put(pane, `<op-wp-tab>${{ activity: activityHtml, files: filesHtml, relations: relationsHtml, watchers: watchersHtml }[tab](x ?? {}, w)}</op-wp-tab>`);
  if (opened && tab === 'relations') pane.querySelector('#relation--add-relation')?.focus();   // as OpenProject does
}

function activityHtml({ activities }, w) {
  if (!activities) return '<p>The activity couldn\'t be read.</p>';
  let last = '';
  const all = activities.map((a, i) => ({ a, n: i + 1 }));
  if (cfg.newestFirst) all.reverse();
  const talk = activities.some(a => a.comment?.raw?.trim());
  const entries = all.map(({ a, n }, i) => {
    const d = longDay(a.createdAt), head = d !== last ? `<h3 class="activity-date${i ? '' : ' -with-toggler'}"><span class="activity-date--label">${d}</span>${!i && talk ? '<button type="button" class="activity-comments--toggler button -small -transparent -with-icon icon-filter icon-small hide-when-print" data-talk>Show activities with comments only</button>' : ''}</h3>` : '';
    last = d;
    const u = a._links.user, name = clean(u?.title) || names.get(u?.href) || '', said = a.comment?.raw?.trim();
    return `<div class="work-package-details-activities-activity">${head}<activity-entry><div id="activity-${n}"><user-activity><div class="op-user-activity work-package-details-activities-activity-contents"><div class="op-user-activity--user-line"><op-principal class="op-user-activity--avatar op-principal">${face(u?.href ?? '', name)}</op-principal><div><op-user-link class="op-user-activity--user-name"><a href="${esc((u?.href ?? '').replace('/api/v3', ''))}" title="Author: ${esc(name)}">${esc(name)}</a></op-user-link> <span class="op-user-activity--date">${n === 1 ? 'created on' : 'updated on'} ${when(a.createdAt)}</span></div></div><div class="comments-number"><activity-link class="comments-number--link"><a id="activity-${n}-link" href="${esc(app.url(id, 'full', 'activity'))}#activity-${n}">#${n}</a></activity-link><div class="comments-icons" hidden>${w._links.addComment && said ? `<button type="button" class="spot-link" title="Quote this comment" data-quote="${a.id}">${icon('action-icon icon-quote')}</button>` : ''}${a._links.update && said ? `<button type="button" class="spot-link edit-activity--${n}" title="Edit this comment" data-comment="${a.id}">${icon('action-icon icon-edit')}</button>` : ''}</div></div><div class="user-comment">${said ? `<op-dynamic-bootstrap class="message"><div class="op-uc-container">${tame(a.comment.html)}</div></op-dynamic-bootstrap>` : ''}${n > 1 ? `<ul class="work-package-details-activities-messages">${(a.details ?? []).map(x => `<li><span class="message">${tame(x.html)}</span></li>`).join('')}</ul>` : ''}</div></div></user-activity></div></activity-entry></div>`;
  }).join('');
  const add = w._links.addComment ? `<div class="work-package--details--long-field work-packages--activity--add-comment hide-when-print"><div class="inline-edit--container inplace-edit" data-say><div><button type="button" class="work-package-comment inline-edit--display-field" title="Comment and type @ to notify other people"><span class="work-package-comment--text">Comment and type @ to notify other people</span><op-icon class="op-icon--wrapper work-package-comment--icon"><i aria-hidden="true" title="Comment and type @ to notify other people" class="icon-edit"></i></op-icon></button></div></div></div>` : '';
  const items = `<div id="work-package-comment-container"><div class="detail-activity"><div class="work-package-details-activities-list">${entries}</div></div></div>`;
  return `<wp-activity-tab><work-package-comment><div id="work-package-activites-container">${cfg.newestFirst ? add + items : items + add}</div></work-package-comment></wp-activity-tab>`;
}

/** jira-skin.js shows the files themselves as cards; this is the drop box, and the plain list when its cards are off. */
function filesHtml({ files }, w) {
  const can = w._links.addAttachment;
  return `<op-files-tab><div class="op-tab-content--container op-files-tab"><section class="op-tab-content--tab-section op-tab-content--tab-section_no-header"><op-attachments class="op-file-section">${files?.length ? `<op-attachment-list class="op-file-list"><ul class="spot-list spot-list_compact op-file-list">${files.map(f => `<li class="spot-list--item op-file-list--item"><a class="spot-list--item-action op-file-list--item-link" href="${esc(f._links.downloadLocation?.href ?? f._links.staticDownloadLocation?.href ?? '')}" target="_blank" rel="noopener" title="${esc(f.fileName)}"><span class="spot-list--item-title spot-list--item-title_ellipse-text op-file-list--item-title">${esc(f.fileName)}</span></a>${f._links.delete ? `<button type="button" class="spot-link" title="Delete ${esc(f.fileName)}" data-unfile="${f.id}"><span class="spot-icon spot-icon_delete"></span></button>` : ''}</li>`).join('')}</ul></op-attachment-list>` : ''}${can ? '<input type="file" id="attachment_files" name="attachment_files" hidden multiple><button type="button" aria-label="Attach files" class="hide-when-print op-file-section--drop-box" data-attach><span class="spot-icon spot-icon_add-attachment op-file-section--drop-box-icon"></span><span class="op-file-section--drop-box-text">Drop files here or click to attach files.</span></button><div class="op-file-section--actions"><button type="button" class="spot-link" data-attach><span class="spot-icon spot-icon_add-attachment"></span> Attach files</button></div><p class="blm-fast-upload" role="status" hidden></p>' : ''}</op-attachments></section></div></op-files-tab>`;
}

const RELATION = { relates: 'Related To', duplicates: 'Duplicates', duplicated: 'Duplicated by', blocks: 'Blocks', blocked: 'Blocked by', precedes: 'Precedes', follows: 'Follows', includes: 'Includes', partof: 'Part of', requires: 'Requires', required: 'Required by' };
let byType = false;
/** The children as OpenProject lists them; under the Jira style they stand in their own section of the story instead. */
function childrenHtml(kids, w) {
  const cols = ['id', 'type', 'subject', 'status'], name = { id: 'ID', type: 'Type', subject: 'Subject', status: 'Status' };
  const cell = (k, c) => `<td class="wp-table--cell-td ${c}${c === 'subject' ? ' -max' : ''}"><span class="wp-table--cell-container inline-edit--container ${c}">${c === 'id' ? `<span title="${k.id}" class="inline-edit--display-field id -read-only" data-field-name="id"><a href="${esc(app.url(k.id, 'full', 'relations'))}">${k.id}</a></span>` : field(k, c, true)}</span></td>`;
  const row = k => `<tr tabindex="0" data-work-package-id="${k.id}" class="wp-table--row wp--row wp-row-${k.id} wp-row-${k.id}-table issue">${cols.map(c => cell(k, c)).join('')}<td class="wp-table--cell-td wp-table--context-menu-td hide-when-print"><span class="wp-table--context-menu-span">${k._links.changeParent ? `<a title="Remove child" href="#" class="wp-table-context-menu-icon wp-table-action--unlink" data-unchild="${k.id}">${icon('icon icon-close')}</a>` : ''}</span></td></tr>`;
  const add = (n, sign, text) => `<button type="button" class="spot-link wp-inline-create--split-link" data-original=".wp-relations--children .wp-inline-create--split-link:nth-of-type(${n})"><span class="spot-icon spot-icon_${sign}"></span><span>${text}</span></button>`;
  const head = c => `<th class="wp-table--table-header${c === 'subject' ? ' -max' : ''}"><sortheader${c === 'id' ? ' class="active-column"' : ''}><div class="generic-table--sort-header-outer"><span class="generic-table--sort-header"><a id="${c}"${c === 'id' ? ' class="sort asc"' : ''}>${name[c]}</a></span></div></sortheader></th>`;
  return `<wp-relations-hierarchy><div class="wp-relations-hierarchy-section wp-relations--children"><div class="attributes-group--header"><div class="attributes-group--header-container"><h3 class="attributes-group--header-text">Children</h3></div></div><wp-children-query><wp-embedded-table><div class="work-packages-embedded-view--container loading-indicator--location -hierarchy-disabled -compact-tables"><wp-table class="work-packages-split-view--tabletimeline-content"><div class="work-packages-split-view--tabletimeline-content"><div class="work-packages-tabletimeline--table-side work-package-table--container"><table class="keyboard-accessible-list generic-table work-package-table"><thead class="-sticky"><tr>${cols.map(head).join('')}<th class="wp-table--configuration-modal--trigger wp-table--context-menu-th -short hide-when-print"></th></tr></thead><tbody class="results-tbody work-package--results-tbody">${kids.map(row).join('')}</tbody>${w._links.changeParent ? `<tbody><tr class="wp-inline-create-button-row hide-when-print"><td class="wp-inline-create-button-td" colspan="5">${add(1, 'add', 'Create new child')}${add(2, 'link', 'Add existing child')}</td></tr></tbody>` : ''}</table></div></div></wp-table></div></wp-embedded-table></wp-children-query></div></wp-relations-hierarchy>`;
}
function relationsHtml({ relations, kids }, w) {
  if (!relations) return '<p>The relations couldn\'t be read.</p>';
  const rows = [...relations].sort((a, b) => a.id - b.id).map(r => { const mine = idOf(r._links.from.href) === id, o = mine ? r._links.to : r._links.from, kind = mine ? r.type : r.reverseType; return { r, other: app.wps.get(idOf(o.href)), oid: idOf(o.href), title: clean(o.title), label: RELATION[kind] ?? kind }; });
  const groups = Object.entries(Object.groupBy(rows, x => byType ? clean(x.other?._links.type?.title) || '-' : x.label));
  const line = x => `<wp-relation-row><div class="relation-row relation-row-${x.oid} op-focus-within"><div class="relation-row--grid"><div><button type="button" class="relation-row--type" data-original=".relation-row-${x.oid} .relation-row--type"><span class="__hl_inline_type_${idOf(x.other?._links.type?.href)}">${esc(byType ? x.label : clean(x.other?._links.type?.title))}</span></button></div><a class="relation-row--grid-id" href="${esc(app.url(x.oid, 'full', 'relations'))}">#${x.oid}</a><a class="relation-row--grid-subject" aria-label="${esc(`${x.label} ${x.title} (#${x.oid})`)}" href="${esc(app.url(x.oid, 'full', 'relations'))}">${esc(x.other?.subject ?? x.title)}</a><edit-form><op-editable-attribute-field><div class="inline-edit--container status -small"><div tabindex="-1">${x.other && schemaOf(x.other) ? field(x.other, 'status') : ''}</div></div></op-editable-attribute-field></edit-form><div class="relation-row--grid-actions"><button type="button" class="spot-link wp-relations--description-btn${x.r.description ? ' -visible' : ''}" title="${esc(x.r.description || 'Set or update description of this relation')}" data-original=".relation-row-${x.oid} .wp-relations--description-btn">${icon('icon-info1 icon-no-color -padded wp-relations--icon wp-relations--description-icon')}</button>${x.r._links.delete ? `<button type="button" class="spot-link relation-row--remove-btn" title="Remove relation" data-unrelate="${x.r.id}">${icon('icon-remove icon-no-color -padded wp-relations--icon')}</button>` : ''}</div></div></div></wp-relation-row>`;
  return `<wp-relations-tab><div class="detail-panel-description detail-panel--relations detail-panel--autocomplete-target"><div class="detail-panel-description-content"><wp-relations><div class="loading-indicator--location">${groups.length ? '' : '<div class="attributes-group--header"><div class="attributes-group--header-container"><h3 class="attributes-group--header-text">Relations</h3></div></div>'}${groups.map(([name, l], i) => `<wp-relations-group class="attributes-group"><div class="attributes-group--header"><div class="attributes-group--header-container"><h3 class="attributes-group--header-text relation-group--header">${esc(name)}</h3></div>${i ? '' : `<div class="attributes-group--header-toggle"><button id="wp-relation-group-by-toggle" type="button" class="button -small -transparent -with-icon icon-group-by icon-small hide-when-print" data-bytype><span>${byType ? 'Group by relation type' : 'Group by work package type'}</span></button></div>`}</div><div class="relation-container">${l.map(line).join('')}</div></wp-relations-group>`).join('')}${w._links.addRelation ? `<wp-relations-create><div class="wp-relations-create"><div class="wp-relations-create-button hide-when-print"><div class="grid-block"><div class="grid-content collapse"><button type="button" id="relation--add-relation" class="spot-link wp-inline-create--add-link" data-original="#relation--add-relation"><span class="spot-icon spot-icon_add"></span><span>Create new relation</span></button></div></div></div></div></wp-relations-create>` : ''}${kids && !jira() ? childrenHtml(kids.map(k => app.wps.get(k)).filter(Boolean), w) : ''}</div></wp-relations></div></div></wp-relations-tab>`;
}

function watchersHtml({ watchers }, w) {
  if (!watchers) return '<p>The watchers couldn\'t be read.</p>';
  return `<wp-watchers-tab><div id="detail-panel-watchers"><div><div class="work-package--watchers form--selected-value--list">${watchers.map(u => `<op-wp-watcher-entry><div class="op-wp-watcher form--selected-value--container op-focus-within"><span class="op-wp-watcher--form form--selected-value"><op-principal class="op-principal">${face(u._links.self.href, clean(u.name), 'mini')}<a href="${esc(u._links.self.href.replace('/api/v3', ''))}" target="_blank" class="op-principal--name">${esc(clean(u.name))}</a></op-principal></span>${w._links.removeWatcher ? `<button type="button" class="spot-link form--selected-value--remover" title="Remove watcher ${esc(clean(u.name))}" data-unwatcher="${u.id}">${icon('icon-remove')}</button>` : ''}</div></op-wp-watcher-entry>`).join('')}</div>${w._links.addWatcher ? '<div class="work-package--watchers-lookup hide-when-print"><form novalidate name="watcherForm"><op-user-autocompleter class="wp-watcher--autocomplete"><op-autocompleter class="op-autocompleter"><div class="inline-label"><ng-select role="listbox" class="ng-select ng-select-single ng-select-searchable ng-select-typeahead"><div class="ng-select-container"><div class="ng-value-container"><div class="ng-placeholder">Type to search</div><div class="ng-input"><input role="combobox" type="text" autocomplete="off" aria-expanded="false" aria-label="Add a watcher" data-watchfind></div></div><span class="ng-arrow-wrapper"><span class="ng-arrow"></span></span></div></ng-select></div></op-autocompleter></op-user-autocompleter></form></div>' : ''}</div></div></wp-watchers-tab>`;
}

const names = new Map();   // user href -> name: activities name their author only by address
const asking = new Map();
/** What the tabs show, each part on its own: one that can't be read doesn't hold up the others. */
function loadMore(of, again = false) {
  if (asking.has(of) && !again) return asking.get(of);
  const or = p => p.catch(() => null), path = `/api/v3/work_packages/${of}`;
  const run = (async () => {
    const [kids, activities, relations, watchers, files] = await Promise.all([
      jira() ? null : or(get(`/api/v3/work_packages?pageSize=500&sortBy=${encodeURIComponent('[["id","asc"]]')}&filters=${encodeURIComponent(JSON.stringify([{ parent: { operator: '=', values: [of] } }]))}`).then(async d => {
        const all = d._embedded.elements;
        for (const w of all) app.wps.set(String(w.id), w);
        await Promise.all(all.map(w => loadSchema(w).catch(() => {})));
        return all.map(w => String(w.id));
      })),
      or(get(`${path}/activities`).then(async d => {
        const all = d._embedded.elements;
        await Promise.all([...new Set(all.map(a => a._links.user?.href).filter(h => h && !names.has(h)))].map(h => once(h).then(u => names.set(h, clean(u.name)), () => {})));
        return all;
      })),
      or(get(`${path}/relations`).then(async d => {
        const all = d._embedded.elements, ids = [...new Set(all.flatMap(r => [idOf(r._links.from.href), idOf(r._links.to.href)]))].filter(x => x !== of && !app.wps.has(x));
        if (ids.length) for (const w of (await get(`/api/v3/work_packages?pageSize=${ids.length}&filters=${encodeURIComponent(JSON.stringify([{ id: { operator: '=', values: ids } }]))}`))._embedded.elements) app.wps.set(String(w.id), w);
        await Promise.all(all.flatMap(r => [r._links.from, r._links.to]).map(l => app.wps.get(idOf(l.href))).filter(Boolean).map(w => loadSchema(w).catch(() => {})));
        return all.filter(r => [r._links.from, r._links.to].every(l => idOf(l.href) === of || app.wps.has(idOf(l.href))));   // the rest is out of this user's sight
      })),
      or(get(`${path}/watchers`).then(d => d._embedded.elements)),
      or(get(`${path}/attachments`).then(d => d._embedded.elements)),
    ]);
    more.set(of, { kids, activities, relations, watchers, files });
    if (of === id) { put(part('tabs'), tabsHtml(wp())); if (tab !== 'overview') paintPane(); }
  })().finally(() => asking.delete(of));
  asking.set(of, run);
  return run;
}

// ─── Showing one ──────────────────────────────────────────────────────────────

function open(next, nextTab) {
  const other = next !== id, moved = other || nextTab !== tab;
  id = next; tab = nextTab;
  if (other) { host.querySelectorAll('[data-part]').forEach(p => { p._html = null; if (p.dataset.part !== 'pane' && p.dataset.part !== 'field') p.replaceChildren(); }); const v = host.querySelector('.work-package--single-view'); if (v) v._groups = null; requestAnimationFrame(() => { for (const s of ['.work-packages--details-content', '.work-package-details-tab']) host?.querySelector(s)?.scrollTo(0, 0); }); }
  const ready = () => { if (id !== next) return; if (full) paint(); if (moved || !part('pane')?.firstElementChild) paintPane(moved); else paint(); if (!full) paint(); };
  put(part('tabs'), tabsHtml(wp()));
  const known = wp();
  if (known) loadSchema(known).then(ready, fail); else get(`/api/v3/work_packages/${next}`).then(async w => { app.wps.set(next, w); await loadSchema(w); ready(); }, fail);
  loadMore(next);
}
function fail(e) { if (e.status === 401 || e.status === 403 || e.status === 404) app.original(null); else toast(`#${id} couldn't be loaded: ${e.message}`, 'error'); }

const SPLIT_W = 'openProject-splitViewFlexBasis', FULL_W = 'openProject-fullViewFlexBasis';   // OpenProject's own keys
const width = (key, or) => { let w = 0; try { w = parseInt(localStorage.getItem(key), 10); } catch { /* storage blocked */ } return `${Math.max(530, w || or)}px`; };
export const story = {
  init(a) { app = a; wire(); },
  split(box, next, nextTab) {
    if (!next) { host = id = null; box.replaceChildren(); box.style.flexBasis = ''; return; }
    full = false;
    if (!box.firstElementChild) {
      box.innerHTML = splitHtml;
      box.style.flexBasis = width(SPLIT_W, box.offsetWidth);
      id = null;
    }
    host = box;
    open(next, nextTab);
  },
  full(content, next, nextTab) {
    full = true;
    let page = $('#blm-fast-full');
    if (!page) { const t = document.createElement('template'); t.innerHTML = fullHtml; page = t.content.firstElementChild; content.append(page); id = null; }
    else if (next !== id) { const t = document.createElement('template'); t.innerHTML = fullHtml; page.replaceWith(page = t.content.firstElementChild); id = null; }   // jira-skin.js has taken the old one apart
    host = page;
    page.querySelector('.work-packages-full-view--split-right').style.flexBasis = width(FULL_W, 0);
    open(next, nextTab === 'overview' ? 'activity' : nextTab);
  },
  leaveFull() { const page = $('#blm-fast-full'); if (!page) return; page.remove(); host = id = null; full = false; },
  /** One work package has new values: the one shown, or one among its relations. */
  repaint(of) {
    if (!host) return;
    if (of === id) { paint(); loadMore(of, true); } else if (tab === 'relations' && more.get(id)?.kids?.includes(of)) paintPane(); else if (tab === 'relations' && more.get(id)?.relations?.some(r => [r._links.from.href, r._links.to.href].some(h => idOf(h) === of))) paintPane();
  },
  logTime, remove,
};

// ─── Dialogs ──────────────────────────────────────────────────────────────────

let modal = null;
function closeModal() { modal?.remove(); modal = null; }
function openModal(inner, cls = '') {
  closeModal();
  modal = document.createElement('op-modal-overlay');
  modal.innerHTML = `<div tabindex="0" class="spot-modal-overlay spot-modal-overlay_active"><button type="button" class="spot-button spot-modal-overlay--close-button" title="Close" data-close><span class="spot-icon spot-icon_close"></span></button><div class="spot-modal ${cls}" role="dialog" aria-modal="true">${inner}</div></div>`;
  document.body.append(modal);
  modal.addEventListener('pointerdown', e => { if (e.target.matches('.spot-modal-overlay')) closeModal(); });
  modal.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
  modal.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); closeModal(); }
    if (e.key !== 'Tab') return;
    const all = [...modal.querySelectorAll('button, input, select, a[href]')].filter(x => !x.disabled && x.offsetWidth), i = all.indexOf(document.activeElement);
    if (e.shiftKey ? i <= 0 : i === all.length - 1) { e.preventDefault(); all.at(e.shiftKey ? -1 : 0)?.focus(); }
  });
  return modal;
}

const activityOf = new Map();   // project -> Promise<what a time entry there may use>
async function logTime(of) {
  const w = app.wps.get(of) ?? await get(`/api/v3/work_packages/${of}`), project = idOf(w._links.project.href);
  const form = () => send('POST', '/api/v3/time_entries/form', { spentOn: today(), _links: { workPackage: { href: `/api/v3/work_packages/${of}` } } });
  if (!activityOf.has(project)) activityOf.set(project, form().catch(e => { activityOf.delete(project); throw e; }));
  const row = (name, inner, need, size = '') => `<div class="attributes-map--key${need ? ' -required' : ''}">${name}</div><div class="attributes-map--value"><div class="inline-edit--container -active${size}">${inner}</div></div>`;
  const m = openModal(`<form novalidate><div class="spot-modal--header"><span class="spot-icon spot-icon_time"></span><span>Log time</span></div><div class="spot-divider"></div><div class="spot-modal--body spot-modal--body_no-scroll spot-container"><te-form><edit-form><div class="attributes-map">
    <div style="display: contents" data-who hidden></div>
    ${row('Date', `<div class="inline-edit--active-field inplace-edit spentOn"><input type="date" class="spot-input flatpickr-input" name="day" id="wp-new-inline-edit--field-spentOn" value="${today()}" data-value="${today()}" aria-label="Date" required></div>`, true, ' -tiny')}
    ${row('Hours', '<div class="inline-edit--active-field inplace-edit hours"><input type="text" inputmode="decimal" class="inline-edit--field op-input" name="hours" id="wp-new-inline-edit--field-hours" value="1" aria-label="Hours" required autocomplete="off"></div>', true, ' -tiny')}
    ${row('Activity', '<div class="inline-edit--active-field inplace-edit activity"><select class="inline-edit--field activity op-input" name="activity" aria-label="Activity"><option value="">Loading...</option></select></div>', true)}
    ${row('Comment', '<div class="inline-edit--active-field inplace-edit comment"><input type="text" class="inline-edit--field op-input" name="comment" maxlength="255" aria-label="Comment" autocomplete="off"></div>')}
  </div><p class="blm-fast-bad" role="alert"></p></edit-form></te-form></div><div class="spot-action-bar"><div class="spot-action-bar--right"><button type="button" class="button button_no-margin spot-modal--cancel-button spot-action-bar--action" data-close>Cancel</button><button class="button button_no-margin -highlight spot-action-bar--action">Save</button></div></div></form>`, 'spot-modal_allow-overflow');
  const f = m.querySelector('form'), el = f.elements, bad = t => { m.querySelector('.blm-fast-bad').textContent = t; }, go = f.querySelector('.-highlight');
  el.day.oninput = () => { el.day.dataset.value = el.day.value; };
  el.hours.focus(); el.hours.select();
  activityOf.get(project).then(d => {
    const all = d._embedded.schema.activity?._embedded?.allowedValues ?? [], now = d._embedded.payload._links.activity?.href;
    const who = d._embedded.schema.user, people = who?._links?.allowedValues?.href;
    if (who?.writable && people) {   // may log for others: the list is read when it is wanted
      const box = m.querySelector('[data-who]');
      box.innerHTML = row('User', `<div class="inline-edit--active-field inplace-edit user"><select class="inline-edit--field user op-input" name="user" aria-label="User"><option value="/api/v3/users/${esc(cfg.me.id)}">${esc(cfg.me.name)}</option></select></div>`, true);
      box.hidden = false;
      el.user.addEventListener('pointerdown', () => once(`${people}${people.includes('?') ? '&' : '?'}pageSize=500`).then(x => { const now = el.user.value; el.user.innerHTML = x._embedded.elements.map(u => `<option value="${esc(u._links.self.href)}"${u._links.self.href === now ? ' selected' : ''}>${esc(clean(u.name))}</option>`).join(''); }, () => {}), { once: true });
    }
    el.activity.innerHTML = all.map(a => { const h = a._links.self.href; return `<option value="${esc(h)}"${h === now ? ' selected' : ''}>${esc(clean(a.name))}</option>`; }).join('');
  }, e => bad(e.message));
  f.onsubmit = async e => {
    e.preventDefault();
    const h = readHours(el.hours.value);
    if (!h || h > 24) { bad(h > 24 ? 'A day has 24 hours.' : 'Write hours like 1.5, 1h30 or 90m.'); el.hours.focus(); return; }
    if (!el.day.value) { bad('Choose a day.'); return; }
    go.disabled = true; bad('');
    try {
      await send('POST', '/api/v3/time_entries', { spentOn: el.day.value, hours: isoHours(h), comment: { raw: el.comment.value.trim() }, _links: { workPackage: { href: `/api/v3/work_packages/${of}` }, ...(el.activity.value ? { activity: { href: el.activity.value } } : {}), ...(el.user && !el.user.value.endsWith(`/${cfg.me.id}`) ? { user: { href: el.user.value } } : {}) } });
      closeModal();
      toast('Successful creation.');
      app.changed(of);
    } catch (x) { go.disabled = false; bad(x.message); }
  };
}

/** Deleting asks first, and names the children that would go with it. */
async function remove(of) {
  const w = app.wps.get(of), kids = w._links.children ?? [];
  const m = openModal(`<div class="spot-modal--header">Confirm deletion of work package</div><div class="spot-modal--body spot-container"><p><span>Are you sure you want to delete the work package</span> <strong>${esc(w.subject)}</strong> <span>?</span></p>${kids.length ? `<div><p class="danger-zone--warning"><span class="icon-context icon-error"></span><strong>Warning: </strong><span>The work package has ${kids.length} work package children:</span></p><ul>${kids.map(k => `<li>#<span>${idOf(k.href)}</span> <span>${esc(clean(k.title))}</span></li>`).join('')}</ul><p><span>All child work packages and their descendants will also be recursively deleted.</span></p></div><div><label class="form--label-with-check-box -no-ellipsis"><div class="form--check-box-container"><input type="checkbox" class="form--check-box" data-sure></div> I acknowledge that ALL descendants of the listed work packages will be recursively deleted.</label></div>` : ''}</div><div class="spot-action-bar"><div class="spot-action-bar--right"><button type="button" class="button button_no-margin spot-modal--cancel-button spot-action-bar--action" data-close>Cancel</button><button type="button" class="button button_no-margin -danger spot-action-bar--action" data-go${kids.length ? ' disabled' : ''}><span class="spot-icon spot-icon_delete"></span> Delete</button></div></div>`);
  const go = m.querySelector('[data-go]');
  m.querySelector('.spot-modal--cancel-button').focus();
  m.querySelector('[data-sure]')?.addEventListener('change', e => { go.disabled = !e.target.checked; });
  go.onclick = async () => {
    go.disabled = true;
    try {
      await send('DELETE', `/api/v3/work_packages/${of}`);
      closeModal();
      toast('Successful deletion.');
      app.wps.delete(of);
      if (id === of) app.go(app.url(null), { replace: true });
      app.load();
    } catch (x) { toast(x.message, 'error'); closeModal(); }
  };
}

// ─── Writing ──────────────────────────────────────────────────────────────────

let kit = null;
/** The editor of the Cards pages, dressed as OpenProject's (editor.css). Loaded when first needed. */
async function editor() {
  if (kit) return kit;
  const at = p => chrome.runtime.getURL(p);
  const [{ openEditor }, page, api] = await Promise.all([import(at('pages/worklist-editor.js')), fetch(at('pages/worklist.html')).then(r => r.text()), import(at('shared/api.js'))]);
  const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: at('content/fast/editor.css') });
  await new Promise(r => { link.onload = link.onerror = r; document.head.append(link); });
  const shapes = new Map([...new DOMParser().parseFromString(page, 'text/html').querySelectorAll('symbol')].map(s => [s.id, [s.getAttribute('viewBox'), s.innerHTML]]));
  const people = new Map();
  kit = {
    openEditor, api,
    with: {
      safe: tame, pictures: root => { for (const i of root.querySelectorAll('img[data-blob]')) i.src = i.dataset.blob; },
      icon: n => { const [box, d] = shapes.get(n) ?? ['0 0 16 16', '']; return `<svg class="ic" viewBox="${box}" aria-hidden="true">${d}</svg>`; },
      personHtml: (href, name) => `<span class="who op-principal">${face(href, name, 'mini')}<span class="w">${esc(name)}</span></span>`,
      people: () => { const p = idOf(wp()._links.project.href); if (!people.has(p)) people.set(p, api.fetchMentionable(p).catch(e => { people.delete(p); throw e; })); return people.get(p); },
      stories: api.searchWorkPackages,
      storyHtml: s => `<small>#${esc(s.id)}</small><span class="w">${esc(clean(s.title))}</span>`,
    },
  };
  return kit;
}
const drafts = new Map();
async function writeText(box, key, { raw = '', html = '', label, save, done, onSave }) {
  const { openEditor, with: w } = await editor(), of = id;
  if (!box.isConnected || of !== id) return;
  const k = `${of}:${key}`, was = [...box.childNodes], end = () => { box.replaceChildren(...was); done?.(); };
  openEditor(box, { ...w, id: of, raw, html, draft: drafts.get(k), label, save, onDraft: d => { if (d) drafts.set(k, d); else drafts.delete(k); }, onCancel: end, async onSave(text, b) { await onSave(text, b); drafts.delete(k); end(); } }).focus();
  box.querySelector('.page').classList.add('op-uc-container');   // OpenProject's own text styles
}
function describe(box) {
  const w = wp(), of = id, from = w.description?.raw ?? '';
  let sure = false;
  writeText(box, 'description', {
    raw: from, html: w.description?.html ?? '', label: 'Description', save: 'Save', done: () => { box._html = null; paint(); },
    async onSave(raw, b) {
      const now = await get(`/api/v3/work_packages/${of}`);
      if ((now.description?.raw ?? '') !== from && !sure) { sure = true; b.textContent = 'Overwrite'; throw new Error('Someone else changed this description while you were writing. Nothing is saved yet: copy what you need, or press Overwrite to replace their version with yours.'); }
      const saved = await send('PATCH', `/api/v3/work_packages/${of}`, { lockVersion: now.lockVersion, description: { raw } });
      app.wps.set(of, saved);
      toast('Successful update.');
    },
  });
}
function say(quote = '') {
  const box = part('pane')?.querySelector('[data-say]'), of = id;
  if (!box) return;
  if (quote) drafts.set(`${of}:comment`, { raw: quote });
  writeText(box, 'comment', { label: 'Comment', save: 'Submit', async onSave(raw) { await send('POST', `/api/v3/work_packages/${of}/activities`, { comment: { raw } }); toast('The comment was successfully added.'); setTimeout(() => loadMore(of, true)); } });
}

// ─── Used ─────────────────────────────────────────────────────────────────────

async function attach(files, of = id) {
  if (!files.length || !wp()?._links.addAttachment) return;
  const { api } = await editor();
  for (const f of files) {
    const note = () => part('pane')?.querySelector('.blm-fast-upload'), tell = t => { const n = note(); if (n) { n.hidden = !t; n.textContent = t; } };
    try { await api.uploadAttachment(of, f, { onProgress: p => tell(`${f.name}: ${Math.round(p * 100)} %`) }); } catch (e) { toast(`${f.name} wasn't added: ${e.message}`, 'error'); }
    tell('');
  }
  await loadMore(of, true);
  document.dispatchEvent(new CustomEvent('blm-files', { detail: of }));   // jira-skin.js reads its cards again
}

function wire() {
  document.addEventListener('click', async e => {
    const t = e.target, hit = s => { const b = t.closest?.(s); return b && host?.contains(b) ? b : null; };
    if (!host || !host.contains(t)) return;
    let b;
    if ((b = hit('[data-original]'))) { app.original(b.dataset.original, tab === 'relations' && !full ? app.url(id, 'split', 'relations') : undefined); return; }
    if (hit('[data-back]')) { app.back(); return; }
    if (hit('[data-shut]')) { app.go(app.url(null)); return; }
    if (hit('[data-full]')) { app.go(app.url(id, 'full', tab)); return; }
    if ((b = hit('[data-more]'))) { app.wpMenu(id, { under: b, right: full }, false); return; }
    if ((b = hit('.add-work-package'))) { app.createMenu(b); return; }
    if (hit('#work-packages-zen-mode-toggle-button')) { document.body.classList.toggle('zen-mode'); (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}); return; }
    if ((b = hit('[data-log], .spentTime .icon-time'))) { e.preventDefault(); logTime(id); return; }
    if (hit('[data-orphan]')) { app.write(id, { _links: { parent: { href: null } } }).catch(() => {}); return; }
    const w = wp();
    if ((b = hit('[data-watch]'))) {
      b.disabled = true;
      const l = w._links.unwatch ?? w._links.watch;
      try { await send((l.method ?? (w._links.unwatch ? 'delete' : 'post')).toUpperCase(), l.href, l.payload ?? (w._links.unwatch ? undefined : { user: { href: `/api/v3/users/${cfg.me?.id}` } })); app.changed(id, { reload: false }); loadMore(id, true); } catch (x) { toast(x.message, 'error'); b.disabled = false; }
      return;
    }
    if ((b = hit('[data-action]'))) { b.disabled = true; try { await send('POST', `${b.dataset.action}/execute`, { lockVersion: w.lockVersion, _links: { workPackage: { href: w._links.self.href } } }); app.changed(id); } catch (x) { toast(x.message, 'error'); b.disabled = false; } return; }
    if ((b = hit('[data-unrelate]'))) { b.disabled = true; try { await send('DELETE', `/api/v3/relations/${b.dataset.unrelate}`); toast('Successful update.'); loadMore(id, true); } catch (x) { toast(x.message, 'error'); b.disabled = false; } return; }
    if ((b = hit('[data-unwatcher]'))) { b.disabled = true; try { await send('DELETE', `/api/v3/work_packages/${id}/watchers/${b.dataset.unwatcher}`); app.changed(id, { reload: false }); loadMore(id, true); } catch (x) { toast(x.message, 'error'); b.disabled = false; } return; }
    if ((b = hit('[data-unfile]'))) { b.disabled = true; try { await send('DELETE', `/api/v3/attachments/${b.dataset.unfile}`); loadMore(id, true); } catch (x) { toast(x.message, 'error'); b.disabled = false; } return; }
    if (hit('[data-bytype]')) { byType = !byType; paintPane(); return; }
    if (hit('[data-attach]')) { host.querySelector('#attachment_files')?.click(); return; }
    if ((b = hit('[data-talk]'))) { const l = b.closest('.work-package-details-activities-list'), only = b.dataset.only !== '1'; b.dataset.only = only ? '1' : ''; b.textContent = only ? 'Show all activities' : 'Show activities with comments only'; l.querySelectorAll('.work-package-details-activities-activity').forEach(a => { a.hidden = only && !a.querySelector('.message .op-uc-container, .op-uc-container'); }); return; }
    if (hit('.work-package-comment')) { say(); return; }
    if ((b = hit('[data-quote]'))) { const a = more.get(id).activities.find(x => String(x.id) === b.dataset.quote); say(`${names.get(a._links.user.href) ?? ''} wrote:\n${a.comment.raw.replace(/^/gm, '> ')}\n\n`); return; }
    if ((b = hit('[data-comment]'))) {
      const a = more.get(id).activities.find(x => String(x.id) === b.dataset.comment), of = id;
      writeText(b.closest('.op-user-activity').querySelector('.user-comment'), `c${a.id}`, { raw: a.comment.raw, html: a.comment.html, label: 'Comment', save: 'Submit', async onSave(raw) { await kit.api.updateComment(a.id, raw); setTimeout(() => loadMore(of, true)); } });
      return;
    }
    if ((b = hit('[data-unchild]'))) { e.preventDefault(); const of = id; app.write(b.dataset.unchild, { _links: { parent: { href: null } } }).then(() => loadMore(of, true), () => {}); return; }
    if ((b = hit('.op-wp-status-button--button')) && !jira()) {   // jira-skin.js opens its own picker
      const all = await choices(w, 'status').catch(x => (toast(x.message, 'error'), []));
      if (all.length) showMenu(all.map(o => ({ text: o.name, cls: `__hl_inline_status_${idOf(o.href)}`, run: () => app.write(w.id, { _links: { status: { href: o.href, title: o.name } } }).catch(() => {}) })), { id: 'wp-status-context-menu', under: b });
      return;
    }
    const f = hit('.inline-edit--display-field.-editable');
    if (!f || t.closest('a')) return;
    if (f.dataset.fieldName === 'description') { if (!getSelection().toString()) describe(f.closest('.inline-edit--container')); return; }
    const rel = f.closest('.relation-row');
    if (rel && jira()) return;   // jira-skin.js opens its picker
    app.startEdit(f, f.closest('tr[data-work-package-id]')?.dataset.workPackageId ?? /relation-row-(\d+)/.exec(rel?.className)?.[1] ?? id);
  });
  document.addEventListener('change', e => { if (host?.contains(e.target) && e.target.id === 'attachment_files') { attach([...e.target.files]); e.target.value = ''; } });
  // Icons of a comment show while the pointer is on it.
  const near = on => e => { const a = e.target.closest?.('.op-user-activity'); if (a && host?.contains(a) && !a.contains(e.relatedTarget)) { const i = a.querySelector('.comments-icons'); if (i) i.hidden = !on; } };
  document.addEventListener('pointerover', near(true), { passive: true });
  document.addEventListener('pointerout', near(false), { passive: true });

  // Files dropped anywhere on the story are added to it; pictures dropped on a text go into the text.
  const files = e => e.dataTransfer?.types.includes('Files') && host?.contains(e.target) && !e.target.closest('.editor');
  document.addEventListener('dragover', e => { if (files(e)) { e.preventDefault(); host.querySelector('.op-file-section--drop-box')?.classList.add('op-file-section--drop-box_dragging'); } });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) host?.querySelector('.op-file-section--drop-box')?.classList.remove('op-file-section--drop-box_dragging'); });
  document.addEventListener('drop', e => { if (!files(e) || e.defaultPrevented) return; e.preventDefault(); host.querySelector('.op-file-section--drop-box')?.classList.remove('op-file-section--drop-box_dragging'); if (tab !== 'files') app.go(app.url(id, full ? 'full' : 'split', 'files')); attach([...e.dataTransfer.files]); });

  // A new watcher: names of the project's people as they are typed.
  document.addEventListener('input', async e => {
    if (!e.target.matches?.('[data-watchfind]')) return;
    const input = e.target, box = input.closest('ng-select'), q = input.value.trim().toLowerCase();
    box.querySelector('.ng-placeholder').style.visibility = input.value ? 'hidden' : '';
    box.querySelector('.ng-dropdown-panel')?.remove();
    if (!q) return;
    const all = (await once(`/api/v3/work_packages/${id}/available_watchers?pageSize=1000`).catch(() => null))?._embedded?.elements ?? [];
    if (!input.isConnected || input.value.trim().toLowerCase() !== q) return;
    const have = new Set(more.get(id)?.watchers?.map(u => String(u.id))), hits = all.filter(u => !have.has(String(u.id)) && u.name.toLowerCase().includes(q)).slice(0, 20), p = document.createElement('ng-dropdown-panel');
    p.className = 'ng-dropdown-panel ng-select-bottom';
    p.style.opacity = 1;
    p.innerHTML = `<div class="ng-dropdown-panel-items scroll-host">${hits.map((u, i) => `<div class="ng-option${i ? '' : ' ng-option-marked'}" role="option" data-u="${esc(u._links.self.href)}"><span class="ng-option-label">${esc(clean(u.name))}</span></div>`).join('') || '<div class="ng-option ng-option-disabled">No items found</div>'}</div>`;
    box.append(p);
    const add = async o => { if (!o) return; try { await send('POST', `/api/v3/work_packages/${id}/watchers`, { user: { href: o.dataset.u } }); app.changed(id, { reload: false }); loadMore(id, true); } catch (x) { toast(x.message, 'error'); } };
    p.onpointerdown = x => { x.preventDefault(); add(x.target.closest('[data-u]')); };
    input.onkeydown = x => { if (x.key === 'Enter') { x.preventDefault(); add(p.querySelector('.ng-option-marked[data-u]')); } else if (x.key === 'Escape') { x.stopPropagation(); p.remove(); } };
    input.onblur = () => p.remove();
  });

  // The width of the split view, dragged at its edge.
  document.addEventListener('pointerdown', e => {
    const g = e.target.closest?.('.work-packages--details .work-packages--resizer, .work-packages-full-view--resizer .work-packages--resizer');
    if (!g || e.button) return;
    e.preventDefault();
    const box = full ? g.closest('.work-packages-full-view--split-right') : host, x = e.clientX, w0 = box.offsetWidth;
    let w = w0, frame = 0;
    const move = m => { w = Math.max(530, w0 - (m.clientX - x)); g.classList.toggle('-error-font', w0 - (m.clientX - x) < 530); frame ||= requestAnimationFrame(() => { frame = 0; box.style.flexBasis = `${w}px`; }); };
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); g.classList.remove('-error-font'); try { localStorage.setItem(full ? FULL_W : SPLIT_W, String(w)); } catch { /* storage blocked */ } };
    addEventListener('pointermove', move); addEventListener('pointerup', end);
  });
}
