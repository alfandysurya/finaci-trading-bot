import { GROUPS, runScan } from './scan.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const GCOL = { technical: 'var(--g-tech)', fundamental: 'var(--g-fund)', sentiment: 'var(--g-sent)', risk: 'var(--g-risk)' };
const GSHORT = { technical: 'T', fundamental: 'F', sentiment: 'S', risk: 'R' };
const GNAME = { technical: 'Technical', fundamental: 'Fundamental', sentiment: 'Sentiment', risk: 'Risk' };
const TLABEL = { sma_trend: 'Trend', rsi: 'RSI', macd: 'MACD', volume: 'Volume', valuation_pe: 'P/E', ev_ebitda: 'EV/EBITDA', fcf_yield: 'FCF yield', analyst: 'Analysts' };
const TGROUP = Object.fromEntries(Object.entries(GROUPS).flatMap(([g, ts]) => ts.map((t) => [t, g])));
const REASON = { short_history: 'Too little history', missing_data: 'Missing data', price: 'Price under $5', dollar_volume: 'Too thinly traded', no_data: 'No price data', stale_data: 'Stale data', trend: 'Below 200-day average', momentum: 'Down over 3 months', earnings_blackout: 'Earnings within 5 days' };
const usd = (v, d = 2) => '$' + (+v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v, d = 1) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(d) + '%';
const fmtDate = (s) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

let snap, cfg, state, result, selected = null, showAll = false;
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode: settings just aren't remembered */ } } };

function profileState(p) { const pr = cfg.profiles[p]; return { profile: p, toggles: [...pr.toggles], weights: { ...pr.weights } }; }
function isCustom() {
  const pr = cfg.profiles[state.profile];
  const sameT = pr.toggles.length === state.toggles.length && pr.toggles.every((t) => state.toggles.includes(t));
  const sameW = Object.keys(pr.weights).every((g) => Math.abs(pr.weights[g] - state.weights[g]) < 1e-9);
  return !(sameT && sameW);
}

// ------------------------------------------------------------------ controls
function buildControls() {
  $('#profiles').innerHTML = Object.entries(cfg.profiles).map(([k, p]) => `<button type="button" data-p="${esc(k)}">${esc(p.name)}</button>`).join('');
  $('#profiles').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state = profileState(b.dataset.p); update(); });
  $('#toggles').innerHTML = Object.entries(GROUPS).map(([g, ts]) => `<span class="grp-l">${GNAME[g]}</span><div class="chips">${ts.map((t) => `<button type="button" class="chip" data-t="${t}" style="--c:${GCOL[g]}"><i></i>${TLABEL[t]}</button>`).join('')}</div>`).join('');
  $('#toggles').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    const t = b.dataset.t;
    state.toggles = state.toggles.includes(t) ? state.toggles.filter((x) => x !== t) : cfg.toggles.filter((x) => x === t || state.toggles.includes(x));
    update();
  });
  $('#weights').innerHTML = ['technical', 'fundamental', 'sentiment', 'risk'].map((g) => `<label class="sl"><span style="--c:${GCOL[g]}"><i></i>${GNAME[g]}</span><input type="range" min="0" max="100" step="5" data-g="${g}" aria-label="${GNAME[g]} weight"><output data-o="${g}"></output></label>`).join('');
  $('#weights').addEventListener('input', (e) => {
    const g = e.target.dataset.g; if (!g) return;
    // keep weights summing to 100%: the other three share the change in proportion
    const v = +e.target.value / 100, others = Object.keys(state.weights).filter((k) => k !== g);
    const rest = others.reduce((s, k) => s + state.weights[k], 0), left = 1 - v;
    others.forEach((k) => { state.weights[k] = rest > 0 ? (state.weights[k] / rest) * left : left / others.length; });
    state.weights[g] = v;
    update();
  });
  $('#equity').addEventListener('input', () => { const v = +$('#equity').value; if (v >= 100) { state.equity = v; update(); } });
  $('#reset').addEventListener('click', () => { state = { ...profileState('balanced'), equity: cfg.start_equity }; $('#equity').value = state.equity; update(); });
  $('#q').addEventListener('input', renderTable);
  $('#more').addEventListener('click', () => { showAll = !showAll; renderTable(); });
  $('#rk').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-t]'); if (!tr) return; select(tr.dataset.t, true); });
  $('#picks').addEventListener('click', (e) => { const b = e.target.closest('.pick'); if (b) select(b.dataset.t); });
}

