const fs = require("fs");
const path = require("path");

module.exports = function startKalshiIntelligence(app) {
  // Free-tier market intelligence: paginated public snapshots, no paid services.
  const directory = path.join(__dirname, "data");
  const file = path.join(directory, "kalshi-intelligence.json");
  const interval = 10 * 60 * 1000;
  const api = "https://api.elections.kalshi.com/trade-api/v2/markets";

  let database = { updatedAt: null, markets: {}, events: {}, runs: 0, lastError: null };
  let busy = false;

  try {
    fs.mkdirSync(directory, { recursive: true });
    if (fs.existsSync(file)) {
      database = JSON.parse(fs.readFileSync(file, "utf8"));
    }
  } catch (e) {
    console.error("[Intelligence] Existing database could not be read:", e.message);
  }

  database.markets ||= {};
  database.events ||= {};
  database.runs ||= 0;
  database.lastError ||= null;

  function save() {
    fs.mkdirSync(directory, { recursive: true });
    const temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(database));
    fs.renameSync(temp, file);
  }

  app.get("/api/intelligence", (req, res) => {
    const markets = Object.values(database.markets);
    const now = Date.now();
    const ageMs = database.updatedAt ? Math.max(0, now - Date.parse(database.updatedAt)) : null;
    res.set("Cache-Control", "no-store");
    res.json({
      status: busy ? "updating" : database.updatedAt ? "ready" : "waiting",
      updatedAt: database.updatedAt,
      ageMs,
      stale: ageMs === null ? true : ageMs > interval * 2,
      runs: database.runs,
      lastError: database.lastError,
      marketCount: markets.length,
      eventCount: Object.keys(database.events).length,
      markets: markets.slice(-200),
      events: Object.values(database.events).slice(-200)
    });
  });

  async function collectStatus(status, now, seen) {
    let cursor = "";
    let pageCount = 0;
    let received = 0;

    // Bound each run to 5 pages per status to protect the free service from long runs.
    for (let page = 0; page < 5; page++) {
      const url = new URL(api);
      url.searchParams.set("status", status);
      url.searchParams.set("limit", "1000");
      if (cursor) url.searchParams.set("cursor", cursor);

      const response = await fetch(url, {
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(25000)
      });
      if (!response.ok) throw new Error("Kalshi " + status + " markets returned HTTP " + response.status);

      const result = await response.json();
      const items = Array.isArray(result.markets) ? result.markets : [];
      received += items.length;
      pageCount++;

      for (const m of items) {
        if (!m.ticker) continue;
        seen.add(m.ticker);

        const old = database.markets[m.ticker] || {};
        const event = m.event_ticker || old.eventTicker || "";
        const title = m.title || m.subtitle || old.title || "";
        const yesAsk = m.yes_ask_dollars ?? m.yes_ask ?? null;
        const noAsk = m.no_ask_dollars ?? m.no_ask ?? null;
        const volume = m.volume_fp ?? m.volume_24h_fp ?? m.volume ?? null;
        const previousHistory = Array.isArray(old.priceHistory) ? old.priceHistory : [];
        const latest = { at: now, yesAsk, noAsk, volume };
        const last = previousHistory[previousHistory.length - 1];
        const priceHistory = last && last.yesAsk === yesAsk && last.noAsk === noAsk &&
          last.volume === volume ? previousHistory : [...previousHistory, latest].slice(-24);

        database.markets[m.ticker] = {
          ticker: m.ticker,
          eventTicker: event,
          title,
          subtitle: m.subtitle || old.subtitle || "",
          category: m.category || old.category || "",
          yesAsk,
          noAsk,
          volume,
          status: m.status || status,
          priceHistory,
          firstSeen: old.firstSeen || now,
          lastSeen: now
        };

        if (event) {
          const oldEvent = database.events[event] || {};
          database.events[event] = {
            eventTicker: event,
            title: m.event_title || oldEvent.title || "",
            marketCount: (oldEvent.marketCount || 0) + (old.ticker ? 0 : 1),
            firstSeen: oldEvent.firstSeen || now,
            lastSeen: now
          };
        }
      }

      cursor = result.cursor || "";
      if (!cursor || items.length === 0) break;
    }

    return { pageCount, received };
  }

  async function collect() {
    if (busy) return;
    busy = true;

    try {
      const now = new Date().toISOString();
      const seen = new Set();
      const open = await collectStatus("open", now, seen);
      const unopened = await collectStatus("unopened", now, seen);

      // Keep the local cache bounded; older, least-recently-seen markets go first.
      const keys = Object.keys(database.markets);
      if (keys.length > 10000) {
        keys.sort((a, b) =>
          String(database.markets[a].lastSeen).localeCompare(
            String(database.markets[b].lastSeen)
          )
        );
        for (const key of keys.slice(0, keys.length - 10000)) delete database.markets[key];
      }

      database.updatedAt = now;
      database.runs += 1;
      database.lastError = null;
      database.lastRun = {
        openPages: open.pageCount,
        openMarkets: open.received,
        unopenedPages: unopened.pageCount,
        unopenedMarkets: unopened.received,
        uniqueMarketsSeen: seen.size
      };
      save();

      console.log("[Intelligence] Updated:", database.lastRun);
    } catch (e) {
      database.lastError = e.message;
      console.error("[Intelligence] Update failed:", e.message);
      try { save(); } catch (saveError) {
        console.error("[Intelligence] Could not save error status:", saveError.message);
      }
    } finally {
      busy = false;
    }
  }

  console.log("[Intelligence] Paginated background collector started. Refresh interval: 10 minutes.");
  setTimeout(collect, 15000);
  setInterval(collect, interval);
};
