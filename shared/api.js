// api.js — OpenProject REST API client for Backlog Monitor
//
// Fetches projects, open sprint versions, and work packages using the
// browser's existing session cookies (credentials: 'include') — no API
// key required, same mechanism used by the backlog-summary-report extension.
//
// All exports are pure async functions; no side-effects at module load time.

'use strict';

import { getHost } from './config.js';

/** The configured backlog origin; throws NO_HOST before setup. */
async function base() {
  const host = await getHost();
  if (host) return host;
  const err = new Error('No backlog host set — open the extension setup page.');
  err.code = 'NO_HOST';
  throw err;
}

// ─── Core fetch ─────────────────────────────────────────────────────────────

const READ_TIMEOUT_MS  = 15000;
const WRITE_TIMEOUT_MS = 20000;
const BLOB_TIMEOUT_MS  = 30000;
const UPLOAD_STALL_MS  = 60000;   // an upload may take as long as it needs, but not stand still this long
const PAGE_CONCURRENCY = 4;

const inflightGets = new Map();   // path -> Promise<Object>

function timeoutSignal(ms, callerSignal) {
  const timer = AbortSignal.timeout(ms);
  return callerSignal ? AbortSignal.any([timer, callerSignal]) : timer;
}

function mapTimeoutError(err, timeoutMs, label) {
  if (err?.name !== 'TimeoutError') return err;
  const te = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s (${label})`);
  te.code = 'TIMEOUT';
  return te;
}

async function withTimeout(timeoutMs, label, fn) {
  try {
    return await fn();
  } catch (err) {
    throw mapTimeoutError(err, timeoutMs, label);
  }
}

async function apiFetch(path, { timeoutMs = READ_TIMEOUT_MS, signal, detail = false } = {}) {
  if (!signal && inflightGets.has(path)) return structuredClone(await inflightGets.get(path));

  const run = withTimeout(timeoutMs, path, async () => {
    const BASE = await base();
    const res = await fetch(`${BASE}${path}`, {
      credentials: 'include',
      headers: { Accept: 'application/hal+json' },
      signal: timeoutSignal(timeoutMs, signal),
    });

    if (res.status === 401 || res.status === 403) {
      const err = new Error('Not authenticated — please log in to the backlog.');
      err.code = 'NOT_AUTHENTICATED';
      throw err;
    }

    if (!res.ok) {
      // Only callers that ask (My board) get OpenProject's own message; everyone else keeps the short form.
      const msg = detail ? await res.json().then(b => b?.message ?? '', () => '') : '';
      throw new Error(msg ? `${msg} (HTTP ${res.status})` : `HTTP ${res.status} for ${path}`);
    }
    return res.json();
  });

  if (signal) return run;
  inflightGets.set(path, run);
  try {
    return structuredClone(await run);
  } finally {
    inflightGets.delete(path);
  }
}

/** Collects page 1 plus pages 2..N (in parallel batches) from a HAL collection. */
async function collectPages(pageUrl, defaultSize, maxPages = Infinity) {
  if (maxPages < 1) return [];
  const first = await apiFetch(pageUrl(1));
  const items = [...(first._embedded?.elements ?? [])];
  const pageSize = first.pageSize ?? defaultSize;
  const totalPages = Math.min(maxPages, Math.ceil((first.total ?? items.length) / pageSize));
  if (items.length < pageSize || totalPages <= 1) return items;

  const restOffsets = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
  for (let i = 0; i < restOffsets.length; i += PAGE_CONCURRENCY) {
    const pages = await Promise.all(restOffsets.slice(i, i + PAGE_CONCURRENCY).map(o => apiFetch(pageUrl(o))));
    for (const d of pages) items.push(...(d._embedded?.elements ?? []));
  }
  return items;
}

// ─── Projects ────────────────────────────────────────────────────────────────

/**
 * Returns all active projects the current user can access.
 * @returns {Promise<Array>}
 */
export async function fetchActiveProjects() {
  const filter = encodeURIComponent(
    JSON.stringify([{ active: { operator: '=', values: ['t'] } }])
  );
  const data = await apiFetch(`/api/v3/projects?pageSize=200&filters=${filter}`);
  return data._embedded?.elements ?? [];
}

// ─── Versions ────────────────────────────────────────────────────────────────

/**
 * Returns versions with status "open" for the given project.
 * @param {number|string} projectId
 * @returns {Promise<Array>}
 */
export async function fetchOpenVersions(projectId) {
  const data = await apiFetch(`/api/v3/projects/${projectId}/versions`);
  const all = data._embedded?.elements ?? [];
  return all.filter(v => v.status === 'open');
}

/**
 * Returns one version by id (its name, status, startDate and endDate).
 * @param {number|string} versionId
 * @returns {Promise<Object>}
 */
export async function fetchVersion(versionId) {
  return apiFetch(`/api/v3/versions/${versionId}`);
}

/**
 * Returns ALL versions for the given project regardless of status
 * (open, locked, closed).
 * @param {number|string} projectId
 * @returns {Promise<Array>}
 */
export async function fetchAllVersions(projectId) {
  const data = await apiFetch(`/api/v3/projects/${projectId}/versions`);
  return data._embedded?.elements ?? [];
}

// ─── Work packages ───────────────────────────────────────────────────────────

/**
 * Fetches all work packages belonging to the given version, paginating
 * automatically (OpenProject returns max 200 per page).
 * @param {number|string} projectId
 * @param {number|string} versionId
 * @returns {Promise<Array>}
 */
export async function fetchWorkPackagesByVersion(projectId, versionId) {
  return fetchProjectWorkPackages(projectId,
    [{ version_id: { operator: '=', values: [String(versionId)] } }]);
}

/**
 * Fetches every work package of a project matching OpenProject filters,
 * paginating automatically (OpenProject returns max 200 per page).
 * @param {number|string} projectId
 * @param {Array<Object>} filters  OpenProject filter objects
 * @returns {Promise<Array>}
 */
export async function fetchProjectWorkPackages(projectId, filters) {
  const filter = encodeURIComponent(JSON.stringify(filters));
  return collectPages(
    offset => `/api/v3/projects/${projectId}/work_packages?filters=${filter}&pageSize=200&offset=${offset}`,
    200,
  );
}

/**
 * Fetches work packages of every project matching OpenProject filters, most recently
 * updated first, stopping after maxPages pages (200 each) so a wide query stays bounded.
 * @param {Array<Object>} filters  OpenProject filter objects
 * @param {number} maxPages
 * @returns {Promise<Array>}
 */
export async function fetchRecentWorkPackages(filters, maxPages) {
  const filter = encodeURIComponent(JSON.stringify(filters));
  const sort   = encodeURIComponent(JSON.stringify([['updatedAt', 'desc']]));
  return collectPages(
    offset => `/api/v3/work_packages?filters=${filter}&sortBy=${sort}&pageSize=200&offset=${offset}`,
    200,
    maxPages,
  );
}

/**
 * Fetches the rows a saved list view shows, via the project's work-package collection with
 * query_id set — the same call OpenProject's own UI makes, so the result matches that view's
 * filters, sort and grouping exactly (a plain filters object can't reproduce a saved query).
 * Capped at maxPages (200 each) so a huge saved query stays bounded.
 * @param {number|string} projectId
 * @param {number|string} queryId
 * @param {number} maxPages
 * @returns {Promise<Array>}
 */
export async function fetchWorkPackagesByQuery(projectId, queryId, maxPages = 1) {
  return collectPages(
    offset => `/api/v3/projects/${projectId}/work_packages?query_id=${queryId}&pageSize=200&offset=${offset}`,
    200,
    maxPages,
  );
}

/**
 * A saved view as OpenProject runs it: its columns, grouping and sort order (`_links`), and one
 * page of its results (`_embedded.results`: groups with counts and sums, full work packages).
 * @param {string|null} queryId  null = the project's default view
 * @param {{project?: string|null, offset?: number, signal?: AbortSignal}} [opts]  project slug, for the default view;
 *   with a signal the request is always a new one, never joined to one already under way
 * @returns {Promise<Object>}
 */
export async function fetchQuery(queryId, { project = null, offset = 1, signal } = {}) {
  const path = queryId ? `/queries/${encodeURIComponent(queryId)}`
    : `${project ? `/projects/${encodeURIComponent(project)}` : ''}/queries/default`;
  return apiFetch(`/api/v3${path}?pageSize=200&offset=${offset}`, { signal });
}

/**
 * Fetches a single work package by id (regardless of which version it currently
 * belongs to).  Used to re-fetch stories that have LEFT a tracked version so their
 * activity can still be replayed.  Throws HTTP 404 if the WP was deleted.
 * @param {number|string} wpId
 * @returns {Promise<Object>}
 */
export async function fetchWorkPackage(wpId) {
  return apiFetch(`/api/v3/work_packages/${wpId}`);
}

// ─── Activities ──────────────────────────────────────────────────────────────

/**
 * Fetches the full activity feed for a single work package.
 * Activities arrive in ascending (oldest-first) order.
 * @param {number|string} wpId
 * @returns {Promise<Array>}
 */
export async function fetchWorkPackageActivities(wpId) {
  const data = await apiFetch(`/api/v3/work_packages/${wpId}/activities`);
  return data._embedded?.elements ?? [];
}

/** The comments of a work package, oldest first: the activities that carry a note, without the pure field changes. */
export async function fetchComments(wpId) {
  return (await fetchWorkPackageActivities(wpId)).filter(a => (a.comment?.raw ?? '').trim());
}

/** Adds a comment to a work package; resolves to the new activity. */
export function postComment(wpId, raw) {
  return apiWrite('POST', `/api/v3/work_packages/${wpId}/activities`, { comment: { raw } });
}

/** Changes the text of a comment (allowed when the activity has an `update` link); resolves to the saved activity. */
export function updateComment(activityId, raw) {
  const path = `/api/v3/activities/${activityId}`;
  // OpenProject 12 wants the bare text here, though it wants { raw } for a new comment.
  return apiWrite('PATCH', path, { comment: raw }).catch(e => { if (!/comment/i.test(e.message)) throw e; return apiWrite('PATCH', path, { comment: { raw } }); });
}

// ─── Writes ──────────────────────────────────────────────────────────────────

/**
 * Changes a work package, re-reading lockVersion first so a stale copy can't
 * overwrite someone else's edit. OpenProject needs X-Requested-With for
 * session-cookie writes. Throws with OpenProject's own message when it refuses.
 * @param {number|string} wpId
 * @param {Object} changes  e.g. { _links: { version: { href }, assignee: { href: null } } }
 * @returns {Promise<Object>}  the saved work package
 */
export async function patchWorkPackage(wpId, changes) {
  const { lockVersion } = await apiFetch(`/api/v3/work_packages/${wpId}`);
  return apiWrite('PATCH', `/api/v3/work_packages/${wpId}`, { lockVersion, ...changes });
}

/** A JSON write with the session cookie; throws
 *  with OpenProject's own message when it refuses. */
async function apiWrite(method, path, body, { timeoutMs = WRITE_TIMEOUT_MS, signal } = {}) {
  return withTimeout(timeoutMs, path, async () => {
    const BASE = await base();
    const res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/hal+json',
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: timeoutSignal(timeoutMs, signal),
    });
    const data = await res.json().catch(err => {
      if (err?.name === 'TimeoutError') throw err;
      return null;
    });
    if (!res.ok) {
      const err = new Error(data?.message ?? `HTTP ${res.status}`);
      if (res.status === 401) err.code = 'NOT_AUTHENTICATED';
      throw err;
    }
    return data;
  });
}

/**
 * Creates a work package (e.g. a subtask: pass `_links.parent`).
 * @param {Object} body  { subject, _links: { project, type, parent?, assignee? } }
 * @returns {Promise<Object>}  the new work package
 */
export function createWorkPackage(body) {
  return apiWrite('POST', '/api/v3/work_packages', body);
}

/** Deletes a work package (and, in OpenProject, the work packages under it). */
export function deleteWorkPackage(wpId) {
  return apiWrite('DELETE', `/api/v3/work_packages/${wpId}`);
}

/** The href of the Task type a project allows, or null. */
export async function fetchTaskTypeHref(projectId) {
  const { schema } = await fetchCreateForm(projectId);
  const allowed = schema.type?._embedded?.allowedValues ?? schema.type?._links?.allowedValues ?? [];
  const t = allowed.find(v => /^task$/i.test(v.name ?? v.title ?? ''));
  return t?._links?.self?.href ?? t?.href ?? null;
}

/**
 * The create form for a new work package in a project: the schema (the types,
 * priorities, versions and custom-field values it allows) and the defaults
 * OpenProject would apply. A form POST validates only; it saves nothing.
 * @param {number|string} projectId
 * @param {Object} [body]  a partial work package to validate against
 * @returns {Promise<{schema: Object, payload: Object}>}
 */
export async function fetchCreateForm(projectId, body = {}) {
  const form = await apiWrite('POST', `/api/v3/projects/${projectId}/work_packages/form`, body);
  return { schema: form?._embedded?.schema ?? {}, payload: form?._embedded?.payload ?? {} };
}

/**
 * The edit form for an existing work package: the schema (allowed statuses, priorities,
 * labels… for its current state) and the payload OpenProject would apply. A form POST
 * validates only; it saves nothing.
 * @param {number|string} wpId
 * @returns {Promise<{schema: Object, payload: Object}>}
 */
export async function fetchEditForm(wpId) {
  const { lockVersion } = await apiFetch(`/api/v3/work_packages/${wpId}`);
  const form = await apiWrite('POST', `/api/v3/work_packages/${wpId}/form`, { lockVersion });
  return { schema: form?._embedded?.schema ?? {}, payload: form?._embedded?.payload ?? {} };
}

/**
 * The statuses a work package may move to next (its workflow), read from its edit form.
 * @param {number|string} wpId
 * @returns {Promise<Array<{href:string, name:string}>>}
 */
export async function fetchAllowedStatuses(wpId) {
  const { schema } = await fetchEditForm(wpId);
  const allowed = schema.status?._embedded?.allowedValues ?? schema.status?._links?.allowedValues ?? [];
  return allowed.map(v => ({ href: v._links?.self?.href ?? v.href, name: v.name ?? v.title ?? '' })).filter(v => v.href);
}

/**
 * The direct children (subtasks) of a work package, oldest first.
 * @param {number|string} wpId
 * @returns {Promise<Array>}  raw work packages
 */
export async function fetchChildWorkPackages(wpId) {
  const filters = encodeURIComponent(JSON.stringify([{ parent: { operator: '=', values: [String(wpId)] } }]));
  const sort = encodeURIComponent('[["id","asc"]]');
  const items = [];
  for (let offset = 1; ; offset++) {
    const data = await apiFetch(`/api/v3/work_packages?filters=${filters}&sortBy=${sort}&pageSize=200&offset=${offset}`);
    const page = data._embedded?.elements ?? [];
    items.push(...page);
    if (page.length < 200) break;
  }
  return items;
}

/**
 * The direct children of many work packages at once, each with its `parent` link.
 * @param {Array<number|string>} parentIds
 * @returns {Promise<Array>}  raw work packages
 */
export async function fetchSubtasksOf(parentIds) {
  const out = [];
  for (let i = 0; i < parentIds.length; i += 100) {
    const filters = encodeURIComponent(JSON.stringify([{ parent: { operator: '=', values: parentIds.slice(i, i + 100).map(String) } }]));
    out.push(...await collectPages(offset => `/api/v3/work_packages?filters=${filters}&sortBy=${encodeURIComponent('[["id","asc"]]')}&pageSize=200&offset=${offset}`, 200));
  }
  return out;
}

/** The schema a work package's `schema` link names: its fields' names and the groups OpenProject shows them in. */
export async function fetchSchema(href) {
  return apiFetch(href);
}

/** Work packages by id, as OpenProject returns them. */
export async function fetchRawWorkPackages(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const filters = encodeURIComponent(JSON.stringify([{ id: { operator: '=', values: ids.slice(i, i + 100).map(String) } }]));
    out.push(...await collectPages(offset => `/api/v3/work_packages?filters=${filters}&pageSize=200&offset=${offset}`, 200));
  }
  return out;
}

/** The unread notifications, newest first: `pages` pages of 100, and how many there are in all. */
export async function fetchNotifications({ pages = 1 } = {}) {
  const filters = encodeURIComponent(JSON.stringify([{ readIAN: { operator: '=', values: ['f'] } }]));
  const got = await Promise.all(Array.from({ length: pages }, (_, i) => apiFetch(`/api/v3/notifications?pageSize=100&offset=${i + 1}&filters=${filters}`)));
  return { total: got[0].total ?? 0, items: got.flatMap(p => p._embedded?.elements ?? []) };
}

/** How many notifications are unread. */
export async function fetchUnreadCount() {
  const filters = encodeURIComponent(JSON.stringify([{ readIAN: { operator: '=', values: ['f'] } }]));
  return (await apiFetch(`/api/v3/notifications?pageSize=1&filters=${filters}`)).total ?? 0;
}

/** The saved views of a project that this user can see: name, starred, public. */
export async function fetchSavedViews(projectId) {
  const filters = encodeURIComponent(JSON.stringify([{ project_identifier: { operator: '=', values: [String(projectId)] } }]));
  return (await apiFetch(`/api/v3/queries?pageSize=500&filters=${filters}`))._embedded?.elements ?? [];
}

/** One of OpenProject's own pages as html, for what the API doesn't tell (its menus). */
export async function fetchPageHtml(path) {
  return withTimeout(READ_TIMEOUT_MS, path, async () => {
    const res = await fetch(`${await base()}${path}`, { credentials: 'include', headers: { Accept: 'text/html' }, signal: timeoutSignal(READ_TIMEOUT_MS) });
    if (!res.ok || /\/login/.test(new URL(res.url).pathname)) throw new Error(`HTTP ${res.status}`);
    return res.text();
  });
}

/** Marks these notifications as read. */
export async function markNotificationsRead(ids) {
  for (let i = 0; i < ids.length; i += PAGE_CONCURRENCY) {
    await Promise.all(ids.slice(i, i + PAGE_CONCURRENCY).map(id => apiWrite('POST', `/api/v3/notifications/${id}/read_ian`, {})));
  }
}

/** OpenProject's own rendering of rich text as it would look in a work package. */
export async function renderMarkdown(raw, wpId) {
  return withTimeout(READ_TIMEOUT_MS, 'preview', async () => {
    const res = await fetch(`${await base()}/api/v3/render/markdown?context=/api/v3/work_packages/${wpId}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'text/plain', 'X-Requested-With': 'XMLHttpRequest' }, body: raw, signal: timeoutSignal(READ_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  });
}

