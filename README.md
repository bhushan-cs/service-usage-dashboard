# Service usage dashboard

With Python 3.10 or later, run `./run.sh` and open <http://127.0.0.1:8000>. The script creates or reuses `.venv`, installs dependencies when needed, runs pytest, and starts Uvicorn. FastAPI loads `service-usage.json` at startup and serves `index.html` with `static/styles.css` and `static/app.js`.

The dashboard opens on the latest day in the file. The service and inclusive date filters apply to totals, the service table, daily trends, alerts, and data-quality details. The table shows daily p95 for the final selected date. The trends display each service's daily p95 separately.

## Data cleanup

- Validate rows and sort by date, service, and region. Remove exact duplicates, including the October 12 payments row.
- Normalize service names with lowercase and trimmed whitespace. If normalized rows conflict, keep a uniquely lowercase canonical record when available. On October 19 this keeps `payments-api` and sets aside `Payments-API`. The missing `web-gateway` day remains a gap.
- Keep null latency as missing and retain the row's other values.
- Treat negative costs as missing. The October 9 search cost is excluded from spend and remains visible under Data quality. Spend sums valid costs, and error rate divides total errors by total requests.

## Needs attention

The banner compares the final selected date with each service and region's median over the preceding seven calendar days, including days before the selected range. Each metric needs at least three valid baseline values. Error rate flags when it rises by at least 50% and 0.25 percentage points. Daily p95 flags when it rises by at least 30% and 1 ms. These are dashboard thresholds for triage.