function syncControls() {
  document.querySelectorAll('#profiles button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === state.profile)));
  document.querySelectorAll('#toggles .chip').forEach((b) => b.setAttribute('aria-pressed', String(state.toggles.includes(b.dataset.t))));
  document.querySelectorAll('#weights input').forEach((i) => { const w = state.weights[i.dataset.g]; i.value = Math.round(w * 100); $(`[data-o="${i.dataset.g}"]`).textContent = Math.round(w * 100) + '%'; });
  const name = cfg.profiles[state.profile].name;
  $('#mode').textContent = isCustom() ? `Custom, from ${name}` : name;
}

// ------------------------------------------------------------------ run + render
function update() {
  result = runScan(snap, state, state.equity); // a full rescore takes a few ms
  store.set('scanner-settings', state);
  syncControls();
  if (!selected || !result.ranked.some((r) => r.ticker === selected)) selected = result.picks[0]?.ticker || result.ranked[0]?.ticker || null;
  renderPicks(); renderChart(); renderFunnel(); renderTable();
}

function gbars(r) {
  return `<div class="gbars">${['technical', 'fundamental', 'sentiment', 'risk'].map((g) => `<div class="gb" title="${GNAME[g]} ${Math.round(r[g])}"><span>${GSHORT[g]}</span><span class="tr"><i style="width:${Math.max(0, Math.min(100, r[g]))}%;--c:${GCOL[g]}"></i></span><span class="v">${Math.round(r[g])}</span></div>`).join('')}</div>`;
}

function renderPicks() {
  const picks = result.picks;
  $('#res-title').textContent = picks.length === 3 ? 'Top 3' : picks.length ? `Top ${picks.length}` : 'No picks';
  if (!picks.length) { $('#picks').innerHTML = '<div class="empty" style="grid-column:1/-1">No stock passes the checks with these settings. Turn an indicator back on or pick another profile.</div>'; return; }
  $('#picks').innerHTML = picks.map((p, i) => {
    const s = p.size, ok = p.status === 'ok';
    const why = p.why.map(([t, v]) => `<span>${TLABEL[t]} ${Math.round(v)}</span>`).join('');
    const skip = { below_minimum: `Skipped: the position would be under $${cfg.sizing.min_order}`, invalid: 'Skipped: no valid stop', open_risk_limit: 'Skipped: total open risk would pass 5%' }[p.status];
    return `<button type="button" class="pick" data-t="${esc(p.ticker)}" aria-pressed="${p.ticker === selected}">
      <div class="pk-top"><div><span class="pk-n">#${i + 1}</span><div class="pk-t">${esc(p.ticker)}</div><div class="pk-name">${esc(p.name || '')}</div><div class="pk-sec">${esc(p.sector)}</div></div>
        <div class="pk-score"><b>${Math.round(p.blend)}</b><span>score</span></div></div>
      ${gbars(p)}
      <div class="why">${why}</div>
      ${ok ? `<dl class="trade" style="margin:0"><div><dt>Entry</dt><b>${usd(p.close)}</b></div><div><dt>Stop</dt><b>${usd(p.stop)}</b></div><div><dt>Buy</dt><b>${usd(s.value, 0)}</b></div></dl>` : `<p class="skip">${skip}</p>`}
    </button>`;
  }).join('');
}

function select(t, scroll = false) {
  selected = t;
  document.querySelectorAll('.pick').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === t)));
  document.querySelectorAll('#rk tr[data-t]').forEach((tr) => tr.classList.toggle('sel', tr.dataset.t === t));
  renderChart();
  if (scroll) $('#chart').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// ------------------------------------------------------------------ chart
