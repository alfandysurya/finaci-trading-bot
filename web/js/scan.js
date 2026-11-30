// The scanner's rules, ported line for line from scanner/scoring.py and scanner/sizing.py.
// Pure functions: no DOM, so the same file runs in Node to check it against Python.

export const GROUPS = {
  technical: ['sma_trend', 'rsi', 'macd', 'volume'],
  fundamental: ['valuation_pe', 'ev_ebitda', 'fcf_yield'],
  sentiment: ['analyst'],
};
export const ALL_TOGGLES = [...GROUPS.technical, ...GROUPS.fundamental, ...GROUPS.sentiment];
const REQUIRED = ['close', 'sma200', 'ret_63d', 'atr14', 'sector'];

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? NaN : +v);
const missing = (v) => v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));

// 0-100 percentile rank, ties averaged, NaN stays NaN (pandas rank(method="average")).
export function percentileRank(values, higherIsBetter = true) {
  const v = values.map((x) => { const n = num(x); return Number.isNaN(n) ? NaN : (higherIsBetter ? n : -n); });
  const idx = v.map((x, i) => i).filter((i) => !Number.isNaN(v[i])).sort((a, b) => v[a] - v[b]);
  const out = v.map(() => NaN), n = idx.length;
  if (n === 0) return out;
  if (n === 1) { out[idx[0]] = 50; return out; }
  for (let i = 0; i < n;) {
    let j = i; while (j + 1 < n && v[idx[j + 1]] === v[idx[i]]) j++;
    const avg = (i + j) / 2 + 1; // average 1-based rank of the tie block
    for (let k = i; k <= j; k++) out[idx[k]] = ((avg - 1) / (n - 1)) * 100;
    i = j + 1;
  }
  return out;
}

const rowMean = (cols) => cols[0].map((_, i) => {
  const xs = cols.map((c) => c[i]).filter((x) => !Number.isNaN(x));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
});

const col = (rows, key) => rows.map((r) => num(r[key]));

function toggleRank(rows, t) {
  switch (t) {
    case 'sma_trend': return percentileRank(rows.map((r) => num(r.close) / num(r.sma50) - 1));
    case 'rsi': return percentileRank(rows.map((r) => -Math.abs(num(r.rsi14) - 55)));
    case 'macd': return percentileRank(rows.map((r) => num(r.macd_hist) / num(r.close)));
    case 'volume': return percentileRank(col(rows, 'vol_trend'));
    case 'valuation_pe': return percentileRank(rows.map((r) => { const p = num(r.pe); return p > 0 ? -p : NaN; }));
    case 'ev_ebitda': return percentileRank(rows.map((r) => { const e = num(r.ev_ebitda); return e > 0 ? -e : NaN; }));
    case 'fcf_yield': return percentileRank(col(rows, 'fcf_yield'));
    case 'analyst': return rowMean([
      percentileRank(col(rows, 'rec_mean'), false),
      percentileRank(col(rows, 'target_gap')),
      percentileRank(col(rows, 'rec_trend')),
    ]);
    default: throw new Error('unknown toggle ' + t);
  }
}

// Dates are YYYY-MM-DD strings; work in whole UTC days.
const dayNum = (s) => Math.floor(Date.parse(s + 'T00:00:00Z') / 864e5);
function businessDaysAfter(asOf, n) { // last day of pd.bdate_range(as_of + 1 day, periods=n)
  let d = dayNum(asOf), left = n;
  while (left > 0) { d++; const wd = new Date(d * 864e5).getUTCDay(); if (wd !== 0 && wd !== 6) left--; }
  return d;
}

// Gate order and reasons as in apply_gates. Unknown earnings date does not reject.
export function applyGates(rows, asOf, staleDays = 5, blackoutDays = 5) {
  const today = dayNum(asOf), blackoutEnd = businessDaysAfter(asOf, blackoutDays);
  const keep = [], rejected = {};
  for (const r of rows) {
    const ne = r.next_earnings ? dayNum(r.next_earnings) : null;
    let reason = null;
    if (!r.last_bar || today - dayNum(r.last_bar) > staleDays) reason = 'stale_data';
    else if (REQUIRED.some((c) => missing(r[c]))) reason = 'missing_data';
    else if (!(num(r.close) > num(r.sma200))) reason = 'trend';
    else if (!(num(r.ret_63d) > 0)) reason = 'momentum';
    else if (ne !== null && today <= ne && ne <= blackoutEnd) reason = 'earnings_blackout';
    if (reason) rejected[r.ticker] = reason; else keep.push(r);
  }
  return { candidates: keep, rejected };
}

