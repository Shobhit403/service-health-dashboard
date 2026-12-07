# Service health dashboard

The page an operations lead opens first thing in the morning. It shows 30 days of usage data for 8 services and answers one question: **did anything get worse, and what is it?**

```bash
npm start      # http://localhost:3000
npm test       # 17 tests
```

You need Node 18 or later. There are no dependencies and nothing to install.

![Dashboard](docs/screenshot.png)

## What's on the page

Read from top to bottom, the page goes from "what do I need to do" to "why do you think so":

1. **Needs attention.** The page flags services on its own. Each service's last 7 days are compared with the 7 days before, and a service is flagged when its error rate, p95 latency or cost rose past a threshold. Each alert gives the number, the size of the change, and the first day it started getting worse ("Worse every day since Oct 21").
2. **Three headline numbers** for the current selection:
   - error rate, which says whether users are hurting
   - how many services need attention, which says where to look
   - 7-day cost, which says whether spending changed

   When a single service is selected, p95 latency replaces the services count.
3. **A services table**, sorted worst first. It shows the last 7 days and the change from the previous week, plus a p95 sparkline covering the whole range. Click a row to focus on that service.
4. **Daily trend charts** with hover. The last 7 days are shaded, so you can see which days the numbers above cover.
5. **Data quality.** Every problem found in the source file and what was done about it.

Filters: service, date range (from/to), and a search box that filters the table by service name or region.

### Today's answer

**search is critical.** Its p95 latency went from 264 ms to 1,102 ms (+317%) and its error rate from 0.84% to 2.70%, and both have been getting worse every day since Oct 21. The other seven services are stable.

## Data problems found and what I did

| # | Problem | What I did | Why |
|---|---|---|---|
| 1 | **Exact duplicate row**: payments-api on 2026-10-12 appears twice | Dropped one copy | It would double-count that day's requests and cost |
| 2 | **Mislabelled row**: `"Payments-API"` (different casing) on 2026-10-19 | Reassigned it to **web-gateway** | Its numbers (588k requests, 46 ms p95, $147) look nothing like payments-api (~90k, ~180 ms, ~$90) but match web-gateway. web-gateway is also the only service missing 10-19. Simply lowercasing the name would have created a fake 6× traffic spike for payments and a hole in web-gateway |
| 3 | **Missing `p95_ms`** (null) for media-resize 10-05 and auth-api 10-15 | Kept the row; latency left empty | Treating null as 0 would make latency look better. Charts show a gap, and weekly figures use the median of the days that have data |
| 4 | **Negative cost**: search 10-09 is −$130.28 | Stored as $130.28 | Its size matches a normal search day ($120–145), so it looks like a sign error, not a refund. Without the fix, that week's cost would be understated by about $260 |
| 5 | **Weekend traffic dips** (not an error, but a trap) | Compare whole weeks (last 7 days vs the 7 before), never day-over-day | Otherwise every Monday looks like a 70% traffic jump |

The rules for #2 are general, not hard-coded to this row. A row that clashes with another row for the same service and day is moved to another service only if that service is the **only** one missing a row for that day **and** the row's request volume is within ~1.5× of that service's median. Otherwise the row is dropped and the day is reported as a gap. Rows with invalid dates, non-integer counts, or more errors than requests are also dropped and reported.

All of this is in [src/clean.js](src/clean.js). The page lists the same issues under **Data quality**, and they're also available at `GET /api/data-quality`, so the cleaning isn't hidden from the person reading the numbers.

## How the alerts decide

The thresholds are in one place, `RULES` in [src/metrics.js](src/metrics.js):

| Metric | Warning | Critical |
|---|---|---|
| Error rate | ≥ 1.3× last week **and** ≥ +0.1 percentage points | ≥ 2× |
| p95 latency (median of daily p95) | ≥ +20% | ≥ +50% |
| Cost per day | ≥ +20% | — |

Each service is compared with **its own** previous week, not with the other services. reports always runs at about 1 s p95 and ~1% errors, and that's its normal, so it isn't flagged. The error-rate rule needs both a relative rise and an absolute rise, so a service going from 0.01% to 0.02% isn't flagged.

Two calculation choices:
- Error rate is total errors ÷ total requests. It is never an average of daily rates, which would give a quiet Sunday as much weight as a busy Tuesday.
- p95 is never added up or averaged across services, because that has no meaning. The all-services view leaves it out and the single-service view shows it.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/meta` | service list and date bounds |
| `GET /api/usage?service=&from=&to=` | cleaned rows |
| `GET /api/summary?service=&from=&to=` | headline numbers, per-service table, alerts, daily series |
| `GET /api/data-quality` | what the cleaning changed |

Bad filters (unknown service, malformed date, `from` after `to`) return `400` with a message instead of being silently ignored.

## Layout

```
server.js            HTTP server: API + static files (node:http, no framework)
src/clean.js         raw JSON → trusted rows + list of issues
src/metrics.js       rows → weekly comparison, status, alerts
public/              the page: plain HTML/CSS/JS, hand-drawn SVG charts
test/                node:test, covering cleaning rules, metrics on the real file, and the API
data/                service-usage.json as supplied
```

## Checking my own work

- **Tests.** Each cleaning rule has its own test. A test on the real file asserts that cleaning yields exactly 8 services × 30 days with no gaps and that row 10-19 ends up in web-gateway. The metrics tests assert that search is the only service flagged, that nothing is flagged if the range ends before Oct 20, and that reports, which is slow but steady, isn't flagged.
- **In a browser.** I loaded the page and checked the all-services view and the search view, the hover tooltips, the date filters (including a backwards range, which shows an error), and the search box. There are no console errors.
- **Checked the obvious fix before using it.** Lowercasing service names looks like the fix for `Payments-API`. Before writing the cleaner I printed each service's daily series, and that showed lowercasing would merge in a 588k-request day and leave web-gateway with a hole. That's why the reassignment rule exists.

## What I'd change with more time

- **Make the thresholds tunable per service and back them with history.** Fixed ratios over 7 days work for a 30-day file. With real data I'd rather use each service's own variability (for example a z-score against a rolling 4-week baseline), so a noisy service doesn't flag constantly and a very stable one gets flagged earlier. I'd also make "how bad is critical" a setting owned by the team.
- Put the cleaning step at ingestion with a stored audit log, instead of re-cleaning on every start, and alert the data owner when the source sends a clash or a negative cost.
- Use an SLO view (an error budget burned per service) instead of only week-over-week change. "Is this service worse than last week?" and "is it breaking its promise?" are different questions.
- Add a link from each alert to the runbook or owner.

## How I used the coding agent

I used a coding agent (Claude Code) for the whole build: profiling the data, the API, the page and the tests. I reviewed what it produced and changed course where it was wrong:
- The service-name problem looked like a casing typo. The per-service series showed it was a mislabelled web-gateway row, so I added a reassignment rule with a test instead of just lowercasing names.
- One test failed. The cause was a test fixture with more errors than requests, which the cleaner correctly dropped. I fixed the fixture, not the cleaner.
- After looking at the rendered page, I dropped an empty all-services p95 card and switched sparklines from per-row min–max scaling, which made normal noise look alarming, to a zero baseline. I also made delta colours turn red only past the alert thresholds. Before that, reports' +10% p95 showed red even though the service was marked OK.
