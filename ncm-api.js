/**
 * NCM API Module - Handles all Cradlepoint NCM v2 + v3 API calls
 * Includes pagination, retry logic, rate-limit handling, and batched usage fetching.
 */

const axios = require("axios");

const V2_BASE = "https://www.cradlepointecm.com/api/v2";
const V3_BASE = "https://api.cradlepointecm.com/api/v3";

function getV2Headers() {
  return {
    "X-ECM-API-ID": process.env.X_ECM_API_ID,
    "X-ECM-API-KEY": process.env.X_ECM_API_KEY,
    "X-CP-API-ID": process.env.X_CP_API_ID,
    "X-CP-API-KEY": process.env.X_CP_API_KEY,
    "Content-Type": "application/json",
  };
}

function getV3Headers() {
  return {
    Authorization: `Bearer ${process.env.V3_BEARER_TOKEN}`,
    "Content-Type": "application/vnd.api+json",
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * HTTP GET with retry + rate-limit handling
 */
async function apiGet(url, headers, params = {}, retries = 4) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const resp = await axios.get(url, {
        headers,
        params: attempt === 0 ? params : {},
        timeout: 60000,
        validateStatus: (s) => s < 500 || s === 429,
      });

      if (resp.status === 429) {
        const wait = parseInt(resp.headers["retry-after"] || "10", 10);
        console.log(`    Rate limited, waiting ${wait}s...`);
        await sleep(wait * 1000);
        continue;
      }

      return resp;
    } catch (err) {
      const wait = 5000 * (attempt + 1);
      console.log(
        `    Connection error (${err.code || err.message}), retry in ${wait / 1000}s...`
      );
      await sleep(wait);
    }
  }
  return null;
}

/**
 * Paginated fetch from NCM v2 API
 */
async function v2Fetch(endpoint, extraParams = {}, maxRecords = null) {
  const params = { limit: 500, ...extraParams };
  const results = [];
  let url = `${V2_BASE}/${endpoint}/`;
  let isFirst = true;

  while (url) {
    const resp = await apiGet(url, getV2Headers(), isFirst ? params : {});
    isFirst = false;

    if (!resp || resp.status !== 200) {
      if (resp) console.log(`  WARN ${endpoint}: ${resp.status}`);
      break;
    }

    const data = resp.data;
    results.push(...(data.data || []));

    if (maxRecords && results.length >= maxRecords) {
      return results.slice(0, maxRecords);
    }

    url = data.meta?.next || null;
  }

  return results;
}

/**
 * Paginated fetch from NCM v3 API
 */
async function v3Fetch(endpoint) {
  const results = [];
  let url = `${V3_BASE}/${endpoint}/`;

  while (url) {
    const resp = await apiGet(url, getV3Headers());
    if (!resp || resp.status !== 200) break;

    const data = resp.data;
    results.push(...(data.data || []));
    url = data.links?.next || null;
  }

  return results;
}

/**
 * Fetch usage samples in batches of 25 routers, aggregate in memory
 */
async function fetchUsageSamples(routerIds, tsStart) {
  const routerUsage = {};
  let totalSamples = 0;
  const batchSize = 25;

  for (let i = 0; i < routerIds.length; i += batchSize) {
    const batch = routerIds.slice(i, i + batchSize);
    const batchStr = batch.join(",");
    const batchNum = Math.floor(i / batchSize) + 1;
    const totalBatches = Math.ceil(routerIds.length / batchSize);

    console.log(
      `  Usage batch ${batchNum}/${totalBatches}: ${batch.length} routers...`
    );

    let url = `${V2_BASE}/router_stream_usage_samples/`;
    let params = { router__in: batchStr, created_at__gt: tsStart, limit: 500 };
    let isFirst = true;
    let batchCount = 0;

    while (url) {
      const resp = await apiGet(
        url,
        getV2Headers(),
        isFirst ? params : {}
      );
      isFirst = false;

      if (!resp || resp.status !== 200) break;

      const data = resp.data;
      for (const s of data.data || []) {
        const rurl = s.router || "";
        if (!routerUsage[rurl]) {
          routerUsage[rurl] = { bytes_in: 0, bytes_out: 0, samples: 0 };
        }
        routerUsage[rurl].bytes_in += s.bytes_in || 0;
        routerUsage[rurl].bytes_out += s.bytes_out || 0;
        routerUsage[rurl].samples += 1;
        batchCount++;
      }

      url = data.meta?.next || null;
    }

    totalSamples += batchCount;
    console.log(`    → ${batchCount} samples`);
    await sleep(300); // Rate limit courtesy
  }

  return { routerUsage, totalSamples };
}