/** Deletes an attachment for good. */
export function deleteAttachment(id) {
  return apiWrite('DELETE', `/api/v3/attachments/${id}`);
}

/** The people who may be made to watch a work package. */
export async function fetchAvailableWatchers(wpId) {
  return (await apiFetch(`/api/v3/work_packages/${wpId}/available_watchers?pageSize=1000`))._embedded?.elements ?? [];
}
export function addWatcher(wpId, userHref) {
  return apiWrite('POST', `/api/v3/work_packages/${wpId}/watchers`, { user: { href: userHref } });
}
export function removeWatcher(wpId, userId) {
  return apiWrite('DELETE', `/api/v3/work_packages/${wpId}/watchers/${userId}`);
}

/** Presses one of the buttons an administrator made (`_links.customActions`) on a work package. */
export async function runCustomAction(href, wpId) {
  const { lockVersion } = await apiFetch(`/api/v3/work_packages/${wpId}`);
  return apiWrite('POST', `${href}/execute`, { lockVersion, _links: { workPackage: { href: `/api/v3/work_packages/${wpId}` } } });
}

/** The people watching a work package. */
export async function fetchWatchers(wpId) {
  return (await apiFetch(`/api/v3/work_packages/${wpId}/watchers`))._embedded?.elements ?? [];
}

