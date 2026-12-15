
const fs = require("fs");
const path = require("path");

module.exports = function startKalshiIntelligence(app) {
  // KALSHI_BACKGROUND_INTELLIGENCE
  const directory = path.join(__dirname, "data");
  const file = path.join(directory, "kalshi-intelligence.json");
  const interval = 10 * 60 * 1000;
  const api = "https://external-api.kalshi.com/trade-api/v2/markets?status=open&limit=100";

  let database = { updatedAt: null, markets: {}, events: {} };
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

  function save() {
    fs.mkdirSync(directory, { recursive: true });
    const temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(database));
    fs.renameSync(temp, file);
  }

  app.get("/api/intelligence", (req, res) => {
    const markets = Object.values(database.markets);
    res.json({
      status: busy ? "updating" : "ready",
      updatedAt: database.updatedAt,
      marketCount: markets.length,
      eventCount: Object.keys(database.events).length,
      markets: markets.slice(-200),
      events: Object.values(database.events).slice(-200)
    });
  });

  async function collect() {
    if (busy) return;
    busy = true;

    try {
      const response = await fetch(api, {
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(25000)
      });

      if (!response.ok) {
        throw new Error("Kalshi returned HTTP " + response.status);
      }

      const result = await response.json();
      const items = result.markets || [];
      const now = new Date().toISOString();

      for (const m of items) {
        if (!m.ticker) continue;

        const old = database.markets[m.ticker] || {};
        const event = m.event_ticker || old.eventTicker || "";
        const title = m.title || m.subtitle || old.title || "";

        database.markets[m.ticker] = {
          ticker: m.ticker,
          eventTicker: event,
          title,
          subtitle: m.subtitle || old.subtitle || "",
          yesAsk: m.yes_ask_dollars ?? m.yes_ask ?? old.yesAsk ?? null,
          noAsk: m.no_ask_dollars ?? m.no_ask ?? old.noAsk ?? null,
          volume: m.volume_fp ?? m.volume_24h_fp ?? old.volume ?? null,
          status: m.status || "open",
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

      // Keep the local database bounded.
      const keys = Object.keys(database.markets);
      if (keys.length > 10000) {
        keys.sort((a, b) =>
          String(database.markets[a].lastSeen).localeCompare(
            String(database.markets[b].lastSeen)
          )
        );
        for (const key of keys.slice(0, keys.length - 10000)) {
          delete database.markets[key];
        }
      }

      database.updatedAt = now;
      save();

      console.log(
        "[Intelligence] Updated:",
        items.length,
        "markets;",
        Object.keys(database.events).length,
        "events."
      );
    } catch (e) {
      console.error("[Intelligence] Update failed:", e.message);
    } finally {
      busy = false;
    }
  }

  console.log("[Intelligence] Background collector started. Refresh interval: 10 minutes.");
  setTimeout(collect, 15000);
  setInterval(collect, interval);
};
