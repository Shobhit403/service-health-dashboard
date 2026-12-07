// Turns clean rows into what the page shows: headline numbers, a per-service table,
// a daily series for charts, and alerts for services that are getting worse.

const { median } = require('./clean');

const WINDOW = 7; // compare whole weeks so weekend dips cancel out

// Thresholds are deliberately simple and live in one place so they are easy to argue with.
const RULES = {
  errorRate: { warnRatio: 1.3, critRatio: 2, minPp: 0.1 }, // relative rise AND an absolute floor (percentage points)
  p95: { warnRatio: 1.2, critRatio: 1.5 },
  cost: { warnRatio: 1.2 },
};

const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);
const pctChange = (now, before) => (now == null || before == null || before === 0 ? null : (now - before) / before);

function filterRows(rows, { service, from, to } = {}) {
  return rows.filter((r) => (!service || r.service === service) && (!from || r.date >= from) && (!to || r.date <= to));
}

/** One point per day: totals across the rows given, p95 only when a single service is in play. */
function daily(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  return [...byDate.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, rs]) => {
    const requests = sum(rs.map((r) => r.requests));
    const errors = sum(rs.map((r) => r.errors));
    return {
      date,
      requests,
      errors,
      errorRate: requests ? errors / requests : null,
      // p95 can't be added up across services; only report it for a single service.
      p95: rs.length === 1 ? rs[0].p95_ms : null,
      cost: Math.round(sum(rs.map((r) => r.cost_usd)) * 100) / 100,
    };
  });
}

/** Summary of a run of daily points. Requests and cost are per-day averages so partial windows compare fairly. */
function windowStats(days) {
  if (!days.length) return null;
  const requests = sum(days.map((d) => d.requests));
  const errors = sum(days.map((d) => d.errors));
  return {
    days: days.length,
    requests,
    requestsPerDay: requests / days.length,
    errorRate: requests ? errors / requests : null,
    p95: median(days.map((d) => d.p95)), // median of daily p95s: robust to one bad day
    cost: sum(days.map((d) => d.cost)),
    costPerDay: sum(days.map((d) => d.cost)) / days.length,
  };
}

function compare(days) {
  const recent = days.slice(-WINDOW);
  const prior = days.slice(-2 * WINDOW, -WINDOW);
  const now = windowStats(recent);
  const before = windowStats(prior);
  return {
    now,
    before,
    change: before && now ? {
      requests: pctChange(now.requestsPerDay, before.requestsPerDay),
      errorRate: pctChange(now.errorRate, before.errorRate),
      errorRatePp: now.errorRate != null && before.errorRate != null ? (now.errorRate - before.errorRate) * 100 : null,
      p95: pctChange(now.p95, before.p95),
      cost: pctChange(now.costPerDay, before.costPerDay),
    } : null,
  };
}

/** First date from which a metric stayed above baseline * factor through the end of the series. */
function sinceDate(days, key, baseline, factor) {
  if (baseline == null) return null;
  let since = null;
  for (let i = days.length - 1; i >= 0; i--) {
    const v = days[i][key];
    if (v == null) continue; // a missing value doesn't break a run
    if (v > baseline * factor) since = days[i].date; else break;
  }
  return since;
}

function assess(service, days, cmp) {
  const alerts = [];
  const c = cmp.change;
  if (!c) return { status: 'unknown', alerts };
  const earlier = days.slice(0, -WINDOW);

  const er = RULES.errorRate;
  if (c.errorRatePp >= er.minPp && cmp.now.errorRate >= cmp.before.errorRate * er.warnRatio) {
    const level = cmp.now.errorRate >= cmp.before.errorRate * er.critRatio ? 'critical' : 'warning';
    const since = sinceDate(days, 'errorRate', median(earlier.map((d) => d.errorRate)), er.warnRatio);
    alerts.push({ service, level, metric: 'errorRate', now: cmp.now.errorRate, before: cmp.before.errorRate, change: c.errorRate, since });
  }

  const p = RULES.p95;
  if (c.p95 != null && c.p95 >= p.warnRatio - 1) {
    const level = c.p95 >= p.critRatio - 1 ? 'critical' : 'warning';
    const since = sinceDate(days, 'p95', median(earlier.map((d) => d.p95)), p.warnRatio);
    alerts.push({ service, level, metric: 'p95', now: cmp.now.p95, before: cmp.before.p95, change: c.p95, since });
  }

  if (c.cost != null && c.cost >= RULES.cost.warnRatio - 1) {
    alerts.push({ service, level: 'warning', metric: 'cost', now: cmp.now.costPerDay, before: cmp.before.costPerDay, change: c.cost, since: null });
  }

  const status = alerts.some((a) => a.level === 'critical') ? 'critical' : alerts.length ? 'warning' : 'ok';
  return { status, alerts };
}

function summarize(rows, filters = {}) {
  const scoped = filterRows(rows, filters);
  const services = [...new Set(scoped.map((r) => r.service))].sort();

  const perService = services.map((service) => {
    const days = daily(scoped.filter((r) => r.service === service));
    const cmp = compare(days);
    const { status, alerts } = assess(service, days, cmp);
    return { service, region: scoped.find((r) => r.service === service).region, status, alerts, ...cmp, days };
  });

  const order = { critical: 0, warning: 1, ok: 2, unknown: 3 };
  perService.sort((a, b) => order[a.status] - order[b.status] || a.service.localeCompare(b.service));

  const overallDays = daily(scoped);
  const dates = overallDays.map((d) => d.date);
  return {
    range: { from: dates[0] ?? null, to: dates.at(-1) ?? null, days: dates.length },
    window: WINDOW,
    overall: { ...compare(overallDays), days: overallDays },
    services: perService,
    alerts: perService.flatMap((s) => s.alerts)
      .sort((a, b) => (a.level === b.level ? b.change - a.change : a.level === 'critical' ? -1 : 1)),
  };
}

module.exports = { summarize, filterRows, daily, compare, RULES, WINDOW };
