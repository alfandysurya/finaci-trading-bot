"""Export one scan's inputs as web/snapshot.json for the portfolio page. PAPER ONLY.

The page re-runs the gates, scoring and sizing in the browser, so visitors can switch
profiles, indicators and weights. This module only collects the data: the liquid S&P 500
universe with its latest metrics, about six months of closes for the chart, and the
Python result for the default profile so the page can be checked against it.

It needs no secrets and touches no state: no ledger, Telegram, Drive or Sheets.
"""
from __future__ import annotations

import io
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import pandas as pd
import requests

from scanner.config import ROOT, active_settings
from scanner.fetch import ANALYST_COLS, FUNDAMENTAL_COLS
from scanner.scoring import apply_gates, build_metric_table, score_table, select_top
from scanner.sizing import size_position, stop_price
from scanner.universe import SP500_URL, liquidity_filter, normalise_ticker

SCHEMA = "scanner-web/v1"
OUT_PATH = ROOT / "web" / "data" / "snapshot.json"
LOOKBACK_DAYS = 400
CHART_BARS = 130
BENCHMARK = "SPY"
PRICE_CHUNK = 100
MIN_PRICE_COVERAGE = 0.5

METRIC_COLS = ["close", "sma50", "sma200", "rsi14", "macd_hist", "vol_trend", "ret_63d",
               "atr14", "atr_pct", "drawdown", "vol_20d_ann", "dollar_vol_20d"]


@dataclass
class Fetchers:
    sp500: Callable[[], pd.DataFrame]          # columns: ticker, name, sector
    prices: Callable[[list[str], str], dict[str, pd.DataFrame]]
    fundamentals: Callable[[list[str]], pd.DataFrame]
    analyst: Callable[[list[str]], pd.DataFrame]
    earnings: Callable[[list[str]], pd.Series]


def fetch_sp500_named() -> pd.DataFrame:
    """S&P 500 constituents with company names (same source as scanner.universe)."""
    resp = requests.get(SP500_URL, headers={"User-Agent": "Mozilla/5.0 (scanner)"}, timeout=30)
    resp.raise_for_status()
    table = pd.read_html(io.StringIO(resp.text))[0]
    return pd.DataFrame({
        "ticker": table["Symbol"].astype(str).map(normalise_ticker),
        "name": table["Security"].astype(str),
        "sector": table["GICS Sector"],
    }).reset_index(drop=True)


def default_fetchers() -> Fetchers:
    from scanner.fetch import fetch_analyst, fetch_earnings, fetch_fundamentals, fetch_prices

    return Fetchers(fetch_sp500_named, fetch_prices, fetch_fundamentals, fetch_analyst,
                    fetch_earnings)


def _clean(v):
    """JSON-safe scalar: finite float at full precision (so ties and ranks match the
    Python run exactly), dates as YYYY-MM-DD, NaN/NaT as None."""
    if v is None:
        return None
    if isinstance(v, (pd.Timestamp,)):
        return None if pd.isna(v) else v.strftime("%Y-%m-%d")
    if isinstance(v, str):
        return v
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f):
        return None
    return f


def _day(ts) -> pd.Timestamp:
    ts = pd.Timestamp(ts)
    if ts.tzinfo is not None:
        ts = ts.tz_localize(None)
    return ts.normalize()


def _fetch_prices(fetch, tickers: list[str], as_of: pd.Timestamp) -> dict[str, pd.DataFrame]:
    start = (as_of - pd.Timedelta(days=LOOKBACK_DAYS)).strftime("%Y-%m-%d")
    raw: dict[str, pd.DataFrame] = {}
    for i in range(0, len(tickers), PRICE_CHUNK):
        raw.update(fetch(tickers[i:i + PRICE_CHUNK], start) or {})
    out = {}
    for t, df in raw.items():  # look-ahead guard, as in the weekly run
        if df is None or df.empty:
            continue
        cut = df[df.index <= as_of]
        if not cut.empty:
            out[t] = cut
    return out


def _closes(prices: dict[str, pd.DataFrame], tickers: list[str]) -> dict:
    frame = pd.DataFrame({t: prices[t]["Close"] for t in tickers if t in prices})
    frame = frame.sort_index().tail(CHART_BARS)
    return {
        "dates": [d.strftime("%Y-%m-%d") for d in frame.index],
        "series": {t: [round(float(x), 2) if pd.notna(x) else None for x in frame[t]]
                   for t in frame.columns},
    }


