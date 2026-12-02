from datetime import date
from decimal import Decimal

from fastapi.testclient import TestClient

from app import ROOT, app, load_usage


def test_load_sorts_and_cleans_service_days():
    start, end, pairs, records, flags = load_usage(ROOT / "service-usage.json")
    assert (start, end) == (date(2026, 10, 1), date(2026, 10, 30))
    assert len(pairs) == 8
    keys = [(row.date, row.service, row.region) for row in records]
    assert keys == sorted(set(keys))
    assert len(keys) == 239
    assert {flag["code"] for flag in flags} == {
        "duplicate", "conflict", "missing_record", "missing_latency", "invalid_cost",
    }
    assert len(flags) == 6

    oct19 = date(2026, 10, 19)
    assert (oct19, "web-gateway", "ap-south-1") not in keys
    payments = next(row for row in records if row.date == oct19 and row.service == "payments-api")
    assert payments.requests == 95398
    search = next(row for row in records if row.date == date(2026, 10, 9) and row.service == "search")
    assert search.cost_usd is None
    assert search.requests == 273809
    assert sum(row.p95_ms is None for row in records) == 2


def test_api_filters_aggregates_and_alerts():
    with TestClient(app) as client:
        page = client.get("/")
        assert page.status_code == 200
        for filename in ("styles.css", "app.js"):
            url = f"/static/{filename}"
            assert f'"{url}"' in page.text
            asset = client.get(url)
            assert asset.status_code == 200
            assert asset.content == (ROOT / "static" / filename).read_bytes()

        latest = client.get("/api/dashboard").json()
        assert latest["range"] == {"start": "2026-10-30", "end": "2026-10-30"}
        assert latest["summary"]["reported"] == latest["summary"]["expected"] == 8
        assert latest["alerts"][0]["service"] == "search"
        assert {signal["metric"] for signal in latest["alerts"][0]["signals"]} == {"error_rate", "p95_ms"}

        response = client.get("/api/dashboard", params={
            "service": "search", "start": "2026-10-08", "end": "2026-10-10",
        })
        assert response.status_code == 200
        selection = response.json()
        rows = selection["records"]
        summary = selection["summary"]
        assert len(rows) == summary["reported"] == summary["expected"] == 3
        assert {row["service"] for row in rows} == {"search"}
        assert rows[1]["date"] == "2026-10-09"
        assert rows[1]["cost_usd"] is None
        assert summary["cost_records"] == 2
        assert Decimal(str(summary["cost_usd"])) == (
            Decimal(str(rows[0]["cost_usd"])) + Decimal(str(rows[2]["cost_usd"]))
        )
        assert summary["error_rate"] == sum(row["errors"] for row in rows) / sum(row["requests"] for row in rows)
        assert [flag["code"] for flag in selection["flags"]] == ["invalid_cost"]

        gap = client.get("/api/dashboard", params={"service": "web-gateway", "end": "2026-10-19"}).json()
        assert gap["records"] == []
        assert gap["summary"]["reported"] == 0
        assert gap["summary"]["expected"] == 1
        assert gap["summary"]["error_rate"] is None
        assert gap["summary"]["cost_usd"] is None
        assert client.get("/api/dashboard", params={"start": "2026-10-31"}).status_code == 422
