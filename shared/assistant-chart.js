// assistant-chart.js — charts in the floating Claude chat. Claude only names a chart
// (a ```blm-show block); the numbers always come from OpenProject / this extension's snapshots
// and the SVG is drawn here, so a chart can't show invented data and Claude can't inject markup.
// Pure functions: the colours are CSS classes styled in pages/assistant.html.

import { DEFAULT_DONE } from './assistant-context.js';

export const MAX_SHOWS = 2;
const MAX_ROWS = 12;

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clipLabel = (s, n = 22) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const num = v => Math.round(v * 10) / 10;

export const SHOWS = {
  burndown: { doc: "the sprint's burndown: points left each day against the ideal line", example: { chart: 'burndown' } },
  workload: { doc: 'open and finished story points per person', example: { chart: 'workload' } },
  status:   { doc: 'how many items are in each status', example: { chart: 'status' } },
};

/** ```blm-show {"charts":[{"chart":"burndown"}]} → [{ chart, sprint? }]; unknown charts dropped. */
export function parseShow(text) {
  const m = /```blm-show\s*([\s\S]*?)```/.exec(text);
  if (!m) return [];
  let raw;
  try { raw = JSON.parse(m[1]); } catch { return []; }
  const out = [];
  for (const c of (Array.isArray(raw?.charts) ? raw.charts : []).slice(0, MAX_SHOWS)) {
    if (!c || typeof c.chart !== 'string' || !Object.prototype.hasOwnProperty.call(SHOWS, c.chart)) continue;
    const sprint = typeof c.sprint === 'string' && c.sprint.trim() && c.sprint.length <= 100 && !/[\r\n]/.test(c.sprint) ? c.sprint.trim() : undefined;
    out.push(c.chart === 'burndown' && sprint ? { chart: c.chart, sprint } : { chart: c.chart });
  }
  return out;
}

export function showPrompt() {
  return `
To show the user a chart, end your reply with a fenced block tagged blm-show (at most ${MAX_SHOWS} charts). The chart is drawn from the real data, so never write numbers into it. You can show:
${Object.entries(SHOWS).map(([name, s]) => `- ${name}: ${s.doc}. ${JSON.stringify(s.example)}`).join('\n')}
\`\`\`blm-show
{"charts":[${JSON.stringify(SHOWS.burndown.example)}]}
\`\`\`
Add it only when a chart answers the question better than words.`;
}

// ─── Data → rows (from work packages) ─────────────────────────────────────────

const pointsOf = w => (typeof w.storyPoints === 'number' ? w.storyPoints : 0);
const isDone = w => DEFAULT_DONE.has(String(w._links?.status?.title ?? '').toLowerCase());

/** Per assignee: { label, open, done } story points, most open first. */
export function workloadRows(items) {
  const by = new Map();
  for (const w of items) {
    const who = w._links?.assignee?.title ?? 'Unassigned';
    const e = by.get(who) ?? { label: who.replace(/\s+/g, ' ').trim(), open: 0, done: 0 };
    if (isDone(w)) e.done += pointsOf(w); else e.open += pointsOf(w);
    by.set(who, e);
  }
  return [...by.values()].sort((a, b) => b.open - a.open);
}

/** Per status: { label, open: count }, biggest first. */
export function statusRows(items) {
  const by = new Map();
  for (const w of items) {
    const s = w._links?.status?.title ?? 'Unknown';
    by.set(s, (by.get(s) ?? 0) + 1);
  }
  return [...by].map(([label, open]) => ({ label, open, done: 0 })).sort((a, b) => b.open - a.open);
}

// ─── SVG ──────────────────────────────────────────────────────────────────────

/** Horizontal bars: open (Claude orange) then done (green) stacked, value at the end. unit: 'pts' | 'items'. */
export function barsSvg(rows, unit) {
  rows = rows.slice(0, MAX_ROWS);
  const W = 360, LABEL = 110, GAP = 8, H = 20, pad = 6;
  const max = Math.max(1, ...rows.map(r => r.open + r.done));
  const scale = (W - LABEL - 52) / max;
  const body = rows.map((r, i) => {
    const y = pad + i * (H + GAP);
    const o = r.open * scale, d = r.done * scale;
    const total = num(r.open + r.done);
    return `<g class="ch-row" style="--i:${i}"><title>${esc(r.label)}: ${num(r.open)} open${r.done ? `, ${num(r.done)} done` : ''} ${unit}</title>
      <text class="ch-label" x="0" y="${y + 14}">${esc(clipLabel(r.label))}</text>
      <rect class="ch-open" x="${LABEL}" y="${y}" width="${o}" height="${H}" rx="3"/>
      ${r.done ? `<rect class="ch-done" x="${LABEL + o}" y="${y}" width="${d}" height="${H}" rx="3"/>` : ''}
      <text class="ch-val" x="${LABEL + o + d + 6}" y="${y + 14}">${total}</text></g>`;
  }).join('');
  const height = pad * 2 + rows.length * (H + GAP);
  return `<svg class="ch" viewBox="0 0 ${W} ${height}" role="img" aria-label="Bar chart of ${rows.length} rows">${body}</svg>`;
}

/** Burndown: points left per day (solid, up to today) and the ideal straight line (dashed). */
export function burndownSvg({ days, ideal }) {
  const W = 360, H = 170, L = 34, R = 8, T = 10, B = 24;
  const max = Math.max(1, ...ideal, ...days.map(d => d.left ?? 0));
  const x = i => L + (days.length < 2 ? 0 : (i * (W - L - R)) / (days.length - 1));
  const y = v => T + (1 - v / max) * (H - T - B);
  const line = pts => pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const real = days.map((d, i) => [i, d.left]).filter(([, v]) => v != null);
  const grid = [0, 0.5, 1].map(f => `<line class="ch-grid" x1="${L}" x2="${W - R}" y1="${y(max * f)}" y2="${y(max * f)}"/><text class="ch-axis" x="${L - 5}" y="${y(max * f) + 3}" text-anchor="end">${num(max * f)}</text>`).join('');
  const dates = [0, Math.floor((days.length - 1) / 2), days.length - 1].map(i => `<text class="ch-axis" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}">${esc(days[i].d.slice(5))}</text>`).join('');
  const dots = real.map(([i, v]) => `<circle class="ch-dot" cx="${x(i)}" cy="${y(v)}" r="3"><title>${esc(days[i].d)}: ${num(v)} pts left</title></circle>`).join('');
  return `<svg class="ch" viewBox="0 0 ${W} ${H}" role="img" aria-label="Burndown from ${esc(days[0].d)} to ${esc(days[days.length - 1].d)}">${grid}${dates}
    <path class="ch-ideal" d="${line(ideal.map((v, i) => [i, v]))}"/>
    ${real.length > 1 ? `<path class="ch-line" pathLength="1" d="${line(real)}"/>` : ''}${dots}</svg>
    <p class="ch-key"><i class="ch-key-line"></i>Left <i class="ch-key-ideal"></i>Ideal</p>`;
}