const svgEl = $('#ch'), fig = $('#fig');
let tip = null;
function renderChart() {
  const row = result.ranked.find((r) => r.ticker === selected);
  const series = row && snap.closes.series[row.ticker];
  if (!row || !series) { $('#ch-title').textContent = 'No chart'; svgEl.innerHTML = ''; return; }
  const dates = snap.closes.dates;
  const pick = result.picks.find((p) => p.ticker === row.ticker);
  const stop = pick ? pick.stop : +row.close - cfg.sizing.stop_atr_mult * +row.atr14;
  $('#ch-title').textContent = `${row.ticker} · ${row.name || ''} · rank ${row.rank} · 3 months ${pct(+row.ret_63d)}`;
  const W = fig.clientWidth, H = fig.clientHeight, narrow = W < 520;
  const m = { l: 6, r: narrow ? 50 : 64, t: 10, b: 22 };
  const pts = series.map((v, i) => [i, v]).filter(([, v]) => v !== null);
  if (pts.length < 2) { svgEl.innerHTML = ''; return; }
  const sma = series.map((_, i) => { if (i < 49) return null; const w = series.slice(i - 49, i + 1); return w.includes(null) ? null : w.reduce((a, b) => a + b, 0) / 50; });
  const spy = snap.closes.series.SPY, first = pts[0];
  const spyRel = spy && spy[first[0]] ? spy.map((v) => (v === null ? null : (v / spy[first[0]]) * first[1])) : null;
  const vals = [...pts.map((p) => p[1]), stop, ...sma.filter((v) => v !== null), ...(spyRel ? spyRel.filter((v) => v !== null) : [])];
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  const n = dates.length, x = (i) => m.l + (i / (n - 1)) * (W - m.l - m.r), y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  const line = (arr) => { let d = '', on = false; arr.forEach((v, i) => { if (v === null) { on = false; return; } d += (on ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1); on = true; }); return d; };
  const ticks = 4, grid = Array.from({ length: ticks + 1 }, (_, k) => lo + ((hi - lo) * k) / ticks);
  const months = []; dates.forEach((d, i) => { if (i && d.slice(5, 7) !== dates[i - 1].slice(5, 7)) months.push(i); });
  const last = pts[pts.length - 1];
  const area = `M${x(pts[0][0])},${H - m.b}` + pts.map(([i, v]) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('') + `L${x(last[0])},${H - m.b}Z`;
  svgEl.innerHTML = `
    ${grid.map((v) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}
    ${months.filter((_, k) => !narrow || k % 2 === 0).map((i) => `<text class="tick" x="${x(i)}" y="${H - 6}" text-anchor="middle">${new Date(dates[i] + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</text>`).join('')}
    <path class="area" d="${area}" opacity=".55"/>
    ${spyRel ? `<path class="spy" d="${line(spyRel)}"/>` : ''}
    <path class="sma" d="${line(sma)}"/>
    <path class="px" d="${line(series)}"/>
    <line class="stop" x1="${m.l}" x2="${W - m.r}" y1="${y(stop)}" y2="${y(stop)}"/>
    <text class="stop-l" x="${W - m.r + 6}" y="${y(stop) + 4}">${narrow ? '' : 'Stop '}${(+stop).toFixed(0)}</text>
    <circle class="last" cx="${x(last[0])}" cy="${y(last[1])}" r="4.5"/>
    <text class="last-l" x="${W - m.r + 6}" y="${Math.min(y(last[1]) + 4, y(stop) - 12)}">${(+last[1]).toFixed(narrow ? 0 : 2)}</text>
    <line class="hair" id="hair" y1="${m.t}" y2="${H - m.b}" x1="-10" x2="-10"/>`;
  svgEl.onpointermove = (e) => {
    const r = svgEl.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - m.l) / (W - m.l - m.r)) * (n - 1))));
    if (series[i] === null) return;
    const h = svgEl.querySelector('#hair'); h.setAttribute('x1', x(i)); h.setAttribute('x2', x(i));
    if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; fig.appendChild(tip); }
    tip.hidden = false; tip.style.left = x(i) + 'px'; tip.style.top = y(series[i]) + 'px';
    tip.textContent = `${fmtDate(dates[i])} · ${usd(series[i])}`;
  };
  svgEl.onpointerleave = () => { if (tip) tip.hidden = true; const h = svgEl.querySelector('#hair'); if (h) { h.setAttribute('x1', -10); h.setAttribute('x2', -10); } };
}
const chartRO = new ResizeObserver(() => { if (result) renderChart(); });
chartRO.observe(fig);