/**
 * A work package's relations (relates, blocks, precedes, duplicates…).
 * @param {number|string} wpId
 * @returns {Promise<Array>}  raw relation objects
 */
export async function fetchRelations(wpId) {
  const data = await apiFetch(`/api/v3/work_packages/${wpId}/relations?pageSize=200`);
  return data._embedded?.elements ?? [];
}

function attachmentRow(a) {
  return {
    id:      String(a.id),
    name:    a.fileName ?? `attachment ${a.id}`,
    size:    a.fileSize ?? 0,
    type:    a.contentType ?? '',
    created: a.createdAt ?? '',
    author:  a._links?.author?.title ?? '',
    href:    `/api/v3/attachments/${a.id}/content`,   // redirects to remote storage when attachments live there
    deletable: !!a._links?.delete,
  };
}

/**
 * A work package's attachments.
 * @param {number|string} wpId
 * @returns {Promise<Array<{id:string, name:string, size:number, type:string, created:string, author:string, href:string}>>}
 */
export async function fetchAttachments(wpId) {
  const data = await apiFetch(`/api/v3/work_packages/${wpId}/attachments`);
  return (data._embedded?.elements ?? []).map(attachmentRow);
}

/**
 * Uploads a file as a new attachment of a work package.
 * @param {number|string} wpId
 * @param {File} file
 * @param {{description?: string, onProgress?: (part: number) => void, signal?: AbortSignal}} [opts]
 *   onProgress is told how much has been sent, 0 to 1; at 1 OpenProject is still storing it
 * @returns {Promise<{id:string, name:string, size:number, type:string, created:string, author:string, href:string}>}
 */
