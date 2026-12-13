# NSE Pulse

A market dashboard for the National Stock Exchange of India: index strip, NIFTY 50 line/candlestick chart,
market breadth, top gainers and losers, sector heatmap, most active stocks and a personal watchlist.

Data comes from NSE's public MCP servers (`mcp.nseindia.in`): live cash-market data and Bhavcopy history.

> For educational purposes only — not investment advice.

## Two ways to run it

### Hosted on GitHub Pages (snapshots)
`.github/workflows/pages.yml` runs every 5 minutes during market hours (Mon–Fri, 08:30–16:25 IST), once at
18:00 IST and on every push. Each run executes `scripts/build-site.js`, which collects a snapshot into
`site/data.json` and deploys the page. The page re-checks for a new snapshot every minute.

GitHub can delay scheduled runs, so expect data to be roughly 5–15 minutes old. GitHub also pauses scheduled
workflows in a repository with no commits for 60 days; re-enable it under **Actions** if that happens.

Setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**, then run the
**Update dashboard** workflow once (Actions tab → Run workflow).

### Locally (live, every minute)
```
node server.js
```
Open http://localhost:4317. Indices refresh every minute, movers every 2 minutes and the full stock list every
3 minutes, pushed to the page as they arrive. The local version also records a minute-by-minute intraday
NIFTY line in `data/` and shows 1-month sparklines in the watchlist.

## Files
| Path | What it does |
|---|---|
| `public/index.html` | The dashboard page (works in both modes) |
| `public/shared.js` | Search ranking and market hours, shared by Node and the browser |
| `lib/nse.js` | Calls the NSE MCP servers and shapes the data |
| `names.js` | Company names for common symbols, so search works by name |
| `server.js` | Local live server (SSE) |
| `scripts/build-site.js` | Builds the static GitHub Pages site |
| `scripts/serve-site.js` | Serves `site/` locally to test a build |

Needs Node 18 or newer; no dependencies.
