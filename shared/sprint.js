// Sprint math (2-week sprints; anchor start: 2026-04-10 = "26.04.B")
//
// A sprint starts on its planning Friday and ends on the Thursday 13 days later, as the
// OpenProject versions do; the next Friday is the next sprint's planning day.  The name
// is the month of that last Thursday plus A, B, C in order: 2026-12-18 → 12-31 is 26.12.C.
// Example: 26.04.B = 2026-04-10 (Fri) → 2026-04-23 (Thu)
//          26.05.A = 2026-04-24 (Fri) → 2026-05-07 (Thu)

const SPRINT_DAY_MS       = 86400000;
const SPRINT_LEN_DAYS     = 14;
const SPRINT_ANCHOR_START = Date.UTC(2026, 3, 10); // 2026-04-10

export function sprintIndexForDate(dateStr) {
  const [y,m,d] = dateStr.split('-').map(Number);
  const t = Date.UTC(y, m-1, d);
  return Math.floor((t - SPRINT_ANCHOR_START) / (SPRINT_LEN_DAYS * SPRINT_DAY_MS));
}

function sprintEndMs(idx) {
  // The closing Thursday
  return SPRINT_ANCHOR_START + ((idx + 1) * SPRINT_LEN_DAYS - 1) * SPRINT_DAY_MS;
}

function fmtDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

/**
 * Index of the sprint a version name carries ("Rocket 26.12.C"), or null.  A month has two
 * or three sprints, so it is counted on the calendar.  Same rule in content/bulk-select.js
 * and content/progress-hook.js, which cannot import this file.
 */
export function sprintIndexForName(name) {
  const m = /(?:^|\D)(\d{4}|\d{2})\.(\d{1,2})\.([ABC])(?![A-Za-z0-9])/i.exec(String(name ?? ''));
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return Math.ceil((Date.UTC(2000 + +m[1] % 100, +m[2] - 1, 1) - Date.UTC(2026, 3, 23)) / (14 * 86400000)) + 'ABC'.indexOf(m[3].toUpperCase());
}

/** "2.47, 2.48" (a Fixed in version) as a list, each release once. */
export const releaseList = text => [...new Set(String(text ?? '').split(',').map(x => x.trim()).filter(Boolean))];
/** The release a sprint ships ("2.48"), counted from the Settings anchor; '' when unknown. */
export function releaseFor(sprint, cfg) {
  const at = sprintIndexForName(sprint), base = sprintIndexForName(cfg?.sprint);
  const m = /^\s*(\d+)\.(\d+)\s*$/.exec(String(cfg?.version ?? ''));
  if (at == null || base == null || !m || +m[2] + at - base < 0) return '';
  return `${m[1]}.${String(+m[2] + at - base).padStart(m[2].length, '0')}`;
}

export function sprintInfo(idx) {
  const startMs = SPRINT_ANCHOR_START + idx * SPRINT_LEN_DAYS * SPRINT_DAY_MS;
  const endMs   = sprintEndMs(idx);
  const end     = new Date(endMs);
  const endY = end.getUTCFullYear(), endM = end.getUTCMonth();

  // Walk back to find first sprint whose end is in the same month/year; letter = offset.
  let first = idx;
  while (true) {
    const prev = new Date(sprintEndMs(first - 1));
    if (prev.getUTCFullYear() === endY && prev.getUTCMonth() === endM) first--;
    else break;
  }
  const letter = String.fromCharCode(65 + (idx - first));
  const name = `${String(endY).slice(-2)}.${String(endM+1).padStart(2,'0')}.${letter}`;
  return { idx, name, start: fmtDate(startMs), end: fmtDate(endMs) };
}