// ------------------------------------------------------------------ funnel + table
function renderFunnel() {
  const all = snap.universe_size, liquid = snap.rows.length, passed = result.ranked.length, picks = result.picks.length;
  const steps = [['S&P 500 constituents', all], ['Liquid enough to trade', liquid], ['Pass trend and data checks', passed], ['Picked this week', picks]];
  $('#funnel').innerHTML = steps.map(([l, v], i) => `<div class="fn"><div class="fn-h"><span>${l}</span><b>${v}</b></div><div class="fn-bar${i === 3 ? ' last' : ''}" style="width:${Math.max(1.5, (v / all) * 100)}%"></div></div>`).join('');
  const counts = {};
  [...Object.values(snap.rejects), ...Object.values(result.rejected)].forEach((r) => { counts[r] = (counts[r] || 0) + 1; });
  $('#drops').innerHTML = '<span class="grp-l">Why stocks were dropped</span>' + Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([r, c]) => `<div class="drop"><span>${esc(REASON[r] || r)}</span><span>${c}</span></div>`).join('')
    + (snap.coverage ? `<p class="note" style="margin-top:6px">Data found for the ${snap.coverage.stocks} liquid stocks: fundamentals ${snap.coverage.fundamentals}, analyst views ${snap.coverage.analyst}, next earnings date ${snap.coverage.earnings_date}. A missing value scores 0 in its group; an unknown earnings date does not block a pick.</p>` : '');
}

function renderTable() {
  const q = $('#q').value.trim().toLowerCase();
  const pickSet = new Set(result.picks.map((p) => p.ticker));
  let rows = result.ranked.filter((r) => !q || r.ticker.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q) || (r.sector || '').toLowerCase().includes(q));
  const total = rows.length; if (!showAll && !q) rows = rows.slice(0, 15);
  $('#rk-count').textContent = `${result.ranked.length} stocks`;
  $('#rk').innerHTML = rows.length ? rows.map((r) => {
    const ret = +r.ret_63d;
    return `<tr data-t="${esc(r.ticker)}" class="${pickSet.has(r.ticker) ? 'top' : ''}${r.ticker === selected ? ' sel' : ''}"><td class="r">${r.rank}</td><td class="tk">${esc(r.ticker)}</td><td class="nm hide-s" title="${esc(r.name)}">${esc(r.name || '')}</td><td class="hide-s">${esc(r.sector)}</td><td class="r">${r.blend.toFixed(1)}</td>
      <td><span class="mini" title="T ${Math.round(r.technical)} · F ${Math.round(r.fundamental)} · S ${Math.round(r.sentiment)} · R ${Math.round(r.risk)}">${['technical', 'fundamental', 'sentiment', 'risk'].map((g) => `<i style="height:${Math.max(2, r[g] * 0.18)}px;--c:${GCOL[g]}"></i>`).join('')}</span></td>
      <td class="r ${ret >= 0 ? 'up' : 'down'}">${pct(ret)}</td></tr>`;
  }).join('') : `<tr><td colspan="7" style="color:var(--muted);padding:16px 0;white-space:normal">${dropped(q)}</td></tr>`;
  $('#more').hidden = !!q || result.ranked.length <= 15;
  $('#more').textContent = showAll ? 'Show top 15' : `Show all ${result.ranked.length}`;
  $('#rk-note').textContent = q ? `${total} match${total === 1 ? '' : 'es'}. Tap a row to chart it.` : 'Highlighted rows are this week’s picks. Tap a row to chart it.';
}