export async function uploadAttachment(wpId, file, { description, onProgress, signal } = {}) {
  const fd = new FormData();
  fd.append('metadata', JSON.stringify({ fileName: file.name, ...(description ? { description: { raw: description } } : {}) }));
  fd.append('file', file, file.name);
  const url = `${await base()}/api/v3/work_packages/${wpId}/attachments`;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();   // fetch() can't tell how far an upload is
    let timer = 0, stalled = false;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; x.abort(); }, UPLOAD_STALL_MS); };
    const stop = () => x.abort();
    x.open('POST', url);
    x.withCredentials = true;
    x.responseType = 'json';
    x.setRequestHeader('Accept', 'application/hal+json');
    x.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    x.upload.onprogress = e => { alive(); if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      if (x.status >= 200 && x.status < 300 && x.response) { resolve(attachmentRow(x.response)); return; }
      const err = new Error(x.response?.message ?? (x.status === 413 ? 'the file is too large for this server' : `HTTP ${x.status}`));
      if (x.status === 401) err.code = 'NOT_AUTHENTICATED';
      reject(err);
    };
    x.onerror = () => reject(new Error('the connection was lost'));
    x.onabort = () => reject(stalled ? new Error('the server stopped answering') : signal.reason);
    x.onloadend = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    signal?.addEventListener('abort', stop);
    alive();
    x.send(fd);
  });
}

/**
 * Creates a relation from one work package to another.
 * @param {number|string} wpId
 * @param {number|string} toId
 * @param {string} type  relates, duplicates, duplicated, blocks, blocked, precedes, follows, includes, partof, requires, required
 * @param {{description?: string}} [opts]
 * @returns {Promise<Object>}  the new relation
 */
export function createRelation(wpId, toId, type, { description } = {}) {
  return apiWrite('POST', `/api/v3/work_packages/${wpId}/relations`, {
    type, ...(description ? { description } : {}),
    _links: { to: { href: `/api/v3/work_packages/${toId}` } },
  });
}

/** Removes a relation (what undoing createRelation does). */
export function deleteRelation(relationId) {
  return apiWrite('DELETE', `/api/v3/relations/${relationId}`);
}

/**
 * The work package types enabled in a project.
 * @param {number|string} projectId
 * @returns {Promise<Array<{href:string, name:string}>>}
 */
export async function fetchProjectTypes(projectId) {
  const data = await apiFetch(`/api/v3/projects/${projectId}/types`);
  return (data._embedded?.elements ?? [])
    .map(t => ({ href: t._links?.self?.href, name: t.name ?? '' }))
    .filter(t => t.href);
}

