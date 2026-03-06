# Cradlepoint NCM Reporting Dashboard

A self-contained Node.js web application that connects to the Cradlepoint NCM API (v2 + v3) and displays a network reporting dashboard with device inventory, usage analysis, signal metrics, alerts, subscriptions, and group information.

## Features

- **Summary Dashboard** — Overview cards (online/offline, data transferred, alerts), model and carrier distribution charts, top 25 sites by data usage, and top 25 worst signal sites with threshold highlighting
- **Device Inventory** — All routers with model, serial, carrier, state, IP, group, config status
- **Usage Summary (30 Days)** — Per-router bandwidth usage with configurable threshold highlighting (default 5 MB)
- **Signal & Performance** — Net device metrics with red/orange highlighting for poor cellular thresholds (Signal < -85 dBm, SINR < 5/10, RSRP < -100/-90, RSRQ < -15/-10), sortable by worst signal, RSRP, SINR, strength, or router name
- **Alerts (30 Days)** — Alerts grouped by router name with expandable/collapsible sections, per-router alert counts, and cross-group search filtering
- **Subscriptions** — NCM subscription status (active/expired) from v3 API
- **Groups** — Router groups with device counts

All tables support search filtering, column sorting, and responsive layout.

### Performance & Caching

- **Server-side caching** — Report data is cached in memory and pre-fetched on server startup for instant page loads
- **Background refresh** — Server automatically re-fetches data from NCM every 30 minutes (configurable via `CACHE_TTL_MINUTES`)
- **Auto-refresh frontend** — Dashboard silently refreshes from cache every 10 minutes to keep data current
- **Parallelized API calls** — Independent NCM API calls run concurrently for faster data fetching
- **Manual refresh** — "Refresh Data" button forces a fresh fetch from NCM on demand

## Prerequisites

- **Node.js** v16 or later (v18+ recommended) — download from [nodejs.org](https://nodejs.org)
- **npm** (included with Node.js)
- **Cradlepoint NCM API Keys**:
  - V2 API keys: ECM ID, ECM Key, CP ID, CP Key (for routers, devices, usage, alerts)
  - V3 Bearer Token (for subscriptions and asset endpoints)

## Installation

Works on **Windows**, **macOS**, and **Linux**.

1. **Clone or copy** the `ncm-webapp` folder to your machine.

2. **Install dependencies:**

   ```bash
   cd ncm-webapp
   npm install
   ```

3. **Configure API keys:** Copy the example environment file and fill in your credentials:

   macOS / Linux:
   ```bash
   cp .env.example .env
   ```

   Windows (Command Prompt):
   ```cmd
   copy .env.example .env
   ```

   Windows (PowerShell):
   ```powershell
   Copy-Item .env.example .env
   ```

   Then open `.env` in any text editor and fill in your API keys:

   ```env
   # V2 API Keys (required)
   X_ECM_API_ID=your-ecm-api-id-here
   X_ECM_API_KEY=your-ecm-api-key-here
   X_CP_API_ID=your-cp-api-id-here
   X_CP_API_KEY=your-cp-api-key-here

   # V3 Bearer Token (required)
   V3_BEARER_TOKEN=your-v3-bearer-token-here

   # Optional settings
   PORT=3000
   USAGE_THRESHOLD_MB=5
   LOOKBACK_DAYS=30
   CACHE_TTL_MINUTES=30
   ```

4. **Start the server:**

   ```bash
   npm start
   ```

5. **Open your browser** to `http://localhost:3000`

## Getting Your API Keys

### V2 API Keys (ECM + CP)

1. Log in to your Cradlepoint NCM account
2. Go to **Account Settings** → **API Keys**
3. Generate or copy your **ECM API ID** and **ECM API Key**
4. Generate or copy your **CP API ID** and **CP API Key**

### V3 Bearer Token

1. Log in to your Cradlepoint NCM account
2. Navigate to the API token section (may vary by account type)
3. Generate a read-only Bearer Token for v3 API access

## Configuration Options

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Server port |
| `USAGE_THRESHOLD_MB` | `5` | Highlight routers with usage above this threshold (in MB) |
| `LOOKBACK_DAYS` | `30` | Number of days for usage samples and alerts |
| `CACHE_TTL_MINUTES` | `30` | How often the server re-fetches data from NCM in the background |

## Project Structure

```
ncm-webapp/
├── .env.example      # Template for API keys and config
├── .env              # Your actual API keys (git-ignored)
├── .gitignore        # Ignores node_modules and .env
├── package.json      # npm dependencies
├── server.js         # Express HTTP server
├── ncm-api.js        # NCM API client (v2 + v3 fetch, retry, batching)
├── public/
│   └── index.html    # Self-contained frontend dashboard
└── README.md         # This file
```

## API Endpoints

The server exposes these endpoints for the frontend:

| Endpoint | Description |
|---|---|
| `GET /api/status` | Check API configuration status |
| `GET /api/report` | Full report (served from cache, or 202 while loading) |
| `GET /api/cache-status` | Cache state (cached, refreshing, lastUpdated, ttlMinutes) |
| `POST /api/refresh` | Force a fresh data fetch from NCM |
| `GET /api/routers` | Raw router data from v2 API |
| `GET /api/groups` | Raw group data from v2 API |
| `GET /api/net-devices` | Raw net device data from v2 API |
| `GET /api/subscriptions` | Raw subscription data from v3 API |

## Notes

- The initial data load takes 1-3 minutes depending on the number of routers and usage data volume. Subsequent page loads are instant thanks to server-side caching.
- Usage samples are fetched in batches of 25 routers with brief delays between batches to respect NCM rate limits.
- Alerts are capped at 5,000 records per fetch.
- The `router_alerts` endpoint is used instead of `alerts` due to NCM API limitations.
- All API calls include automatic retry logic with exponential backoff for rate limits and connection errors.

## Troubleshooting

- **"Check .env" status** — Verify all 5 API key variables are set in your `.env` file
- **Timeout errors** — NCM API can be slow under load; the app retries automatically up to 5 times
- **403 errors on v3** — Your v3 token may not have access to all endpoints; subscriptions and asset_endpoints are the primary v3 data sources
- **409 errors on usage** — This is handled automatically by batching router IDs (max 25 per request)