// a search that misses the ranking says why the stock was dropped, if it was in the scan
function dropped(q) {
  const why = { ...snap.rejects, ...result.rejected };
  const hits = snap.rows.filter((r) => why[r.ticker] && (r.ticker.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q)))
    .concat(Object.keys(snap.rejects).filter((t) => t.toLowerCase().includes(q) && !snap.rows.some((r) => r.ticker === t)).map((t) => ({ ticker: t })))
    .slice(0, 5);
  if (!hits.length) return `No stock in the scan matches “${esc(q)}”.`;
  return hits.map((r) => `<b style="color:var(--ink);font-weight:500">${esc(r.ticker)}</b>${r.name ? ' (' + esc(r.name) + ')' : ''} was dropped: ${esc((REASON[why[r.ticker]] || why[r.ticker]).toLowerCase())}.`).join('<br>');
}

function heroLine() {
  const spy = snap.closes.series.SPY; if (!spy) return;
  const s = $('#hero-bg'), W = 520, H = 300, v = spy.filter((x) => x !== null), lo = Math.min(...v), hi = Math.max(...v);
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const pts = spy.map((p, i) => (p === null ? null : [(i / (spy.length - 1)) * W, 20 + (1 - (p - lo) / (hi - lo)) * (H - 60)])).filter(Boolean);
  const d = pts.map(([a, b], i) => (i ? 'L' : 'M') + a.toFixed(1) + ',' + b.toFixed(1)).join('');
  s.innerHTML = `<path class="area" d="${d}L${W},${H}L0,${H}Z"/><path d="${d}"/>`;
}

// ------------------------------------------------------------------ theme + nav (same as the portfolio)
const isDark = () => getComputedStyle(document.documentElement).getPropertyValue('--is-dark').trim() === '1';
const syncSwitch = () => $('#theme').setAttribute('aria-checked', String(isDark()));
$('#theme').addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('portfolio-theme', next); } catch (e) { /* storage blocked: theme still switches */ }
  syncSwitch();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncSwitch);
syncSwitch();
const navLinks = [...document.querySelectorAll('header nav a[href^="#"]')];
const spyNav = new IntersectionObserver((es) => es.forEach((e) => {
  if (e.isIntersecting) navLinks.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id));
}), { rootMargin: '-45% 0px -50% 0px' });
['scanner', 'ranking', 'method', 'results'].forEach((id) => spyNav.observe(document.getElementById(id)));

// ------------------------------------------------------------------ start
try {
  snap = await fetch('data/snapshot.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  cfg = snap.config;
  const saved = store.get('scanner-settings', null);
  state = saved && cfg.profiles[saved.profile] && Array.isArray(saved.toggles) && saved.weights ? saved : profileState('balanced');
  state.toggles = state.toggles.filter((t) => cfg.toggles.includes(t));
  state.equity = +saved?.equity >= 100 ? +saved.equity : cfg.start_equity;
  $('#equity').value = state.equity;
  $('#asof').textContent = `Prices to ${fmtDate(snap.data_through)} · ${snap.rows.length} liquid stocks`;
  $('#tags').insertAdjacentHTML('beforeend', `<li class="tag">${snap.universe_size} stocks scanned</li><li class="tag">Data to ${esc(fmtDate(snap.data_through))}</li>`);
  buildControls(); heroLine(); update();
} catch (e) {
  $('#asof').innerHTML = '<span class="err">The latest scan could not be loaded.</span>';
  $('#picks').innerHTML = '<div class="empty" style="grid-column:1/-1">The scan data is missing. Try again later.</div>';
  console.error(e);
}