// settings = { toggles: [...], weights: {technical, fundamental, sentiment, risk} }
export function scoreTable(rows, settings) {
  const out = rows.map((r) => ({ ...r, ranks: {} }));
  for (const t of settings.toggles) toggleRank(rows, t).forEach((v, i) => { out[i].ranks[t] = v; });
  for (const [g, members] of Object.entries(GROUPS)) {
    const on = settings.toggles.filter((t) => members.includes(t));
    out.forEach((r) => {
      r[g] = on.length ? on.reduce((s, t) => s + (Number.isNaN(r.ranks[t]) ? 0 : r.ranks[t]), 0) / on.length : 0;
    });
  }
  const risk = rowMean([
    percentileRank(col(rows, 'vol_20d_ann'), false),
    percentileRank(col(rows, 'atr_pct'), false),
    percentileRank(col(rows, 'drawdown')),
  ]);
  const w = settings.weights;
  out.forEach((r, i) => {
    r.risk = Number.isNaN(risk[i]) ? 0 : risk[i];
    r.blend = ['technical', 'fundamental', 'sentiment', 'risk'].reduce((s, g) => s + r[g] * (+w[g] || 0), 0);
  });
  return out;
}

// Top 3 rank_ columns by value (stable: ties keep toggle order).
export function reasons(row, toggles, k = 3) {
  return toggles.filter((t) => !Number.isNaN(row.ranks[t]))
    .map((t) => [t, row.ranks[t]])
    .sort((a, b) => b[1] - a[1])
    .slice(0, k);
}

export function rankAll(scored) {
  return [...scored].sort((a, b) => b.blend - a.blend || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
}

export function selectTop(ranked, n = 3, maxPerSector = 2) {
  const per = {}, chosen = [];
  for (const r of ranked) {
    if (chosen.length >= n) break;
    if ((per[r.sector] || 0) >= maxPerSector) continue;
    per[r.sector] = (per[r.sector] || 0) + 1;
    chosen.push(r);
  }
  return chosen;
}

export const stopPrice = (entry, atr, mult = 2) => entry - mult * atr;

export function sizePosition(equity, entry, stop, riskPct = 0.01, capPct = 0.2, minOrder = 30) {
  const bad = { quantity: 0, value: 0, risk: 0, status: 'invalid' };
  if (![equity, entry, stop].every(Number.isFinite)) return bad;
  if (equity <= 0 || entry <= 0 || stop <= 0 || stop >= entry) return bad;
  let q = (equity * riskPct) / (entry - stop), capped = false;
  if (q * entry > equity * capPct) { q = (equity * capPct) / entry; capped = true; }
  const value = q * entry;
  return { quantity: q, value, risk: q * (entry - stop), capped, status: value < minOrder ? 'below_minimum' : 'ok' };
}

// The whole weekly selection for one set of settings.
export function runScan(snap, settings, equity) {
  const g = snap.config.gates, sz = snap.config.sizing;
  const { candidates, rejected } = applyGates(snap.rows, snap.as_of, g.stale_days, g.earnings_blackout_days);
  const ranked = candidates.length ? rankAll(scoreTable(candidates, settings)) : [];
  ranked.forEach((r, i) => { r.rank = i + 1; r.why = reasons(r, settings.toggles); });
  const top = selectTop(ranked, 3, g.max_per_sector);
  const openRisk = [];
  const picks = top.map((r) => {
    const stop = stopPrice(+r.close, +r.atr14, sz.stop_atr_mult);
    const size = sizePosition(equity, +r.close, stop, sz.risk_pct, sz.cap_pct, sz.min_order);
    let status = size.status;
    if (status === 'ok') {
      const total = openRisk.reduce((a, b) => a + b, 0) + size.risk;
      if (total > equity * sz.open_risk_limit_pct + 1e-9) status = 'open_risk_limit';
      else openRisk.push(size.risk);
    }
    return { ...r, stop, size, status };
  });
  return { ranked, picks, rejected };
}
