// worklist-sources.js — where worklist.js gets its lists from, all in one shape:
// { view: { name, project, columns, groupBy, groups: [{ label, href, note, count, points, ids }], total, points, pages, sorted }, rows, schemas }
//
//   queryView      a saved view, as OpenProject runs it
//   backlogsView   the Backlogs page: one group per open version, stories in backlog order
//   inboxView      the notification centre: the stories with unread notifications, by day
//
// `schemas` is [[href, { names, types, write, groups }]]: what a work package type's fields are
// called, what they hold, which can be changed, and the groups OpenProject shows them in.

import {
  fetchQuery, fetchAllVersions, fetchProjectWorkPackages, fetchNotifications, fetchRawWorkPackages, fetchSchema, idFromHref,
} from '../shared/api.js';

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();   // OpenProject's titles can hold line breaks
const idOf = href => decodeURIComponent(String(href).split('/').pop());

export function readSchema(s) {
  const fields = Object.entries(s).filter(([, v]) => v?.name && v.type);
  const pick = f => Object.fromEntries(fields.map(([k, v]) => [k, f(v)]));
  return {
    names: pick(v => clean(v.name)), types: pick(v => v.type), write: pick(v => v.writable === true),
    groups: (s._attributeGroups ?? []).filter(g => Array.isArray(g.attributes)).map(g => [g.name, g.attributes]),
  };
}

const sum = rows => rows.reduce((n, w) => n + (w.storyPoints ?? 0), 0);

export async function queryView({ query, project }, { pages, signal }) {
  const got = await Promise.all(Array.from({ length: pages }, (_, i) => fetchQuery(query, { project, offset: i + 1, signal })));
  const q = got[0], r = q._embedded.results;
  const rows = got.flatMap(p => p._embedded.results._embedded.elements);
  const ids = rows.map(w => String(w.id));
  let from = 0;   // rows come sorted by group, so each group is simply the next `count` rows
  const valueLink = g => [g._links?.valueLink ?? []].flat()[0]?.href ?? null;
  return {
    rows,
    schemas: (r._embedded.schemas?._embedded?.elements ?? []).map(s => [s._links.self.href, readSchema(s)]),
    view: {
      name: query ? q.name ?? 'Work packages' : 'All open',   // OpenProject calls a project's own view just "default" here
      project: clean(q._links.project?.title),
      columns: q._links.columns.map(c => ({ id: idOf(c.href), title: clean(c.title) })),
      sorted: Object.fromEntries((q._links.sortBy ?? []).map(l => /^(.+)-(asc|desc)$/.exec(idOf(l.href))?.slice(1)).filter(Boolean)),
      groupBy: r.groups && q._links.groupBy?.href ? idOf(q._links.groupBy.href) : null,
      groups: r.groups
        ? r.groups.map(g => ({ label: clean(g.value === true ? 'Yes' : g.value === false ? 'No' : g.value) || 'None', href: valueLink(g), count: g.count, points: g.sums?.storyPoints ?? null, ids: ids.slice(from, from += g.count) }))
        : [{ label: null, count: r.total, points: null, ids }],
      total: r.total,
      points: r.totalSums?.storyPoints ?? null,
      pages: got.length,
    },
  };
}

/** The schemas the rows name, each read once. A type whose schema can't be read stays read-only. */
async function schemasOf(rows, known) {
  const hrefs = [...new Set(rows.map(w => w._links.schema?.href).filter(h => h && !known.has(h)))];
  return (await Promise.all(hrefs.map(h => fetchSchema(h).then(s => [h, readSchema(s)], () => null)))).filter(Boolean);
}

const DAY = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short' });
const day = d => DAY.format(new Date(`${d}T12:00:00`));

export async function backlogsView({ project }, { known }) {
  const open = (await fetchAllVersions(project)).filter(v => v.status === 'open');
  // Sprints by date, then the versions without one (the product backlogs).
  open.sort((a, b) => (a.startDate ?? '9999').localeCompare(b.startDate ?? '9999') || a.name.localeCompare(b.name));
  const all = open.length ? await fetchProjectWorkPackages(project, [{ version_id: { operator: '=', values: open.map(v => String(v.id)) } }]) : [];
  const rows = all.filter(w => !/^task$/i.test(clean(w._links.type?.title)));   // tasks belong to their story, as on OpenProject's page
  rows.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || a.id - b.id);
  return {
    rows,
    schemas: await schemasOf(rows, known),
    view: {
      name: 'Backlogs',
      project: clean(open[0]?._links.definingProject?.title),
      columns: [['type', 'Type'], ['id', 'ID'], ['subject', 'Subject'], ['assignee', 'Assignee'], ['priority', 'Priority'], ['status', 'Status'], ['storyPoints', 'Story Points'], ['customField6', 'Label']].map(([id, title]) => ({ id, title })),
      groupBy: 'version',
      groups: open.map(v => {
        const mine = rows.filter(w => idFromHref(w._links.version?.href) === String(v.id));
        return { label: clean(v.name), href: v._links.self.href, note: v.startDate && v.endDate ? `${day(v.startDate)} – ${day(v.endDate)}` : '', count: mine.length, points: sum(mine), ids: mine.map(w => String(w.id)), keep: true };
      }),
      total: rows.length,
      points: sum(rows),
      pages: 1,
    },
  };
}

const REASON = { mentioned: 'Mentioned you', assigned: 'Assigned to you', responsible: 'You are accountable', watched: 'You watch it', dateAlert: 'Date alert', commented: 'New comment', created: 'Created', processed: 'Status changed', prioritized: 'Priority changed', scheduled: 'Dates changed', subscribed: 'Subscribed', shared: 'Shared with you', reminder: 'Reminder' };
const WHEN = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });

export async function inboxView(_, { pages, known }) {
  const got = await fetchNotifications({ pages });
  const notes = {};   // story id -> { ids, reasons, at, by }, newest notification first
  for (const n of got.items) {
    const m = /\/work_packages\/(\d+)$/.exec(n._links.resource?.href ?? '');
    if (!m) continue;
    const x = notes[m[1]] ??= { ids: [], reasons: [], at: n.createdAt, by: clean(n._links.actor?.title) };
    x.ids.push(n.id);
    const why = REASON[n.reason] ?? n.reason;
    if (!x.reasons.includes(why)) x.reasons.push(why);
  }
  const rows = Object.keys(notes).length ? await fetchRawWorkPackages(Object.keys(notes)) : [];
  rows.sort((a, b) => notes[b.id].at.localeCompare(notes[a.id].at));
  const now = new Date(), dayOf = iso => { const d = new Date(iso), days = Math.round((new Date(now).setHours(12, 0, 0, 0) - new Date(d).setHours(12, 0, 0, 0)) / 864e5); return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : 'Earlier'; };
  const groups = Object.entries(Object.groupBy(rows, w => dayOf(notes[w.id].at))).map(([label, ws]) => ({ label, count: ws.length, points: null, ids: ws.map(w => String(w.id)) }));
  for (const x of Object.values(notes)) x.when = WHEN.format(new Date(x.at));
  return {
    rows, notes,
    schemas: await schemasOf(rows, known),
    view: {
      name: 'Notifications', project: '',
      columns: [['type', 'Type'], ['id', 'ID'], ['subject', 'Subject'], ['reason', 'Why'], ['noticed', 'When'], ['project', 'Project'], ['status', 'Status'], ['assignee', 'Assignee'], ['read', '']].map(([id, title]) => ({ id, title })),
      groupBy: null, groups, total: rows.length, points: null, pages, unread: got.total, more: got.items.length < got.total,
    },
  };
}
