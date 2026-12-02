import json
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from statistics import median

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, FiniteFloat, TypeAdapter, model_validator

ROOT = Path(__file__).resolve().parent
ONE_DAY = timedelta(days=1)


class UsageRow(BaseModel):
    date: date
    service: str = Field(min_length=1)
    region: str = Field(min_length=1)
    requests: int = Field(ge=0, strict=True)
    errors: int = Field(ge=0, strict=True)
    p95_ms: int | None = Field(ge=0, strict=True)
    cost_usd: FiniteFloat | None

    @model_validator(mode="after")
    def check_counts(self):
        if self.errors > self.requests:
            raise ValueError("Errors exceed requests")
        return self

    @property
    def error_rate(self):
        return self.errors / self.requests if self.requests else None


def load_usage(path):
    rows = TypeAdapter(list[UsageRow]).validate_json(path.read_bytes())
    if not rows:
        raise ValueError("Usage file is empty")

    groups = defaultdict(list)
    flags = []
    records = []
    for row in rows:
        groups[row.date, row.service.strip().lower(), row.region].append(row)

    def flag(day, service, region, code, message):
        flags.append(dict(date=day, service=service, region=region, code=code, message=message))

    for (day, service, region), group in sorted(groups.items()):
        unique = []
        for row in group:
            if row not in unique:
                unique.append(row)
        if len(unique) < len(group):
            flag(day, service, region, "duplicate", "Exact duplicate removed.")
        if len(unique) > 1:
            canonical = [row for row in unique if row.service == service]
            flag(day, service, region, "conflict",
                 "Conflicting rows found. " + ("Kept the uniquely lowercase record."
                                               if len(canonical) == 1 else "Omitted the conflicting records."))
            if len(canonical) != 1:
                continue
            row = canonical[0]
        else:
            row = unique[0]

        row = row.model_copy(update={"service": service})
        if row.p95_ms is None:
            flag(day, service, region, "missing_latency", "Daily p95 latency is missing.")
        if row.cost_usd is not None and row.cost_usd < 0:
            flag(day, service, region, "invalid_cost",
                 f"Negative cost ({row.cost_usd:,.2f} USD) excluded from spend.")
            row = row.model_copy(update={"cost_usd": None})
        records.append(row)

    start, end = min(row.date for row in rows), max(row.date for row in rows)
    pairs = sorted({(row.service.strip().lower(), row.region) for row in rows})
    observed = {(row.date, row.service, row.region) for row in records}
    for offset in range((end - start).days + 1):
        day = start + offset * ONE_DAY
        for service, region in pairs:
            if (day, service, region) not in observed:
                flag(day, service, region, "missing_record", "No usable usage record for this day.")

    return start, end, pairs, records, sorted(flags, key=lambda item: (item["date"], item["service"]))


def find_alerts(records, end):
    history = defaultdict(list)
    current = []
    for row in records:
        if row.date == end:
            current.append(row)
        elif end - 7 * ONE_DAY <= row.date < end:
            history[row.service, row.region].append(row)

    alerts = []
    for row in current:
        previous = history[row.service, row.region]
        signals = []
        for metric, relative, absolute in (("error_rate", 0.5, 0.0025), ("p95_ms", 0.3, 1)):
            value = getattr(row, metric)
            samples = [getattr(item, metric) for item in previous if getattr(item, metric) is not None]
            if value is None or len(samples) < 3:
                continue
            baseline = median(samples)
            if value - baseline >= max(baseline * relative, absolute):
                signals.append(dict(metric=metric, value=value, baseline=baseline))
        if signals:
            alerts.append(dict(service=row.service, region=row.region, signals=signals))
    return sorted(alerts, key=lambda item: (-len(item["signals"]), item["service"]))


@asynccontextmanager
async def lifespan(app):
    app.state.usage = load_usage(ROOT / "service-usage.json")
    yield


app = FastAPI(lifespan=lifespan)
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(ROOT / "index.html")


@app.get("/api/dashboard")
def dashboard(request: Request, start: date | None = None, end: date | None = None,
              service: str | None = None):
    first, latest, pairs, records, flags = request.app.state.usage
    services = sorted({name for name, _ in pairs})
    end = end or latest
    start = start or end
    if not first <= start <= end <= latest:
        raise HTTPException(422, "Choose a date range within the available data.")
    if service is not None and service not in services:
        raise HTTPException(422, "Choose an available service.")

    selected_pairs = [pair for pair in pairs if service is None or pair[0] == service]
    scoped = [row for row in records if service is None or row.service == service]
    selected = [row for row in scoped if start <= row.date <= end]
    requests = sum(row.requests for row in selected)
    errors = sum(row.errors for row in selected)
    costs = [Decimal(str(row.cost_usd)) for row in selected if row.cost_usd is not None]
    return {
        "available": {"start": first, "end": latest, "services": services},
        "range": {"start": start, "end": end},
        "summary": {
            "requests": requests,
            "errors": errors,
            "error_rate": errors / requests if requests else None,
            "cost_usd": float(sum(costs)) if costs else None,
            "cost_records": len(costs),
            "reported": len(selected),
            "expected": ((end - start).days + 1) * len(selected_pairs),
        },
        "series": [dict(service=name, region=region) for name, region in selected_pairs],
        "records": [dict(row.model_dump(), error_rate=row.error_rate) for row in selected],
        "alerts": find_alerts(scoped, end),
        "flags": [flag for flag in flags if start <= flag["date"] <= end
                  and (service is None or flag["service"] == service)],
        "flag_count": len(flags),
    }
