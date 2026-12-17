<p align="center"><img src="docs/icon.svg" alt="finaci-trading-bot stock screener logo" width="96" height="96"></p>
<h1 align="center">finaci-trading-bot: Pluang semi-auto stock trader</h1>
<p align="center">A paper-first US stock screener and trading assistant in Python. It backtests rules, scores stocks and
proposes trades, and you decide what to do. Nothing in this repo can place a Pluang order.</p>
<p align="center">
  <a href="https://github.com/alfandysurya/finaci-trading-bot/actions/workflows/scanner-weekly.yml"><img alt="Weekly scan" src="https://github.com/alfandysurya/finaci-trading-bot/actions/workflows/scanner-weekly.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776ab">
</p>
<p align="center"><a href="#quick-start">Quick start</a> · <a href="#setup">Setup</a> · <a href="#workflow">Workflow</a> · <a href="scanner/README.md">Telegram scanner guide</a></p>

## Project status

| Part | Status |
|---|---|
| Fixed-rule proposals, `validate` gate, fees and data safety checks (`trader/`) | **Built** |
| Current strategy | **Not approved for real money** (`PAPER ONLY`) |
| Stock scanner with technical, fundamental, sentiment and risk scores (`scanner/`) | **Built** |
| Telegram picks and summaries, paper ledger, Google Drive and Sheets records | **Built**, runs on GitHub Actions |
| Portfolio page snapshot (`web/`) | **Built**, refreshed weekly by the "Scan now" workflow |

## Quick start

```bash
git clone https://github.com/alfandysurya/finaci-trading-bot.git
cd finaci-trading-bot
uv sync                                                  # Python and locked dependencies in .venv
uv run pytest -q                                         # offline test suite
uv run python -m trader.cli daily --synthetic            # offline proposal on generated prices
```

The last line writes `proposals/proposals_<date>.json` and `.md` from made-up prices, so you can see the output
without internet or keys. Delete them afterwards, or `git checkout proposals/`.

## Setup

### Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| [uv](https://docs.astral.sh/uv/getting-started/installation/) | any recent | installs Python 3.11+ and the locked dependencies |
| [Node.js](https://nodejs.org/) | 18 or newer | one test that runs `web/js/scan.js` against the Python scores |
| Internet | | real prices (Yahoo Finance) and the S&P 500 list (Wikipedia) |

### Configure

| File | What to set |
|---|---|
| `config.yaml` | the monthly trader. `universe.tickers`: only tickers you've checked are tradable on Pluang. `portfolio.equity_usd`: the amount you'll allocate. `costs.fee_rate`: `0.0020` if you're a Pluang Plus member. |
| `scanner.yaml` | the weekly scanner. `paper_account.start_equity`: your real account size, so sizes make sense. Profiles, gates and sizing too. |
| `holdings.yaml` | optional, your current positions for `daily`. Start from `holdings.example.yaml`. |

The scanner reads its keys from environment variables. On GitHub they are repository secrets; to run it on your own
computer, copy `.env.example` to `.env` (git-ignored), fill it in and load it with `set -a; . ./.env; set +a`.

| Variable | Needed for |
|---|---|
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | `weekly` and `daily` without `--dry-run` |
| `GOOGLE_SERVICE_ACCOUNT_JSON`, `DRIVE_FOLDER_ID` | the Drive archive and `check-drive` |
| `SHEET_ID` | the Google Sheet mirror (optional) |

How to get each one: [scanner/README.md](scanner/README.md), steps 1 to 5.

### Run

| Command | What it does |
|---|---|
| `uv run python -m trader.cli validate` | checks the monthly portfolio against SPY; decides `PAPER ONLY` |
| `uv run python -m trader.cli daily --holdings holdings.yaml` | this month's proposals |
| `uv run python -m scanner weekly --dry-run` | the week's top picks, printed to the console; no Telegram, Google or state changes |
| `uv run python -m scanner check-drive` | checks that the service account can write to the Drive folder |
| `uv run python -m scanner export-web` | rebuilds `web/data/snapshot.json` for the portfolio page |

To use the scanner for real on GitHub Actions, follow [scanner/README.md](scanner/README.md) from the start.

## Product plan

The planned bot posts the top 3 underrated US stocks to a Telegram group, with scores and the reason
for each. It suggests a position size and stop-loss, follows open picks, sends sell alerts, and
records wins and losses.

Agreed defaults, all adjustable within safety limits:

| Setting | Default |
|---|---|
| Score weights | 40% fundamental, 40% technical, 20% sentiment (rule-based) |
| Risk per trade | 1% of the account |
| Holding period | 2-8 weeks |
| Position limits | 20% per stock, about 5% total open risk, $30 minimum order |
| Drawdown pause | No new buys at -20% from peak |

The 5-10% net monthly goal is shown as a target only. It never increases risk. Tested results so far
are about 0.9-1.8% a month.

Changing score weights or holding period restarts the paper proof.

### Release stages

1. **Build check:** the scanner, alerts, fees and records work correctly.
2. **Paper validation:** at least 6 months and 30 closed trades, net ahead of SPY. Free data can't fairly
   backtest smaller stocks, so the live paper record decides this stage.
3. **Small live test:** about 3 months of manual trades with fills close to paper results.
4. **Normal use:** the full chosen amount.

The bot record, which includes every eligible pick automatically, decides the pass. Your own tapped
trades are tracked separately.

### Hosting

The scanner runs on GitHub Actions: `scanner-weekly` (Sunday 22:00 UTC), `scanner-daily` (weekdays 21:30 UTC) and
`Scan now` (Monday 05:17 WIB, or by hand). Each run commits its paper record to `scanner_state/`; the bulk archive goes
to Google Drive. See [the project tracker](docs/PROJECT_TRACKER.md) for current tasks.

## Workflow

The strategy is one fixed rule in `config.yaml`: SMA(50) above SMA(200), checked at the last
close of each month. Portfolio rules are the same in validation and in live proposals.

**1. Validate the portfolio** (after changing the universe, costs or portfolio settings):

```bash
uv run python -m trader.cli validate            # writes reports/validation_report.md + validation.json
```

Real money requires a Sharpe above SPY, after costs, on both the trading universe and the
2009 large-cap bias check. If it fails, proposals are marked `PAPER ONLY` and the execution
prompt places no orders. Don't change the rule just to pass: that's overfitting.

**2. Monthly proposals** (once, after the last US close of the month):

```bash
uv run python -m trader.cli daily --holdings holdings.yaml   # holdings file optional
```

This writes `proposals/proposals_YYYY-MM-DD.json` (for Claude) and `.md` (for you).

**3. Execute during US market hours.** The Pluang agent can't execute US stock orders while the
exchange is closed, so run this after 21:30 WIB (20:30 during US daylight time). Open a chat with
the Pluang connector, attach the JSON file and paste `prompts/pluang_execute.md`. Or place the
orders yourself in the Pluang app from the `.md` file.

`walkforward` still works for research, but trading no longer depends on it.

Add `--synthetic` to `daily`, `propose` or `walkforward` to run on generated data without internet. `validate` refuses it,
because it decides whether real money is allowed.

## Design choices

| Choice | Why |
|---|---|
| Daily bars, signal at close, fill at next open | Matches a confirm-each-trade workflow. There's no look-ahead (tested). |
| Long-only, no leverage | Pluang leverage costs 7.5% p.a. and dividend tax doubles to 30%. |
| Costs ≈ 0.44% per side (0.30% fee + 0.05% JFX/KBI + 11% VAT + 5 bps slippage) | Pluang's fee schedule. The JFX/KBI cap only binds on orders above $200. |
| One fixed rule, checked monthly | Walk-forward selection never beat fixed SMA(50,200) on Sharpe, and monthly checks cut orders by about half. |
| Validate the real portfolio against SPY | The per-ticker walk-forward report overstated drawdown protection compared with the top-8 portfolio. |
| Inverse-vol sizing, 15% cap, 5% cash buffer, max 8 names | Keeps a single bad name from sinking the account. |

## Known limitations

- **Survivorship bias:** the default universe is today's winners, and even the bias-check list contains only survivors, so backtest returns are still optimistic.
- **Data quality:** yfinance is free but unofficial. Swap to Massive (Polygon) or Alpaca data via `data.source: csv` if it breaks.

## Roadmap

1. **Fundamentals filter:** quality and value scores from SEC EDGAR, keyed by filing date (point-in-time), used to narrow the universe.
2. **News sentiment:** daily per-ticker headline sentiment (FinBERT or Claude API) as a veto or tilt. News text gets treated as untrusted data.
3. **Model stage:** a gradient-boosting model on technical + fundamental + sentiment features predicting forward returns, validated walk-forward, with PSI drift monitoring.
4. **Scheduling:** run `daily` automatically after US close and push the proposal summary to your phone.

_Not financial advice. Paper-check every proposal for a few weeks before committing real money._

## More projects

Other open-source projects by [@alfandysurya](https://github.com/alfandysurya):

- [Nihongo Dojo](https://github.com/alfandysurya/nihongo-dojo): JLPT N5/N4 Japanese study app (kana, kanji, vocabulary) with spaced repetition ([live](https://alfandysurya.github.io/nihongo-dojo/)).
- [clam](https://github.com/alfandysurya/clam): run two Claude Code accounts on one computer and move chats between them.
- [Inside the Digit Machine](https://github.com/alfandysurya/digit-machine-explainer): interactive CNN explainer: draw a digit and watch a neural network read it ([live](https://alfandysurya.github.io/digit-machine-explainer/)).
- [Pockéd](https://github.com/alfandysurya/pocked): payday budgeting PWA for households, built with React and Supabase ([live](https://alfandysurya.github.io/pocked/)).

## License
[MIT](LICENSE)