/**
 * Build carrier map from net_devices (mdm type)
 */
function buildCarrierMap(netDevices) {
  const routerCarriers = {};

  for (const nd of netDevices) {
    if (nd.type !== "mdm") continue;

    const rurl = nd.router || "";
    let carrier = nd.carrier || "";
    const carrierId = nd.carrier_id || "";

    if (!carrier || carrier === "Unknown Service" || carrier === "Unknown") {
      carrier = carrierId || "";
    }
    if (!carrier) continue;

    if (!routerCarriers[rurl]) routerCarriers[rurl] = new Set();
    routerCarriers[rurl].add(carrier);
  }

  // Convert Sets to sorted comma-separated strings
  const result = {};
  for (const [rurl, carriers] of Object.entries(routerCarriers)) {
    result[rurl] = [...carriers].sort().join(", ");
  }
  return result;
}

/**
 * Fetch and assemble the full report with all sections
 */
async function fetchFullReport() {
  const lookbackDays = parseInt(process.env.LOOKBACK_DAYS) || 30;
  const thresholdMB = parseFloat(process.env.USAGE_THRESHOLD_MB) || 5;
  const now = new Date();
  const tsStart = new Date(
    now.getTime() - lookbackDays * 86400000
  ).toISOString();

  // ── Fetch all data (parallelized) ────────────────────────────
  // Group 1: independent fetches run in parallel
  console.log("Fetching routers, groups, net devices, subscriptions (parallel)...");
  const [routers, groups, netDevices, subs] = await Promise.all([
    v2Fetch("routers"),
    v2Fetch("groups"),
    v2Fetch("net_devices"),
    v3Fetch("subscriptions"),
  ]);
  console.log(`  ${routers.length} routers, ${groups.length} groups, ${netDevices.length} net devices, ${subs.length} subscriptions`);

  const routerIds = routers.map((r) => String(r.id)).filter(Boolean);

  // Group 2: depends on routers being fetched, but these three are independent of each other
  console.log("Fetching metrics, alerts, usage samples (parallel)...");
  const [metrics, alerts, usageResult] = await Promise.all([
    v2Fetch("net_device_metrics"),
    v2Fetch("router_alerts", { created_at__gt: tsStart }, 5000),
    fetchUsageSamples(routerIds, tsStart),
  ]);
  const { routerUsage, totalSamples } = usageResult;
  console.log(`  ${metrics.length} metrics, ${alerts.length} alerts, ${totalSamples} usage samples`);

  // ── Build lookups ─────────────────────────────────────────────
  const groupMap = {};
  for (const g of groups) {
    groupMap[g.resource_url || ""] = g.name || "Unknown";
    groupMap[String(g.id)] = g.name || "Unknown";
  }

  const routerMap = {};
  for (const r of routers) {
    routerMap[r.resource_url || ""] = r;
    routerMap[String(r.id)] = r;
  }

  const carrierMap = buildCarrierMap(netDevices);

  function getCarrier(router) {
    const rurl = router.resource_url || "";
    return carrierMap[rurl] || "N/A";
  }

  const metricMap = {};
  for (const m of metrics) {
    metricMap[m.net_device || ""] = m;
  }

  // ── Build summary stats ───────────────────────────────────────
  const online = routers.filter((r) =>
    String(r.state || "").toLowerCase().includes("online")
  ).length;
  const offline = routers.length - online;

  const models = {};
  for (const r of routers) {
    const m = r.full_product_name || "Unknown";
    models[m] = (models[m] || 0) + 1;
  }

  let totalBytes = 0;
  let overThreshold = 0;
  for (const u of Object.values(routerUsage)) {
    const total = u.bytes_in + u.bytes_out;
    totalBytes += total;
    if (total / (1024 * 1024) > thresholdMB) overThreshold++;
  }

  // Active vs expired subscriptions
  const nowISO = now.toISOString();
  const activeSubs = subs.filter((s) => {
    const end = s.attributes?.end_time || "";
    return end > nowISO;
  }).length;

  // Carrier distribution
  const carrierDist = {};
  for (const r of routers) {
    const c = getCarrier(r);
    carrierDist[c] = (carrierDist[c] || 0) + 1;
  }

  // Group device counts
  const groupCounts = {};
  for (const r of routers) {
    const g = r.group || "";
    groupCounts[g] = (groupCounts[g] || 0) + 1;
  }

  // ── Assemble response ─────────────────────────────────────────
  return {
    generated: now.toISOString(),
    lookback_days: lookbackDays,
    threshold_mb: thresholdMB,

    summary: {
      total_routers: routers.length,
      online,
      offline,
      total_net_devices: netDevices.length,
      total_groups: groups.length,
      total_data_gb: (totalBytes / (1024 * 1024 * 1024)).toFixed(2),
      usage_samples: totalSamples,
      over_threshold: overThreshold,
      total_alerts: alerts.length,
      total_subscriptions: subs.length,
      active_subscriptions: activeSubs,
      expired_subscriptions: subs.length - activeSubs,
      models: Object.entries(models)
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({ name, count })),
      carrier_distribution: Object.entries(carrierDist)
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({ name, count })),
    },

    devices: routers.map((r) => {
      const rurl = r.resource_url || "";
      const usage = routerUsage[rurl] || { bytes_in: 0, bytes_out: 0 };
      const totalMB = (usage.bytes_in + usage.bytes_out) / (1024 * 1024);
      return {
        id: r.id,
        name: r.name || "N/A",
        model: r.full_product_name || "N/A",
        serial_number: r.serial_number || "N/A",
        carrier: getCarrier(r),
        state: r.state || "unknown",
        ip_address: r.ipv4_address || "N/A",
        mac: r.mac || "N/A",
        group: groupMap[r.group || ""] || "Unassigned",
        config_status: r.config_status || "N/A",
        state_updated_at: (r.state_updated_at || "N/A").substring(0, 19),
        reboot_required: !!r.reboot_required,
        usage_bytes_in: usage.bytes_in,
        usage_bytes_out: usage.bytes_out,
        usage_total_mb: Math.round(totalMB * 100) / 100,
        over_threshold: totalMB > thresholdMB,
      };
    }),

    signal: netDevices.map((nd) => {
      const rurl = nd.router || "";
      const rinfo = routerMap[rurl] || {};
      const m = metricMap[nd.resource_url || ""] || {};
      return {
        id: nd.id,
        router_name: rinfo.name || rurl,
        type: nd.type || "N/A",
        mode: nd.mode || "N/A",
        connection_state: nd.connection_state || "N/A",
        ip_address: nd.ipv4_address || "N/A",
        signal_strength: m.signal_strength || m.rssi || null,
        sinr: m.sinr || null,
        rsrp: m.rsrp || null,
        rsrq: m.rsrq || null,
        bytes_in: m.bytes_in || null,
        bytes_out: m.bytes_out || null,
      };
    }),

    alerts: alerts.map((a) => {
      const rurl = a.router || "";
      const rinfo = routerMap[rurl] || {};
      return {
        type: a.type || "N/A",
        router_name: rinfo.name || rurl,
        friendly_info: String(a.friendly_info || "").substring(0, 200),
        created_at: (a.created_at || "N/A").substring(0, 19),
        detected_at: (a.detected_at || "N/A").substring(0, 19),
      };
    }),

    subscriptions: subs.map((s) => {
      const attrs = s.attributes || {};
      const end = attrs.end_time || "";
      const st =
        s.relationships?.subscription_type?.data || {};
      return {
        id: s.id,
        name: attrs.name || "N/A",
        type: st.id || "N/A",
        quantity: attrs.quantity || 0,
        start_date: (attrs.start_time || "N/A").substring(0, 10),
        end_date: end ? end.substring(0, 10) : "N/A",
        status: end > nowISO ? "Active" : "Expired",
      };
    }),

    groups: groups.map((g) => ({
      id: g.id,
      name: g.name || "N/A",
      router_count: groupCounts[g.resource_url || ""] || 0,
    })),
  };
}

module.exports = { v2Fetch, v3Fetch, fetchFullReport };
