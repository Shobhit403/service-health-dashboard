const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanUsage } = require('../src/clean');
const { summarize, daily } = require('../src/metrics');

const { rows } = cleanUsage(require('../data/service-usage.json'));

test('flags search as critical and nothing else', () => {
  const s = summarize(rows);
  assert.equal(s.services[0].service, 'search');
  assert.equal(s.services[0].status, 'critical');
  assert.deepEqual(s.services.filter((x) => x.status !== 'ok').map((x) => x.service), ['search']);
  const p95 = s.alerts.find((a) => a.metric === 'p95');
  assert.equal(p95.since, '2026-10-21');
});

test('a slow-but-steady service is not flagged (judged against its own baseline)', () => {
  const reports = summarize(rows, { service: 'reports' }).services[0];
  assert.ok(reports.now.p95 > 800);
  assert.equal(reports.status, 'ok');
});

test('before search degraded, nothing is flagged', () => {
  const s = summarize(rows, { to: '2026-10-19' });
  assert.deepEqual(s.alerts, []);
});

test('error rate is total errors / total requests, not an average of daily rates', () => {
  const d = daily([
    { date: 'd', service: 'a', requests: 100, errors: 50, p95_ms: 1, cost_usd: 1 },
    { date: 'd', service: 'b', requests: 900, errors: 0, p95_ms: 1, cost_usd: 1 },
  ]);
  assert.equal(d[0].errorRate, 0.05);
  assert.equal(d[0].p95, null); // p95 isn't summable across services
});

test('a range too short for two weeks has no comparison and no alerts', () => {
  const s = summarize(rows, { from: '2026-10-25' });
  assert.equal(s.overall.change, null);
  assert.equal(s.alerts.length, 0);
});
