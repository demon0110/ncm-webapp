#!/usr/bin/env node
/**
 * Cradlepoint NCM Reporting Dashboard - Express Server
 * Fetches data from NCM v2 + v3 APIs and serves a self-contained web dashboard.
 * Includes in-memory caching with background refresh for fast page loads.
 */

require("dotenv").config();
const express = require("express");
const path = require("path");
const NodeCache = require("node-cache");
const ncmApi = require("./ncm-api");

const app = express();
const PORT = process.env.PORT || 3000;
const CACHE_TTL_MINUTES = parseInt(process.env.CACHE_TTL_MINUTES) || 30;
const CACHE_TTL_SECONDS = CACHE_TTL_MINUTES * 60;

// ── In-Memory Cache ─────────────────────────────────────────────
const cache = new NodeCache({ stdTTL: CACHE_TTL_SECONDS, checkperiod: 120 });
let refreshing = false;
let lastRefreshError = null;

async function refreshCache() {
  if (refreshing) return;
  refreshing = true;
  lastRefreshError = null;
  console.log("[Cache] Starting background refresh...");
  const start = Date.now();

  try {
    const data = await ncmApi.fetchFullReport();
    cache.set("report", data);
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[Cache] Refresh complete in ${elapsed}s`);
  } catch (err) {
    lastRefreshError = err.message;
    console.error("[Cache] Refresh error:", err.message);
  }

  refreshing = false;
}

// Serve static frontend
app.use(express.static(path.join(__dirname, "public")));

// ── API Routes ─────────────────────────────────────────────────────

// Health check / config status
app.get("/api/status", (req, res) => {
  const hasV2 =
    process.env.X_ECM_API_ID &&
    process.env.X_ECM_API_KEY &&
    process.env.X_CP_API_ID &&
    process.env.X_CP_API_KEY;
  const hasV3 = !!process.env.V3_BEARER_TOKEN;
  res.json({
    status: "ok",
    v2_configured: !!hasV2,
    v3_configured: hasV3,
    threshold_mb: parseFloat(process.env.USAGE_THRESHOLD_MB) || 5,
    lookback_days: parseInt(process.env.LOOKBACK_DAYS) || 30,
  });
});

// Full report data — returns cached data or 202 while loading
app.get("/api/report", (req, res) => {
  const cached = cache.get("report");
  if (cached) {
    console.log("[API] Serving cached report");
    return res.json(cached);
  }

  if (refreshing) {
    return res.status(202).json({ status: "loading", message: "Data is being fetched from NCM..." });
  }

  // No cache and not refreshing — kick off a refresh
  refreshCache();
  return res.status(202).json({ status: "loading", message: "Data is being fetched from NCM..." });
});

// Cache status
app.get("/api/cache-status", (req, res) => {
  const cached = cache.get("report");
  res.json({
    cached: !!cached,
    refreshing,
    lastUpdated: cached ? cached.generated : null,
    lastError: lastRefreshError,
    ttlMinutes: CACHE_TTL_MINUTES,
  });
});

// Force refresh
app.post("/api/refresh", (req, res) => {
  cache.del("report");
  refreshCache();
  res.status(202).json({ status: "refreshing", message: "Cache cleared, refreshing data..." });
});

// Individual section endpoints for lighter loads
app.get("/api/routers", async (req, res) => {
  try {
    const routers = await ncmApi.v2Fetch("routers");
    res.json(routers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/groups", async (req, res) => {
  try {
    const groups = await ncmApi.v2Fetch("groups");
    res.json(groups);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/net-devices", async (req, res) => {
  try {
    const devices = await ncmApi.v2Fetch("net_devices");
    res.json(devices);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/subscriptions", async (req, res) => {
  try {
    const subs = await ncmApi.v3Fetch("subscriptions");
    res.json(subs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`\n╔══════════════════════════════════════════════╗`);
  console.log(`║  NCM Reporting Dashboard                     ║`);
  console.log(`║  http://localhost:${PORT}                        ║`);
  console.log(`║  Background refresh: every ${CACHE_TTL_MINUTES} min            ║`);
  console.log(`╚══════════════════════════════════════════════╝\n`);

  // Start background data fetch immediately on startup
  refreshCache();

  // Schedule periodic refresh
  setInterval(refreshCache, CACHE_TTL_SECONDS * 1000);
});
