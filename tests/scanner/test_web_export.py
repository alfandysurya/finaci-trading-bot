"""web_export: offline, with fake fetchers."""
import json
import shutil
import subprocess

import numpy as np
import pandas as pd
import pytest
import yaml

from scanner.config import ROOT, load_scanner_config
from scanner.web_export import (BENCHMARK, CHART_BARS, SCHEMA, Fetchers, build_snapshot,
                                write_snapshot_json)
from trader.data import synthetic_prices

AS_OF = pd.Timestamp("2026-10-30")
TICKERS = [f"T{i:02d}" for i in range(12)]
SECTORS = ["Energy", "Health Care", "Industrials", "Utilities"]


def _cfg():
    cfg = load_scanner_config()
    cfg["universe"]["min_dollar_volume"] = 0
    return cfg


def _fetchers(prices):
    rng = np.random.default_rng(3)
    n = len(TICKERS)
    fund = pd.DataFrame({"pe": rng.uniform(8, 40, n), "ev_ebitda": rng.uniform(5, 25, n),
                         "fcf_yield": rng.uniform(0, .08, n), "sector": ["X"] * n},
                        index=TICKERS)
    an = pd.DataFrame({"rec_mean": rng.uniform(1.5, 3.5, n),
                       "target_gap": rng.uniform(-.1, .3, n),
                       "rec_trend": rng.uniform(-.1, .1, n)}, index=TICKERS)
    sp = pd.DataFrame({"ticker": TICKERS, "name": [f"Co {t}" for t in TICKERS],
                       "sector": [SECTORS[i % 4] for i in range(n)]})
    return Fetchers(
        sp500=lambda: sp,
        prices=lambda tickers, start: {t: prices[t] for t in tickers if t in prices},
        fundamentals=lambda ts: fund.reindex(ts),
        analyst=lambda ts: an.reindex(ts),
        earnings=lambda ts: pd.Series(pd.NaT, index=list(ts), dtype="datetime64[ns]"),
    )


@pytest.fixture
def prices():
    out = synthetic_prices(TICKERS + [BENCHMARK], start="2024-06-01", end="2026-11-06", seed=11)
    return out


def test_snapshot_shape_and_no_lookahead(prices):
    snap = build_snapshot(_cfg(), AS_OF, _fetchers(prices), now=pd.Timestamp("2026-10-31"))
    assert snap["schema"] == SCHEMA
    assert snap["as_of"] == "2026-10-30" and snap["data_through"] <= "2026-10-30"
    assert {r["ticker"] for r in snap["rows"]} <= set(TICKERS)
    row = snap["rows"][0]
    for key in ("name", "sector", "close", "sma200", "atr14", "pe", "rec_mean", "last_bar"):
        assert key in row
    assert row["sector"] in SECTORS  # GICS sector wins over the fundamentals sector
    assert snap["closes"]["dates"][-1] <= "2026-10-30"
    assert len(snap["closes"]["dates"]) == CHART_BARS
    assert BENCHMARK in snap["closes"]["series"]
    assert BENCHMARK not in {r["ticker"] for r in snap["rows"]}
    cov = snap["coverage"]
    assert cov["stocks"] == len(snap["rows"]) == cov["fundamentals"] == cov["analyst"]
    assert cov["earnings_date"] == 0


def test_reference_matches_weekly_scoring(prices):
    snap = build_snapshot(_cfg(), AS_OF, _fetchers(prices))
    ref = snap["reference"]
    assert ref["profile"] == "balanced"
    assert len(ref["top"]) <= 3
    blends = [p["blend"] for p in ref["top"]]
    assert blends == sorted(blends, reverse=True)
    for p in ref["top"]:
        row = next(r for r in snap["rows"] if r["ticker"] == p["ticker"])
        assert p["stop"] == pytest.approx(row["close"] - 2 * row["atr14"], rel=1e-5)


def test_written_json_is_strict(prices, tmp_path):
    snap = build_snapshot(_cfg(), AS_OF, _fetchers(prices))
    path = write_snapshot_json(snap, tmp_path / "web" / "snapshot.json")
    json.loads(path.read_text(), parse_constant=lambda c: pytest.fail(f"non-JSON {c}"))


def test_outage_raises(prices):
    with pytest.raises(RuntimeError, match="price data covers"):
        build_snapshot(_cfg(), AS_OF, _fetchers({}))


def test_scan_now_workflow_is_weekly_manual_and_secret_free():
    path = ROOT / ".github" / "workflows" / "scan-now.yml"
    wf = yaml.safe_load(path.read_text())
    on = wf.get("on", wf.get(True))
    assert set(on) == {"schedule", "workflow_dispatch"}
    assert on["schedule"][0]["cron"] == "17 22 * * 0"  # Sunday evening US, Monday morning WIB
    text = path.read_text()
    assert "secrets." not in text
    assert "python -m scanner export-web" in text
    assert "git add web/data/snapshot.json" in text


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_browser_scoring_matches_python(prices, tmp_path):
    """web/js/scan.js must give the same scores, rejects and picks as scanner/scoring.py."""
    cfg = _cfg()
    snap = build_snapshot(cfg, AS_OF, _fetchers(prices))
    path = write_snapshot_json(snap, tmp_path / "snapshot.json")
    out = subprocess.run(["node", str(ROOT / "tests" / "scanner" / "scan_js_check.mjs"),
                          str(ROOT / "web" / "js" / "scan.js"), str(path)],
                         capture_output=True, text=True, check=True)
    js = json.loads(out.stdout)
    ref = snap["reference"]
    assert js["rejected"] == ref["gate_rejects"]
    assert js["blend"].keys() == ref["blend"].keys()
    for t, v in ref["blend"].items():
        assert js["blend"][t] == pytest.approx(v, abs=1e-9)
    assert [p["ticker"] for p in js["top"]] == [p["ticker"] for p in ref["top"]]
    for j, p in zip(js["top"], ref["top"]):
        assert j["stop"] == pytest.approx(p["stop"]) and j["value"] == pytest.approx(p["value"])
        assert j["status"] == p["status"] and j["reasons"] == p["reasons"]
