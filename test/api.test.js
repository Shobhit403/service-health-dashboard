const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');

let server, base;
test.before(async () => {
  server = createServer().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('GET /api/usage filters by service and dates', async () => {
  const { status, body } = await get('/api/usage?service=search&from=2026-10-10&to=2026-10-12');
  assert.equal(status, 200);
  assert.equal(body.length, 3);
  assert.ok(body.every((r) => r.service === 'search'));
});

test('GET /api/summary returns alerts', async () => {
  const { body } = await get('/api/summary');
  assert.ok(body.alerts.length > 0);
});

test('bad filters are rejected, not ignored', async () => {
  assert.equal((await get('/api/summary?service=nope')).status, 400);
  assert.equal((await get('/api/summary?from=10-01-2026')).status, 400);
  assert.equal((await get('/api/summary?from=2026-10-20&to=2026-10-01')).status, 400);
});

test('static files cannot escape public/', async () => {
  const r = await fetch(base + '/..%2fserver.js');
  assert.equal(r.status, 404);
});