def _reference(table: pd.DataFrame, cfg: dict, as_of: pd.Timestamp) -> dict:
    """Default-profile result, computed exactly as the weekly run does (no held tickers)."""
    gates, sz = cfg["gates"], cfg["sizing"]
    active = active_settings(cfg, {})
    candidates, gate_rejects = apply_gates(table, as_of, gates["stale_days"],
                                           gates["earnings_blackout_days"])
    ref = {"profile": active["profile"], "version": active["version"],
           "gate_rejects": gate_rejects, "blend": {}, "top": []}
    if not len(candidates):
        return ref
    scored = score_table(candidates, active)
    ref["blend"] = {t: _clean(v) for t, v in scored["blend"].items()}
    top = select_top(scored, n=3, max_per_sector=gates["max_per_sector"])
    equity = float(cfg["paper_account"]["start_equity"])
    for t, row in top.iterrows():
        close, atr = float(row["close"]), float(row["atr14"])
        stop = stop_price(close, atr, sz["stop_atr_mult"])
        size = size_position(equity, close, stop, sz["risk_pct"], sz["cap_pct"], sz["min_order"])
        ref["top"].append({"ticker": t, "blend": _clean(row["blend"]),
                           "reasons": list(row["reasons"]), "stop": _clean(stop),
                           "value": _clean(size["value"]), "status": size["status"]})
    return ref


def build_snapshot(cfg: dict, as_of: pd.Timestamp, fetchers: Fetchers,
                   now: pd.Timestamp | None = None) -> dict:
    as_of = _day(as_of)
    uni, gates = cfg["universe"], cfg["gates"]
    constituents = fetchers.sp500()
    names = dict(zip(constituents["ticker"], constituents["name"]))
    gics = dict(zip(constituents["ticker"], constituents["sector"]))
    tickers = list(dict.fromkeys(constituents["ticker"]))

    prices = _fetch_prices(fetchers.prices, tickers + [BENCHMARK], as_of)
    uni_prices = {t: prices[t] for t in tickers if t in prices}
    fresh_from = as_of - pd.Timedelta(days=gates["stale_days"])
    usable = sum(1 for df in uni_prices.values() if _day(df.index[-1]) >= fresh_from)
    if not tickers or usable < MIN_PRICE_COVERAGE * len(tickers):
        raise RuntimeError(f"price data covers {usable} of {len(tickers)} constituents")

    eligible, rejects = liquidity_filter(uni_prices, uni["min_dollar_volume"],
                                         uni["min_price"], uni.get("window", 20))
    for t in tickers:
        if t not in prices:
            rejects[t] = "no_data"

    if eligible:
        fund = fetchers.fundamentals(eligible)
        analyst = fetchers.analyst(eligible)
        earnings = fetchers.earnings(eligible)
    else:
        fund = pd.DataFrame(columns=FUNDAMENTAL_COLS)
        analyst = pd.DataFrame(columns=ANALYST_COLS)
        earnings = pd.Series(dtype="datetime64[ns]")
    fund = fund.reindex(eligible).copy()
    fund["sector"] = [gics.get(t) for t in fund.index]  # one sector source, as in weekly
    table = build_metric_table({t: prices[t] for t in eligible}, fund, analyst, earnings,
                               as_of)

    cols = METRIC_COLS + ["pe", "ev_ebitda", "fcf_yield"] + ANALYST_COLS
    rows = []
    for t, r in table.iterrows():
        row = {"ticker": t, "name": names.get(t), "sector": r.get("sector")}
        row.update({c: _clean(r.get(c)) for c in cols})
        row["last_bar"] = _clean(r.get("last_bar"))
        row["next_earnings"] = _clean(r.get("next_earnings"))
        rows.append(row)

    def known(cols):
        return int(sum(any(r.get(c) is not None for c in cols) for r in rows))

    coverage = {"stocks": len(rows), "fundamentals": known(["pe", "ev_ebitda", "fcf_yield"]),
                "analyst": known(ANALYST_COLS), "earnings_date": known(["next_earnings"])}
    data_through = max((_day(df.index[-1]) for df in uni_prices.values()), default=as_of)
    now = pd.Timestamp.now(tz="UTC") if now is None else now
    return {
        "schema": SCHEMA,
        "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "as_of": as_of.strftime("%Y-%m-%d"),
        "data_through": data_through.strftime("%Y-%m-%d"),
        "source": "Yahoo Finance via yfinance; S&P 500 list from Wikipedia",
        "config": {k: cfg[k] for k in ("universe", "gates", "sizing", "profiles", "toggles")}
                  | {"start_equity": cfg["paper_account"]["start_equity"]},
        "universe_size": len(tickers),
        "coverage": coverage,
        "rejects": {t: rejects[t] for t in sorted(rejects)},
        "rows": rows,
        "closes": _closes(prices, eligible + ([BENCHMARK] if BENCHMARK in prices else [])),
        "reference": _reference(table, cfg, as_of),
    }


def write_snapshot_json(snapshot: dict, path: Path = OUT_PATH) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(snapshot, separators=(",", ":"), allow_nan=False),
                   encoding="utf-8")
    tmp.replace(path)
    return path
