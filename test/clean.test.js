const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanUsage } = require('../src/clean');
const raw = require('../data/service-usage.json');

const row = (over = {}) => ({ date: '2026-10-01', service: 'a', region: 'r', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...over });

test('drops exact duplicates', () => {
  const { rows, issues } = cleanUsage([row(), row()]);
  assert.equal(rows.length, 1);
  assert.equal(issues[0].type, 'dropped');
});

test('normalises service name casing and whitespace', () => {
  const { rows } = cleanUsage([row({ service: '  Auth-API ' })]);
  assert.equal(rows[0].service, 'auth-api');
});

test('keeps a row with missing p95 but stores null, not 0', () => {
  const { rows, issues } = cleanUsage([row({ p95_ms: null })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].p95_ms, null);
  assert.equal(issues[0].type, 'missing-value');
});

test('treats a negative cost as a sign error', () => {
  const { rows, issues } = cleanUsage([row({ cost_usd: -12.5 })]);
  assert.equal(rows[0].cost_usd, 12.5);
  assert.equal(issues[0].type, 'corrected');
});

test('drops rows that cannot be trusted', () => {
  const { rows, issues } = cleanUsage([
    row({ date: '10/01/2026' }),
    row({ errors: 2000 }),
    row({ requests: '1000' }),
    row({ service: '' }),
  ]);
  assert.equal(rows.length, 0);
  assert.equal(issues.filter((i) => i.type === 'dropped').length, 4);
});

test('reassigns a mislabelled row to the one service missing that day', () => {
  const input = [];
  for (const d of ['2026-10-01', '2026-10-02', '2026-10-03']) {
    input.push(row({ date: d, service: 'small', requests: 100, errors: 1 }));
    if (d !== '2026-10-02') input.push(row({ date: d, service: 'big', requests: 50000, errors: 5 }));
  }
  input.push(row({ date: '2026-10-02', service: 'Small', requests: 51000, errors: 6 })); // clashes with small, looks like big
  const { rows, issues } = cleanUsage(input);
  const big = rows.filter((r) => r.service === 'big');
  assert.equal(big.length, 3);
  assert.equal(big.find((r) => r.date === '2026-10-02').requests, 51000);
  assert.equal(rows.find((r) => r.service === 'small' && r.date === '2026-10-02').requests, 100);
  assert.ok(issues.some((i) => i.type === 'corrected' && i.service === 'big'));
});

test('drops a conflicting row it cannot place, and reports the gap', () => {
  const input = [
    row({ date: '2026-10-01', service: 'a' }), row({ date: '2026-10-01', service: 'b', requests: 5, errors: 0 }),
    row({ date: '2026-10-02', service: 'a' }),
    row({ date: '2026-10-02', service: 'A', requests: 999999 }), // nothing like b
  ];
  const { rows, issues } = cleanUsage(input);
  assert.equal(rows.length, 3);
  assert.ok(issues.some((i) => i.type === 'dropped'));
  assert.ok(issues.some((i) => i.type === 'gap' && i.service === 'b' && i.date === '2026-10-02'));
});

test('the real file cleans to 8 services x 30 days with no gaps', () => {
  const { rows, issues } = cleanUsage(raw);
  assert.equal(raw.length, 241);
  assert.equal(rows.length, 240);
  const services = new Set(rows.map((r) => r.service));
  assert.deepEqual([...services].sort(), ['auth-api', 'ledger', 'media-resize', 'notifications', 'payments-api', 'reports', 'search', 'web-gateway']);
  for (const s of services) assert.equal(rows.filter((r) => r.service === s).length, 30, s);
  assert.ok(rows.every((r) => r.cost_usd >= 0));
  assert.equal(issues.filter((i) => i.type === 'gap').length, 0);
  assert.deepEqual(issues.map((i) => i.type).sort(), ['corrected', 'corrected', 'dropped', 'missing-value', 'missing-value']);
  // The "Payments-API" row on 10-19 is web-gateway's missing day.
  assert.equal(rows.find((r) => r.service === 'web-gateway' && r.date === '2026-10-19').requests, 588035);
});