/**
 * Fetches a backlog file (attachment, inline image) as a Blob with the session
 * cookie, which an <img src> on an extension page wouldn't send.
 * @param {string} path  a backlog path such as /api/v3/attachments/1/content
 * @returns {Promise<Blob>}
 */
export async function fetchBacklogBlob(path) {
  return withTimeout(BLOB_TIMEOUT_MS, path, async () => {
    const BASE = await base();
    const url = /^https?:\/\//.test(path) ? path : `${BASE}${path}`;
    if (!url.startsWith(`${BASE}/`)) throw new Error('not a backlog file');
    const res = await fetch(url, { credentials: 'include', signal: timeoutSignal(BLOB_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  });
}

/**
 * Returns the users who can be assigned work packages in a project.
 * @param {number|string} projectId
 * @returns {Promise<Array<{href:string, id:string, name:string}>>}
 */
export async function fetchAvailableAssignees(projectId) {
  const data = await apiFetch(`/api/v3/projects/${projectId}/available_assignees?pageSize=500`);
  return (data._embedded?.elements ?? [])
    .map(u => ({ href: u._links?.self?.href, id: String(u.id ?? ''), name: u.name ?? '' }))
    .filter(u => u.href)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The people and groups of a project that a text can mention: all its members, as OpenProject's own
 * "@" list has them. Whoever may not read that list gets the people work can be assigned to.
 * @param {number|string} projectId
 * @returns {Promise<Array<{href:string, id:string, name:string}>>}
 */
export async function fetchMentionable(projectId) {
  const filters = encodeURIComponent(JSON.stringify([
    { type: { operator: '=', values: ['User', 'Group'] } },
    { status: { operator: '!', values: ['3'] } },   // locked
    { member: { operator: '=', values: [String(projectId)] } },
  ]));
  const data = await apiFetch(`/api/v3/principals?filters=${filters}&pageSize=500`).catch(() => null);
  const all = (data?._embedded?.elements ?? [])
    .map(u => ({ href: u._links?.self?.href, id: String(u.id ?? ''), name: (u.name ?? '').replace(/\s+/g, ' ').trim() }))
    .filter(u => u.href && u.name)
    .sort((a, b) => a.name.localeCompare(b.name));
  return all.length ? all : fetchAvailableAssignees(projectId);
}

// ─── Aggregation ─────────────────────────────────────────────────────────────

/**
 * Groups work packages by status and sums story points per status.
 * Returns the same shape used by content.js and the CSV importer so
 * the viewer and storage layer need no changes.
 *
 * @param {Array} workPackages  Raw WP objects from the API
 * @returns {Array<{status:string, numOfStory:string, point:string}>}
 */
export function aggregateWorkPackages(workPackages) {
  /** @type {Map<string, {numOfStory:number, point:number}>} */
  const map = new Map();

  for (const wp of workPackages) {
    const status = wp._links?.status?.title ?? 'Unknown';
    const pts = typeof wp.storyPoints === 'number' ? wp.storyPoints : 0;

    if (!map.has(status)) map.set(status, { numOfStory: 0, point: 0 });
    const entry = map.get(status);
    entry.numOfStory += 1;
    entry.point += pts;
  }

  // Convert to array, stringify numbers to match the existing storage format
  return [...map.entries()].map(([status, { numOfStory, point }]) => ({
    status,
    numOfStory: String(numOfStory),
    point: String(point),
  }));
}

// ─── Time entries ────────────────────────────────────────────────────────────

/**
 * Parses an ISO-8601 duration ("PT7H30M", "P1DT2H") into decimal hours.
 * Days count as 24h, matching how OpenProject serialises long entries.
 * @param {string} iso
 * @returns {number}
 */
export function parseIsoHours(iso) {
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso ?? '');
  if (!m) return 0;
  const [, d = 0, h = 0, min = 0, s = 0] = m;
  return Number(d) * 24 + Number(h) + Number(min) / 60 + Number(s) / 3600;
}

/** Extracts the trailing numeric id from a HAL href ("/api/v3/users/42" → "42"). */
export function idFromHref(href) {
  return href?.split('/').pop() ?? '';
}

/**
 * Fetches every time entry logged between two dates (inclusive), paginating
 * automatically. An empty/null projectIds means "all projects".
 * @param {Array<number|string>|null} projectIds
 * @param {string} from  YYYY-MM-DD
 * @param {string} to    YYYY-MM-DD
 * @param {{user?: string}} [opts]  user id, or 'me' for the signed-in user
 * @returns {Promise<Array<{userId:string, userName:string, spentOn:string, hours:number}>>}
 */
export async function fetchTimeEntries(projectIds, from, to, { user } = {}) {
  const filters = [{ spentOn: { operator: '<>d', values: [from, to] } }];
  if (projectIds?.length) filters.push({ project: { operator: '=', values: projectIds.map(String) } });
  if (user)               filters.push({ user:    { operator: '=', values: [String(user)] } });
  const filter = encodeURIComponent(JSON.stringify(filters));

  const items = await collectPages(
    offset => `/api/v3/time_entries?filters=${filter}&pageSize=500&offset=${offset}`,
    500,
  );
  return items.map(timeEntryRow);
}

function timeEntryRow(te) {
  const wp = te._links?.workPackage ?? te._links?.entity;   // newer OpenProject renamed it to `entity`
  return {
    id:       String(te.id),
    userId:   idFromHref(te._links?.user?.href),
    userName: te._links?.user?.title ?? '',
    spentOn:  te.spentOn,
    hours:    parseIsoHours(te.hours),
    wpId:     wp?.href ? idFromHref(wp.href) : '',
    wpTitle:  wp?.title ?? '',
    activity: te._links?.activity?.title ?? '',
    comment:  te.comment?.raw ?? '',
  };
}

// ─── Logging time ────────────────────────────────────────────────────────────

const wpRow = wp => ({
  id: String(wp.id), title: wp.subject ?? '',
  project: wp._links?.project?.title ?? '', projectId: idFromHref(wp._links?.project?.href),
  type: wp._links?.type?.title ?? '', status: wp._links?.status?.title ?? '', version: wp._links?.version?.title ?? '',
  spent: wp.spentTime != null ? parseIsoHours(wp.spentTime) : null,
  estimate: parseIsoHours(wp.estimatedTime ?? wp.derivedEstimatedTime),
  points: typeof wp.storyPoints === 'number' ? wp.storyPoints : null,
  assigneeId: idFromHref(wp._links?.assignee?.href), assignee: wp._links?.assignee?.title ?? '',
});

/** Open work packages assigned to the signed-in user, latest touched first. */
export async function fetchMyOpenWorkPackages() {
  const filters = encodeURIComponent(JSON.stringify([
    { assignee: { operator: '=', values: ['me'] } },
    { status:   { operator: 'o', values: [] } },
  ]));
  const sort = encodeURIComponent('[["updatedAt","desc"]]');
  const data = await apiFetch(`/api/v3/work_packages?pageSize=50&filters=${filters}&sortBy=${sort}`);
  return (data._embedded?.elements ?? []).map(wpRow);
}

/** A work package as the My board shows it: wpRow plus dates, priority and status flags. */
export const boardRow = wp => ({
  ...wpRow(wp),
  due: wp.dueDate ?? '', start: wp.startDate ?? '',
  priority: wp._links?.priority?.title ?? '',
  parentId: idFromHref(wp._links?.parent?.href),
  deletable: !!wp._links?.delete,
});

/** Every status with its id and whether it counts as closed (a handful of rows). */
export async function fetchStatuses() {
  const d = await apiFetch('/api/v3/statuses');
  return (d._embedded?.elements ?? []).map(s => ({ id: String(s.id), name: s.name ?? '', isClosed: !!s.isClosed }));
}

/**
 * The work packages assigned to the signed-in user in the given statuses, in one narrow
 * request (the server does the filtering, so only what the board shows comes back).
 * @param {string[]} statusIds
 * @returns {Promise<Array>}  boardRow()s
 */
export async function fetchMyBoardWorkPackages(statusIds) {
  const filters = encodeURIComponent(JSON.stringify([
    { assignee: { operator: '=', values: ['me'] } },
    { status:   { operator: '=', values: statusIds.map(String) } },
  ]));
  const sort = encodeURIComponent('[["updatedAt","desc"]]');
  const items = await collectPages(
    offset => `/api/v3/work_packages?filters=${filters}&sortBy=${sort}&pageSize=20&offset=${offset}`, 20, 15);
  return items.map(boardRow);
}

/**
 * The direct children, in the given statuses, of several work packages (the tasks under
 * the stories and bugs on the board), whoever they are assigned to.
 * @param {string[]} parentIds
 * @param {string[]} statusIds
 * @returns {Promise<Array>}  boardRow()s
 */
export async function fetchChildrenOf(parentIds, statusIds) {
  const out = [];
  for (let i = 0; i < parentIds.length; i += 40) {
    const filters = encodeURIComponent(JSON.stringify([
      { parent: { operator: '=', values: parentIds.slice(i, i + 40).map(String) } },
      { status: { operator: '=', values: statusIds.map(String) } },
    ]));
    const items = await collectPages(offset => `/api/v3/work_packages?filters=${filters}&pageSize=20&offset=${offset}`, 20, 30);
    out.push(...items.map(boardRow));
  }
  return out;
}

/** The signed-in user's latest time entries (one request, newest day first). */
export async function fetchMyRecentTime(from, to, pageSize = 20) {
  const filters = encodeURIComponent(JSON.stringify([
    { user:    { operator: '=',   values: ['me'] } },
    { spentOn: { operator: '<>d', values: [from, to] } },
  ]));
  const sort = encodeURIComponent('[["spentOn","desc"]]');
  const d = await apiFetch(`/api/v3/time_entries?filters=${filters}&sortBy=${sort}&pageSize=${pageSize}`);
  return (d._embedded?.elements ?? []).map(timeEntryRow);
}

/** The versions (all projects) whose name ends with a sprint name such as "26.12.B", with their project. */
export async function fetchSprintVersions(sprintNames) {
  const KEY = '__blm_sprint_versions', DAY = 864e5, id = [].concat(sprintNames).join('|');
  const store = (await chrome.storage.local.get(KEY))[KEY] ?? {};
  const hit = store[id];
  if (hit && Date.now() - hit.at < DAY && hit.versions.length && hit.versions[0].name !== undefined) return hit.versions;
  const d = await apiFetch('/api/v3/versions?pageSize=500', { detail: true });   // OpenProject can't filter versions by name
  const versions = (d._embedded?.elements ?? [])
    .filter(v => [].concat(sprintNames).some(n => String(v.name ?? '').endsWith(n)))
    .map(v => ({ id: String(v.id), name: String(v.name), projectId: idFromHref(v._links?.definingProject?.href) }))
    .filter(v => v.projectId);
  store[id] = { at: Date.now(), versions };
  await chrome.storage.local.set({ [KEY]: store });
  return versions;
}

/** One page (20) of open work in the given sprint versions, newest first. `assigneeId` null = unassigned,
 *  '' = anyone. A version filter is only valid inside its defining project, so one request per version. */
export async function fetchSprintStoriesPage(versions, { page = 1, assigneeId = null, size = 20 } = {}) {
  const per = await Promise.all(versions.map(async v => {
    const f = [
      { version_id: { operator: '=', values: [v.id] } },
      { status:     { operator: 'o', values: [] } },
    ];
    if (assigneeId === null) f.push({ assignee: { operator: '!*', values: [] } });
    else if (assigneeId) f.push({ assignee: { operator: '=', values: [String(assigneeId)] } });
    const sort = encodeURIComponent('[["updatedAt","desc"]]');
    const d = await apiFetch(`/api/v3/projects/${v.projectId}/work_packages?filters=${encodeURIComponent(JSON.stringify(f))}&sortBy=${sort}&pageSize=${size}&offset=${page}`, { detail: true });
    return { rows: d._embedded?.elements ?? [], more: (d.total ?? 0) > page * size };
  }));
  const seen = new Map();
  for (const wp of per.flatMap(p => p.rows)) seen.set(String(wp.id), wp);
  return { rows: [...seen.values()].map(boardRow), more: per.some(p => p.more) };
}

/** Open work packages nobody is assigned to, directly under the given parents. */
export async function fetchUnassignedChildren(parentIds) {
  const out = [];
  for (let i = 0; i < parentIds.length; i += 40) {
    const filters = encodeURIComponent(JSON.stringify([
      { parent:   { operator: '=',  values: parentIds.slice(i, i + 40).map(String) } },
      { assignee: { operator: '!*', values: [] } },
      { status:   { operator: 'o',  values: [] } },
    ]));
    const items = await collectPages(offset => `/api/v3/work_packages?filters=${filters}&pageSize=20&offset=${offset}`, 20, 10);
    out.push(...items.map(boardRow));
  }
  return out;
}

/** Open work packages whose title contains `text`, newest first (one request, up to 20). */
export async function searchOpenWorkPackages(text) {
  const filters = encodeURIComponent(JSON.stringify([
    { subject: { operator: '~', values: [text] } },
    { status:  { operator: 'o', values: [] } },
  ]));
  const sort = encodeURIComponent('[["updatedAt","desc"]]');
  const d = await apiFetch(`/api/v3/work_packages?filters=${filters}&sortBy=${sort}&pageSize=20`);
  return (d._embedded?.elements ?? []).map(boardRow);
}

/** Full rows (project, type, status, sprint) for known work package ids. */
export async function fetchWorkPackagesByIds(ids) {
  if (!ids.length) return [];
  const filters = encodeURIComponent(JSON.stringify([{ id: { operator: '=', values: ids.map(String) } }]));
  const data = await apiFetch(`/api/v3/work_packages?pageSize=${ids.length}&filters=${filters}`);
  return (data._embedded?.elements ?? []).map(boardRow);
}

/** Every time entry logged on one work package (all users), for its running total. */
export async function fetchWpTime(wpId) {
  const run = async filters => {
    const f = encodeURIComponent(JSON.stringify(filters));
    const out = [];
    for (let offset = 1; offset <= 10; offset++) {
      const d = await apiFetch(`/api/v3/time_entries?filters=${f}&pageSize=200&offset=${offset}`);
      const els = d._embedded?.elements ?? [];
      out.push(...els);
      if (out.length >= (d.total ?? 0) || els.length < 200) break;
    }
    return out;
  };
  let rows;
  try { rows = await run([{ work_package: { operator: '=', values: [String(wpId)] } }]); }
  catch { rows = await run([{ entity_id: { operator: '=', values: [String(wpId)] } }, { entity_type: { operator: '=', values: ['WorkPackage'] } }]); }
  return rows.map(timeEntryRow);
}

/** Work packages whose id or subject matches `query`. */
export async function searchWorkPackages(query) {
  const filters = encodeURIComponent(JSON.stringify([{ subjectOrId: { operator: '**', values: [query] } }]));
  const sort = encodeURIComponent('[["updatedAt","desc"]]');
  const data = await apiFetch(`/api/v3/work_packages?pageSize=30&filters=${filters}&sortBy=${sort}`);
  return (data._embedded?.elements ?? []).map(wpRow);
}

/**
 * What a time entry on this work package may use: the link name OpenProject expects
 * for the work package (`workPackage`, or `entity` on newer versions), the allowed
 * activities and the default one. A form POST validates only; it saves nothing.
 * @returns {Promise<{linkKey:string, activities:Array<{href:string,name:string}>, defaultHref:string|null}>}
 */
export async function fetchTimeEntryForm(wpId, spentOn) {
  const href = `/api/v3/work_packages/${wpId}`;
  let linkKey = 'workPackage';
  let form = await apiWrite('POST', '/api/v3/time_entries/form', { spentOn, _links: { workPackage: { href } } });
  if (form?._embedded?.schema?.entity && !form._embedded.schema.workPackage) {
    linkKey = 'entity';
    form = await apiWrite('POST', '/api/v3/time_entries/form', { spentOn, _links: { entity: { href } } });
  }
  const act = form?._embedded?.schema?.activity;
  const allowed = act?._embedded?.allowedValues ?? [];
  return {
    linkKey,
    activities: allowed.map(v => ({ href: v._links?.self?.href ?? v.href, name: v.name ?? v.title ?? '' })).filter(v => v.href),
    defaultHref: form?._embedded?.payload?._links?.activity?.href ?? null,
  };
}

/** Logs `hours` on a work package for the signed-in user. Returns the saved entry. */
export async function createTimeEntry({ wpId, spentOn, hours, linkKey, activityHref, comment }) {
  const mins = Math.round(hours * 60);
  const links = { [linkKey]: { href: `/api/v3/work_packages/${wpId}` } };
  if (activityHref) links.activity = { href: activityHref };
  const te = await apiWrite('POST', '/api/v3/time_entries', {
    spentOn, hours: `PT${Math.floor(mins / 60)}H${mins % 60}M`, comment: { raw: comment ?? '' }, _links: links,
  });
  return timeEntryRow(te);
}

/** Changes the hours, the day and/or the comment of a time entry. Returns the saved entry. */
export async function updateTimeEntry(id, { hours, spentOn, comment }) {
  const body = {};
  if (hours != null) { const mins = Math.round(hours * 60); body.hours = `PT${Math.floor(mins / 60)}H${mins % 60}M`; }
  if (spentOn) body.spentOn = spentOn;
  if (comment != null) body.comment = { raw: comment };
  return timeEntryRow(await apiWrite('PATCH', `/api/v3/time_entries/${id}`, body));
}

export function deleteTimeEntry(id) {
  return apiWrite('DELETE', `/api/v3/time_entries/${id}`);
}

/**
 * Returns the signed-in user's id, or null if it can't be read.
 * @returns {Promise<string|null>}
 */
export async function fetchMyUserId() {
  try {
    const me = await apiFetch('/api/v3/users/me');
    return me.id != null ? String(me.id) : null;
  } catch {
    return null;
  }
}

/**
 * Returns the signed-in user's profile. Throws NOT_AUTHENTICATED when signed out.
 * @returns {Promise<{id:string, name:string, login:string|null, email:string|null}>}
 */
export async function fetchMe() {
  const me = await apiFetch('/api/v3/users/me');
  if (me.id == null || me._type === 'AnonymousUser') {
    const err = new Error('Not authenticated — please log in to the backlog.');
    err.code = 'NOT_AUTHENTICATED';
    throw err;
  }
  return { id: String(me.id), name: me.name ?? '', login: me.login ?? null, email: me.email ?? null };
}

/**
 * Returns the names of the projects the signed-in user has open work packages
 * assigned in, most relevant first: projects with work assigned in a version whose
 * name ends with `sprintName` come first, then by number of assigned packages.
 * Empty when nothing is assigned.
 * @param {string} sprintName e.g. "26.07.C"
 * @returns {Promise<string[]>}
 */
export async function fetchAssignedProjectNames(sprintName) {
  const filters = encodeURIComponent(JSON.stringify([
    { assignee: { operator: '=', values: ['me'] } },
    { status: { operator: 'o', values: [] } },
  ]));
  const data = await apiFetch(`/api/v3/work_packages?pageSize=200&filters=${filters}`);
  const score = new Map();
  for (const wp of data._embedded?.elements ?? []) {
    const project = wp._links?.project?.title;
    if (!project) continue;
    const inSprint = (wp._links?.version?.title ?? '').endsWith(` ${sprintName}`);
    score.set(project, (score.get(project) ?? 0) + (inSprint ? 1000 : 1));
  }
  return [...score].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/**
 * Returns the names of the projects the signed-in user is a member of.
 * @returns {Promise<string[]>}
 */
export async function fetchMyProjectNames() {
  const filter = encodeURIComponent(
    JSON.stringify([{ principal: { operator: '=', values: ['me'] } }])
  );
  const data = await apiFetch(`/api/v3/memberships?filters=${filter}&pageSize=200`);
  const names = (data._embedded?.elements ?? []).map(m => m._links?.project?.title).filter(Boolean);
  return [...new Set(names)];
}

/**
 * Returns the users who are members of a project (groups/placeholders excluded).
 * @param {number|string} projectId
 * @returns {Promise<Array<{id:string, name:string}>>}
 */
export async function fetchProjectMembers(projectId) {
  const filter = encodeURIComponent(
    JSON.stringify([{ project: { operator: '=', values: [String(projectId)] } }])
  );
  const data = await apiFetch(`/api/v3/memberships?filters=${filter}&pageSize=500`);
  return (data._embedded?.elements ?? [])
    .map(m => m._links?.principal)
    .filter(p => p?.href?.includes('/users/'))
    .map(p => ({ id: idFromHref(p.href), name: p.title ?? '' }));
}

/**
 * Returns a user's display name, or null if the user is hidden/deleted.
 * @param {number|string} userId
 * @returns {Promise<string|null>}
 */
export async function fetchUserName(userId) {
  try {
    const u = await apiFetch(`/api/v3/users/${userId}`);
    return u.name ?? null;
  } catch {
    return null;   // 403/404 here means hidden or deleted user, not a lost session
  }
}

/**
 * Fetches a user's avatar image as a Blob, or null when the user has none
 * (OpenProject answers 404 or a non-image in that case), or undefined when the
 * request failed transiently. Fetched rather than hot-linked so the session
 * cookie is sent from the extension page.
 * @param {number|string} userId
 * @returns {Promise<Blob|null|undefined>}
 */
export async function fetchUserAvatar(userId) {
  try {
    const BASE = await base();
    const res = await fetch(`${BASE}/api/v3/users/${userId}/avatar`, {
      credentials: 'include',
      signal: timeoutSignal(READ_TIMEOUT_MS),
    });
    if (res.status >= 500 || res.status === 401 || res.status === 403 || res.status === 429) return undefined;
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    return await res.blob();
  } catch {
    return undefined;   // transient failure: unknown, not "no avatar"
  }
}

// ─── Sprint calendar ─────────────────────────────────────────────────────────

// Sprints are a fixed company-wide calendar, not OpenProject versions (projects
// name and date their versions inconsistently, and some have none). Every
// sprint is 14 days, Friday → Thursday, anchored at 26.04.B = 2026-04-10 (the
// same anchor viewer.js uses). The name is YY.MM.<letter> of the month the
// sprint ENDS in, lettered A, B, C… in order: 09/25–10/08 is 26.10.A.
const SPRINT_ANCHOR = Date.UTC(2026, 3, 10);
const SPRINT_MS     = 14 * 86400000;

function sprintAt(idx) {
  const startMs = SPRINT_ANCHOR + idx * SPRINT_MS;
  const endMs   = startMs + SPRINT_MS - 86400000;
  const end     = new Date(endMs);
  const sameMonth = ms => new Date(ms).getUTCFullYear() === end.getUTCFullYear()
                       && new Date(ms).getUTCMonth()    === end.getUTCMonth();
  let letter = 0;
  while (sameMonth(endMs - (letter + 1) * SPRINT_MS)) letter++;
  const startDate = new Date(startMs).toISOString().slice(0, 10);
  const endDate   = end.toISOString().slice(0, 10);
  const name = `${String(end.getUTCFullYear()).slice(-2)}.${String(end.getUTCMonth() + 1).padStart(2, '0')}.${String.fromCharCode(65 + letter)}`;
  return { key: `${startDate}|${endDate}`, name, startDate, endDate };
}

/**
 * Sprints around a date, newest first.
 * @param {string} today  YYYY-MM-DD
 * @param {{past?: number, future?: number}} [range]
 * @returns {Array<{key:string, name:string, startDate:string, endDate:string}>}
 */
export function sprintCalendar(today, { past = 12, future = 2 } = {}) {
  const [y, m, d] = today.split('-').map(Number);
  const current = Math.floor((Date.UTC(y, m - 1, d) - SPRINT_ANCHOR) / SPRINT_MS);
  const out = [];
  for (let i = current + future; i >= current - past; i--) out.push(sprintAt(i));
  return out;
}
