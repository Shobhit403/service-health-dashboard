// Dashboard front end: plain JS, talks to /api/*, draws SVG by hand.
(() => {
  const $ = (id) => document.getElementById(id);
  const state = { service: '', from: '', to: '', search: '' };
  let meta = null;
  let summary = null;

  // ---------- formatting ----------
  const nf = new Intl.NumberFormat('en-US');
  const fmt = {
    int: (n) => (n == null ? '—' : nf.format(Math.round(n))),
    compact: (n) => (n == null ? '—' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)),
    pct: (r, d = 2) => (r == null ? '—' : (r * 100).toFixed(d) + '%'),
    ms: (n) => (n == null ? '—' : nf.format(Math.round(n)) + ' ms'),
    usd: (n) => (n == null ? '—' : '$' + nf.format(Math.round(n))),
    usd2: (n) => (n == null ? '—' : '$' + n.toFixed(2)),
    date: (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** "▲ 12% vs prior 7d". higherIsBad decides the colour; small moves stay neutral. */
  function delta(change, { higherIsBad = true, threshold = 0.1, suffix = 'vs prior 7d' } = {}) {
    if (change == null) return '<span class="delta">no prior week to compare</span>';
    const shown = Math.round(Math.abs(change * 100));
    const arrow = shown === 0 ? '' : change > 0 ? '▲' : '▼';
    const big = Math.abs(change) >= threshold;
    const cls = !big ? '' : (change > 0) === higherIsBad ? 'bad' : 'good';
    return `<span class="delta ${cls}">${arrow} ${shown}% ${suffix}</span>`;
  }

  const METRIC_LABEL = { errorRate: 'Error rate', p95: 'p95 latency', cost: 'Daily cost' };
  const METRIC_FMT = { errorRate: (v) => fmt.pct(v), p95: fmt.ms, cost: fmt.usd };

  // ---------- data ----------
  function query() {
    const p = new URLSearchParams();
    if (state.service) p.set('service', state.service);
    if (state.from) p.set('from', state.from);
    if (state.to) p.set('to', state.to);
    return p.toString();
  }

  async function getJSON(url) {
    const res = await fetch(url);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  async function refresh() {
    try {
      summary = await getJSON('/api/summary?' + query());
      $('error').hidden = true;
      render();
    } catch (e) {
      $('error').textContent = 'Could not load data: ' + e.message;
      $('error').hidden = false;
    }
  }

  // ---------- render ----------
  function render() {
    const { range, window: w } = summary;
    const scope = state.service || 'All services';
    $('subtitle').textContent = range.days
      ? `${scope} · ${fmt.date(range.from)} – ${fmt.date(range.to)} · comparing the last ${w} days with the ${w} before`
      : `${scope} · no data in this range`;
    $('window-note').textContent = `Figures cover the last ${w} days of the selected range (the shaded band in the charts). Requests and cost changes compare daily averages, so a short prior window still compares fairly.`;
    renderAlerts();
    renderKpis();
    renderTable();
    renderCharts();
  }

  function renderAlerts() {
    const el = $('alerts');
    const alerts = summary.alerts;
    if (!summary.range.days) { el.innerHTML = ''; return; }
    if (!summary.overall.change) {
      el.innerHTML = `<div class="alert"><span class="status unknown">Not enough data</span><div class="why">Pick a range of at least ${summary.window + 1} days to compare weeks.</div><span></span></div>`;
      return;
    }
    if (!alerts.length) {
      el.innerHTML = `<div class="alert ok"><span class="status ok">OK</span><div><span class="what">Nothing needs attention.</span> <span class="why">No service got meaningfully worse this week compared with last.</span></div><span></span></div>`;
      return;
    }
    el.innerHTML = alerts.map((a) => {
      const f = METRIC_FMT[a.metric];
      const since = a.since ? ` Worse every day since ${fmt.date(a.since)}.` : '';
      return `<div class="alert ${a.level}">
        <span class="status ${a.level}">${a.level === 'critical' ? 'Critical' : 'Warning'}</span>
        <div><span class="what">${esc(a.service)}: ${METRIC_LABEL[a.metric].toLowerCase()} ${f(a.now)}</span><span class="why">, up ${(a.change * 100).toFixed(0)}% from ${f(a.before)} the week before.${since}</span></div>
        ${state.service === a.service ? '<span></span>' : `<button type="button" data-service="${esc(a.service)}">Focus</button>`}
      </div>`;
    }).join('');
  }

  function renderKpis() {
    const { now, change } = summary.overall;
    const el = $('kpis');
    if (!now) { el.innerHTML = ''; return; }
    const c = change || {};
    const flagged = summary.services.filter((s) => s.status === 'critical' || s.status === 'warning').length;
    const tiles = [
      { label: 'Error rate, last 7 days', value: fmt.pct(now.errorRate), delta: delta(c.errorRate, { threshold: 0.3 }) },
      state.service
        ? { label: 'p95 latency, last 7 days (median day)', value: fmt.ms(now.p95), delta: delta(c.p95, { threshold: 0.2 }) }
        : { label: 'Services needing attention', value: `${flagged} <small style="font-size:15px;color:var(--text-secondary)">of ${summary.services.length}</small>`, delta: `<span class="delta">${flagged ? summary.services.filter((s) => s.status !== 'ok').map((s) => esc(s.service)).join(', ') : 'all stable'}</span>` },
      { label: 'Cost, last 7 days', value: fmt.usd(now.cost), delta: delta(c.cost, { threshold: 0.2 }) },
      { label: 'Requests per day, last 7 days', value: fmt.compact(now.requestsPerDay), delta: delta(c.requests, { higherIsBad: false, threshold: 0.2 }) },
    ];
    el.innerHTML = tiles.map((t) => `<div class="kpi"><div class="label">${t.label}</div><div class="value">${t.value}</div>${t.delta}</div>`).join('');
  }

  function renderTable() {
    const tbody = document.querySelector('#services tbody');
    const term = state.search.trim().toLowerCase();
    const list = summary.services.filter((s) => !term || s.service.includes(term) || s.region.includes(term));
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty">${summary.services.length ? `No service matches “${esc(state.search)}”.` : 'No data in this range.'}</td></tr>`;
      return;
    }
    const label = { ok: 'OK', warning: 'Warning', critical: 'Critical', unknown: 'n/a' };
    tbody.innerHTML = list.map((s) => {
      const n = s.now || {};
      const c = s.change || {};
      return `<tr tabindex="0" data-service="${esc(s.service)}" class="${s.service === state.service ? 'selected' : ''}">
        <td><span class="status ${s.status}">${label[s.status]}</span></td>
        <td><strong>${esc(s.service)}</strong><span class="region">${esc(s.region)}</span></td>
        <td class="num">${fmt.compact(n.requestsPerDay)}${delta(c.requests, { higherIsBad: false, threshold: 0.2, suffix: '' })}</td>
        <td class="num">${fmt.pct(n.errorRate)}${delta(c.errorRate, { threshold: 0.3, suffix: '' })}</td>
        <td class="num">${fmt.ms(n.p95)}${delta(c.p95, { threshold: 0.2, suffix: '' })}</td>
        <td class="num">${fmt.usd(n.cost)}${delta(c.cost, { threshold: 0.2, suffix: '' })}</td>
        <td>${sparkline(s.days, 'p95', s.service)}</td>
      </tr>`;
    }).join('');
  }

  function renderCharts() {
    const days = summary.overall.days;
    const el = $('charts');
    if (!days.length) { el.innerHTML = ''; return; }
    const allSpecs = [
      { key: 'errorRate', title: 'Error rate', f: (v) => fmt.pct(v), axis: (v) => fmt.pct(v, 1) },
      // p95 can't be summed across services, so this chart only exists for a single service.
      { key: 'p95', title: 'p95 latency', f: fmt.ms, axis: (v) => fmt.int(v), single: true },
      { key: 'requests', title: 'Requests', f: fmt.int, axis: fmt.compact, note: 'Dips every weekend are normal traffic.' },
      { key: 'cost', title: 'Cost (USD)', f: fmt.usd2, axis: fmt.usd },
    ];
    const specs = allSpecs.filter((s) => !s.single || state.service);
    el.innerHTML = specs.map((s, i) => `<div class="chart"><h3>${s.title}${state.service ? '' : ', all services'}</h3><p class="note">${s.note || ' '}</p><svg id="chart-${i}" role="img" aria-label="${s.title} by day"></svg></div>`).join('');
    specs.forEach((s, i) => lineChart($('chart-' + i), days, s));
  }

  // ---------- charts ----------
  /** Builds a path that breaks at null values instead of drawing them as zero. */
  function pathFor(points) {
    let d = '';
    let pen = false;
    for (const p of points) {
      if (p.y == null) { pen = false; continue; }
      d += (pen ? 'L' : 'M') + p.x.toFixed(1) + ',' + p.y.toFixed(1);
      pen = true;
    }
    return d;
  }

  function niceMax(v) {
    if (!v) return 1;
    const mag = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= v);
  }

  function lineChart(svg, days, spec) {
    const W = svg.clientWidth || 320;
    const H = 150;
    const pad = { l: 44, r: 8, t: 6, b: 20 };
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const vals = days.map((d) => d[spec.key]);
    const max = niceMax(Math.max(...vals.filter((v) => v != null)));
    const x = (i) => pad.l + (days.length === 1 ? 0 : (i / (days.length - 1)) * (W - pad.l - pad.r));
    const y = (v) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
    const pts = vals.map((v, i) => ({ x: x(i), y: v == null ? null : y(v) }));

    const winStart = Math.max(0, days.length - summary.window);
    const bandX = days.length > summary.window ? x(winStart) - (x(1) - x(0)) / 2 : pad.l;
    const ticks = [0, max / 2, max];
    const lastIdx = days.length - 1;
    const midIdx = Math.floor(lastIdx / 2);

    svg.innerHTML = `
      <rect class="band" x="${bandX}" y="${pad.t}" width="${W - pad.r - bandX}" height="${H - pad.t - pad.b}"></rect>
      ${ticks.map((t) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"></line>
        <text class="axis-label" x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${spec.axis(t)}</text>`).join('')}
      ${[0, midIdx, lastIdx].filter((v, i, a) => a.indexOf(v) === i).map((i) => `<text class="axis-label" x="${x(i)}" y="${H - 4}" text-anchor="${i === 0 ? 'start' : i === lastIdx ? 'end' : 'middle'}">${fmt.date(days[i].date)}</text>`).join('')}
      <path class="line" d="${pathFor(pts)}"></path>
      <line class="crosshair" y1="${pad.t}" y2="${H - pad.b}" visibility="hidden"></line>
      <circle class="dot" r="4.5" visibility="hidden"></circle>
      <rect x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${H}" fill="transparent"></rect>`;

    const cross = svg.querySelector('.crosshair');
    const dot = svg.querySelector('.dot');
    const hit = svg.querySelector('rect:last-of-type');
    const tip = $('tooltip');
    hit.addEventListener('mousemove', (e) => {
      const box = svg.getBoundingClientRect();
      const mx = ((e.clientX - box.left) / box.width) * W;
      const i = Math.max(0, Math.min(lastIdx, Math.round(((mx - pad.l) / (W - pad.l - pad.r)) * lastIdx)));
      const p = pts[i];
      cross.setAttribute('x1', p.x); cross.setAttribute('x2', p.x); cross.setAttribute('visibility', 'visible');
      if (p.y == null) dot.setAttribute('visibility', 'hidden');
      else { dot.setAttribute('cx', p.x); dot.setAttribute('cy', p.y); dot.setAttribute('visibility', 'visible'); }
      tip.innerHTML = `<strong>${fmt.date(days[i].date)}</strong> · ${vals[i] == null ? 'no data' : spec.f(vals[i])}`;
      tip.hidden = false;
      tip.style.left = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 8) + 'px';
      tip.style.top = e.clientY - 34 + 'px';
    });
    hit.addEventListener('mouseleave', () => {
      cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true;
    });
  }

  function sparkline(days, key, name) {
    const W = 120, H = 28, p = 2;
    const vals = days.map((d) => d[key]);
    const present = vals.filter((v) => v != null);
    if (present.length < 2) return '';
    // Zero baseline, not min–max: otherwise day-to-day noise on a stable service looks as dramatic as a real regression.
    const min = 0, max = Math.max(...present);
    const span = max || 1;
    const pts = vals.map((v, i) => ({ x: p + (i / (vals.length - 1)) * (W - 2 * p), y: v == null ? null : H - p - ((v - min) / span) * (H - 2 * p) }));
    const winX = days.length > summary.window ? pts[days.length - summary.window].x : p;
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(name)} p95 from ${fmt.ms(vals[0])} to ${fmt.ms(vals.at(-1))}">
      <title>${esc(name)} p95: ${fmt.ms(Math.min(...present))} – ${fmt.ms(max)}</title>
      <rect class="band" x="${winX}" y="0" width="${W - winX}" height="${H}"></rect>
      <path class="line" d="${pathFor(pts)}"></path></svg>`;
  }

  // ---------- data quality ----------
  async function loadQuality() {
    const issues = await getJSON('/api/data-quality');
    $('quality-count').textContent = issues.length ? `${issues.length} issue${issues.length > 1 ? 's' : ''} found and handled` : 'no issues found';
    $('quality-list').innerHTML = issues.map((i) =>
      `<li><span class="tag">${esc(i.type)}</span><strong>${esc(i.service ?? '?')}</strong>, ${esc(i.date ?? 'unknown date')}: ${esc(i.detail)}</li>`).join('');
  }

  // ---------- wiring ----------
  function setService(s) {
    state.service = s;
    $('f-service').value = s;
    refresh();
  }

  async function init() {
    meta = await getJSON('/api/meta');
    $('f-service').insertAdjacentHTML('beforeend', meta.services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    for (const id of ['f-from', 'f-to']) { $(id).min = meta.from; $(id).max = meta.to; }

    $('f-service').addEventListener('change', (e) => setService(e.target.value));
    $('f-from').addEventListener('change', (e) => { state.from = e.target.value; refresh(); });
    $('f-to').addEventListener('change', (e) => { state.to = e.target.value; refresh(); });
    $('f-search').addEventListener('input', (e) => { state.search = e.target.value; renderTable(); });
    $('f-reset').addEventListener('click', () => {
      Object.assign(state, { service: '', from: '', to: '', search: '' });
      for (const id of ['f-service', 'f-from', 'f-to', 'f-search']) $(id).value = '';
      refresh();
    });
    const pick = (e) => {
      const el = e.target.closest('[data-service]');
      if (el) setService(el.dataset.service === state.service && el.tagName === 'TR' ? '' : el.dataset.service);
    };
    document.querySelector('#services tbody').addEventListener('click', pick);
    document.querySelector('#services tbody').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
    $('alerts').addEventListener('click', pick);
    let t;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => summary && renderCharts(), 150); });

    await Promise.all([refresh(), loadQuality()]);
  }

  init().catch((e) => { $('error').textContent = 'Could not start: ' + e.message; $('error').hidden = false; });
})();
