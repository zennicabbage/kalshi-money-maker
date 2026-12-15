require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");

if (!process.env.SESSION_SECRET || !process.env.PIN_HASH) {
  throw new Error("Missing authentication settings in .env");
}

const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], baseUri: ["'self'"],
      fontSrc: ["'self'", "https:", "data:"], imgSrc: ["'self'", "data:", "https:"],
      scriptSrc: ["'self'", "'unsafe-inline'"], styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'", "https://external-api.kalshi.com", "https://api.elections.kalshi.com"],
      objectSrc: ["'none'"], frameAncestors: ["'none'"],
      upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null
    }
  }
}));
app.use(express.json({ limit: "100kb" }));

app.use(session({
  name: "kalshi.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: 30 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

function requireLogin(req, res, next) {
  if (!req.session.authenticated) {
    return res.status(401).json({ error: "Login required" });
  }
  next();
}

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", message: "Backend is running" });
});

app.get("/api/auth/status", (req, res) => {
  res.json({ authenticated: Boolean(req.session.authenticated) });
});

app.post("/api/auth/login", loginLimiter, async (req, res) => {
  const pin = String(req.body.pin || "");

  if (!/^\d{6,12}$/.test(pin)) {
    return res.status(401).json({ error: "Incorrect PIN" });
  }

  const valid = await bcrypt.compare(pin, process.env.PIN_HASH);

  if (!valid) {
    return res.status(401).json({ error: "Incorrect PIN" });
  }

  req.session.regenerate(error => {
    if (error) return res.status(500).json({ error: "Session error" });

    req.session.authenticated = true;
    req.session.save(error => {
      if (error) return res.status(500).json({ error: "Session error" });
      res.json({ success: true });
    });
  });
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("kalshi.sid");
    res.json({ success: true });
  });
});

app.get("/api/private/dashboard", requireLogin, (req, res) => {
  res.json({
    protected: true,
    message: "Private dashboard access granted"
  });
});


app.get("/api/markets", async (req, res) => {
  try {
    const requested = Number(req.query.limit || 25);
    const limit = Number.isFinite(requested)
      ? Math.min(100, Math.max(1, Math.floor(requested)))
      : 25;

    const url = new URL(
      "https://external-api.kalshi.com/trade-api/v2/markets"
    );
    url.searchParams.set("status", "open");
    url.searchParams.set("limit", String(limit));

    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      return res.status(502).json({
        error: "Kalshi market data unavailable",
        upstreamStatus: response.status
      });
    }

    const data = await response.json();

    res.set("Cache-Control", "no-store");
    res.json({
      source: "Kalshi public API",
      retrievedAt: new Date().toISOString(),
      count: (data.markets || []).length,
      markets: data.markets || [],
      cursor: data.cursor || null
    });
  } catch (error) {
    res.status(503).json({
      error: "Could not retrieve Kalshi market data"
    });
  }
});


// Public Kalshi order book - read only
app.get("/api/orderbook/:ticker", async (req, res) => {
  const ticker = String(req.params.ticker || "");
  const depth = Math.min(100, Math.max(1, Number(req.query.depth) || 10));

  if (!/^[A-Za-z0-9_-]+$/.test(ticker)) {
    return res.status(400).json({ error: "Invalid market ticker" });
  }

  try {
    const url =
      "https://external-api.kalshi.com/trade-api/v2/markets/" +
      encodeURIComponent(ticker) +
      "/orderbook?depth=" + depth;

    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000)
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: "Kalshi order book request failed",
        details: data
      });
    }

    return res.json({
      source: "Kalshi public API",
      ticker,
      retrievedAt: new Date().toISOString(),
      orderbook: data.orderbook_fp || data.orderbook || {}
    });
  } catch (error) {
    return res.status(502).json({
      error: "Could not retrieve order book",
      details: error.message
    });
  }
});


app.get("/api/events", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 100, 100);
    const params = new URLSearchParams({
      status: "open",
      with_nested_markets: "true",
      limit: String(limit)
    });
    if (req.query.cursor) params.set("cursor", req.query.cursor);
    const response = await fetch(
      "https://api.elections.kalshi.com/trade-api/v2/events?" + params
    );
    if (!response.ok) {
      return res.status(response.status).json({ error: "Kalshi events request failed" });
    }
    const data = await response.json();
    res.json({
      events: data.events || [],
      cursor: data.cursor || null,
      retrievedAt: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


app.get("/api/sports-markets", async (req, res) => {
  try {
    const all = new Map();
    for (const status of ["open", "unopened"]) {
      let cursor = "";
      for (let page = 0; page < 10; page++) {
        const params = new URLSearchParams({
          status,
          limit: "1000"
        });
        if (cursor) params.set("cursor", cursor);
        const url = "https://api.elections.kalshi.com/trade-api/v2/markets?" + params;
        const response = await fetch(url);
        if (!response.ok) throw new Error("Kalshi markets returned HTTP " + response.status);
        const data = await response.json();
        for (const market of data.markets || []) {
          if (market.ticker) all.set(market.ticker, market);
        }
        cursor = data.cursor || "";
        if (!cursor) break;
      }
    }
    const markets = [...all.values()];
    res.json({
      source: "Kalshi public markets API",
      count: markets.length,
      markets,
      retrievedAt: new Date().toISOString()
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});


app.get("/api/market/:ticker", async (req, res) => {
  try {
    const ticker = encodeURIComponent(req.params.ticker);
    const response = await fetch(
      `https://external-api.kalshi.com/trade-api/v2/markets/${ticker}`
    );
    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.message || "Kalshi market lookup failed"
      });
    }

    res.json({
      source: "Kalshi public markets API",
      market: data.market
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


app.get("/api/event/:ticker", async (req, res) => {
  try {
    const ticker = encodeURIComponent(req.params.ticker);
    const response = await fetch(
      `https://external-api.kalshi.com/trade-api/v2/events/${ticker}`
    );
    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.message || "Event lookup failed"
      });
    }

    res.json({ event: data.event });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


// Serve the production-built phone-friendly app.
const path = require("path");
const publicDir = path.join(__dirname, "dist");
app.use(express.static(publicDir, { index: false }));
app.get("/", (req, res) => res.sendFile(path.join(publicDir, "home.html")));
app.get("/healthz", (req, res) => res.json({ status: "ok" }));

// KALSHI_BACKGROUND_INTELLIGENCE
require("./background-intelligence.cjs")(app);
require("./sports-analysis.cjs")(app);

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Backend running on port ${PORT}`);
});
