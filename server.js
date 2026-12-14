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
const PORT = 3001;

app.set("trust proxy", 1);
app.use(helmet());
app.use(express.json({ limit: "10kb" }));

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

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Backend running on port ${PORT}`);
});
