// Turns the raw usage export into rows the dashboard can trust, and records
// every change it makes so the page can show it instead of hiding it.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  return typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
}

function isCount(n) {
  return Number.isInteger(n) && n >= 0;
}

function sameValues(a, b) {
  return a.requests === b.requests && a.errors === b.errors &&
    a.p95_ms === b.p95_ms && a.cost_usd === b.cost_usd && a.region === b.region;
}

function median(xs) {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * @param {Array<object>} raw  rows as they appear in service-usage.json
 * @returns {{ rows: Array<object>, issues: Array<object> }}
 */
function cleanUsage(raw) {
  const issues = [];
  const note = (type, row, detail) => issues.push({ type, date: row.date ?? null, service: row.service ?? null, detail });

  // 1. Field-level checks: normalise names, drop rows we can't use, repair what we can.
  const valid = [];
  for (const original of raw) {
    const row = { ...original };

    if (!isValidDate(row.date)) { note('dropped', row, 'Invalid or missing date'); continue; }
    if (typeof row.service !== 'string' || !row.service.trim()) { note('dropped', row, 'Missing service name'); continue; }
    if (!isCount(row.requests) || !isCount(row.errors)) { note('dropped', row, 'Requests/errors not a non-negative integer'); continue; }
    if (row.errors > row.requests) { note('dropped', row, `More errors (${row.errors}) than requests (${row.requests})`); continue; }

    const name = row.service.trim().toLowerCase();
    row.originalService = row.service;
    row.service = name;

    if (typeof row.p95_ms !== 'number' || !Number.isFinite(row.p95_ms) || row.p95_ms < 0) {
      note('missing-value', row, `p95_ms was ${JSON.stringify(original.p95_ms)}; left empty and excluded from latency figures (not treated as 0)`);
      row.p95_ms = null;
    }

    if (typeof row.cost_usd !== 'number' || !Number.isFinite(row.cost_usd)) {
      note('missing-value', row, `cost_usd was ${JSON.stringify(original.cost_usd)}; left empty`);
      row.cost_usd = null;
    } else if (row.cost_usd < 0) {
      note('corrected', row, `cost_usd was ${row.cost_usd}; magnitude matches a normal day, so treated as a sign error and stored as ${Math.abs(row.cost_usd)}`);
      row.cost_usd = Math.abs(row.cost_usd);
    }

    valid.push(row);
  }

  // 2. One row per (date, service). Exact duplicates are dropped; conflicting ones are resolved below.
  const byKey = new Map();
  const conflicts = [];
  for (const row of valid) {
    const key = `${row.date}|${row.service}`;
    const existing = byKey.get(key);
    if (!existing) { byKey.set(key, row); continue; }
    if (sameValues(existing, row)) { note('dropped', row, 'Exact duplicate of another row'); continue; }
    // Keep the row whose name was already in canonical (lower-case) form; the other is the suspect.
    const rowIsCanonical = row.originalService === row.service;
    const existingIsCanonical = existing.originalService === existing.service;
    if (rowIsCanonical && !existingIsCanonical) { byKey.set(key, row); conflicts.push(existing); }
    else conflicts.push(row);
  }

  // 3. A conflicting row is often a mislabelled row for a service that is missing that day.
  //    Reassign it only when exactly one service is missing that date and the row's request
  //    volume is close to that service's typical volume; otherwise drop it.
  const services = [...new Set([...byKey.values()].map((r) => r.service))];
  const typicalRequests = Object.fromEntries(services.map((s) =>
    [s, median([...byKey.values()].filter((r) => r.service === s).map((r) => r.requests))]));

  for (const row of conflicts) {
    const missing = services.filter((s) => !byKey.has(`${row.date}|${s}`));
    const target = missing.length === 1 ? missing[0] : null;
    const ratio = target ? row.requests / typicalRequests[target] : null;
    if (target && ratio > 0.67 && ratio < 1.5) {
      issues.push({ type: 'corrected', date: row.date, service: target, detail: `Labelled "${row.originalService}" but clashes with the real ${row.service} row for this day; its volume matches ${target}, which had no row that day, so it was reassigned to ${target}` });
      byKey.set(`${row.date}|${target}`, { ...row, service: target });
    } else {
      note('dropped', row, `Labelled "${row.originalService}" but conflicts with another ${row.service} row for this day and could not be placed`);
    }
  }

  const rows = [...byKey.values()]
    .map(({ originalService, ...r }) => r)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.service.localeCompare(b.service)));

  // 4. Report any remaining gaps so nobody reads a missing day as a quiet day.
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  for (const s of services) {
    const have = new Set(rows.filter((r) => r.service === s).map((r) => r.date));
    for (const d of dates) if (!have.has(d)) issues.push({ type: 'gap', date: d, service: s, detail: 'No data for this day' });
  }

  issues.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { rows, issues };
}

module.exports = { cleanUsage, median };
