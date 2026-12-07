// Small HTTP API + static page. No dependencies: `npm start` is the whole setup.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { cleanUsage } = require('./src/clean');
const { summarize, filterRows } = require('./src/metrics');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'service-usage.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;

// Clean once at startup: the file is small and static.
const { rows, issues } = cleanUsage(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
const SERVICES = [...new Set(rows.map((r) => r.service))].sort();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Reads ?service=&from=&to= and rejects anything we can't honour, rather than silently ignoring it. */
function parseFilters(params) {
  const service = params.get('service') || undefined;
  const from = params.get('from') || undefined;
  const to = params.get('to') || undefined;
  const dateOk = (d) => !d || /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (service && !SERVICES.includes(service)) return { error: `Unknown service "${service}"` };
  if (!dateOk(from) || !dateOk(to)) return { error: 'Dates must be YYYY-MM-DD' };
  if (from && to && from > to) return { error: '"from" is after "to"' };
  return { filters: { service, from, to } };
}

const routes = {
  '/api/meta': () => ({ services: SERVICES, from: rows[0]?.date, to: rows.at(-1)?.date, rows: rows.length }),
  '/api/usage': (f) => filterRows(rows, f),
  '/api/summary': (f) => summarize(rows, f),
  '/api/data-quality': () => issues,
};

function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (routes[url.pathname]) {
      if (req.method !== 'GET') return send(res, 405, { error: 'GET only' });
      const { filters, error } = parseFilters(url.searchParams);
      if (error) return send(res, 400, { error });
      return send(res, 200, routes[url.pathname](filters));
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

    // Static files; resolve and confine to public/ so ../ can't escape.
    const file = path.resolve(PUBLIC_DIR, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, { error: 'Not found' });
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
}

if (require.main === module) {
  createServer().listen(PORT, () => {
    console.log(`Service usage dashboard: http://localhost:${PORT}`);
    console.log(`Loaded ${rows.length} clean rows; ${issues.length} data issue(s) handled (see /api/data-quality).`);
  });
}

module.exports = { createServer };
