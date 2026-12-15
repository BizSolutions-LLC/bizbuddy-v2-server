// app.js

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const morganMiddleware = require("@middlewares/morganMiddleware");
const { requestLogger } = require("@middlewares/requestLogger");
const cookieParser = require("cookie-parser");

const app = express();

// Render runs the API behind one proxy hop. Trust exactly that hop so req.ip is
// the real client (rate limiters key on it) and X-Forwarded-For can't be
// spoofed by clients. Without this every user shares the proxy's IP.
app.set("trust proxy", 1);

// Security headers
app.use(helmet());

// Rate limiters
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many requests, please try again later." },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many login attempts, please try again in 15 minutes." },
});

// /login only counts failed attempts, so staff sharing one office IP aren't
// blocked by each other's successful sign-ins (BB-110: also caps B. Buddy PIN guessing).
const loginFailureLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many failed sign-in attempts, please try again in 15 minutes." },
});

app.use("/api", globalLimiter);
app.use("/api/account/sign-in", authLimiter);
app.use("/api/account/login", loginFailureLimiter);
app.use("/api/account/sign-up", authLimiter);
app.use("/api/system-admin/auth/login", authLimiter);
app.use("/api/system-admin/auth/2fa", authLimiter);

app.use(
  cors({
    origin: ["http://localhost:19006", "https://mybizbuddy.co", "http://localhost:3000", "http://localhost:3001", "https://staging.mybizbuddy.co"],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
    exposedHeaders: ['Content-Disposition'],
    // BB-121: browsers may reuse a preflight answer for 2 hours (Chrome's cap) instead
    // of re-asking every 5 s — one round trip less per request. Caching only; the
    // allowed origins, methods and headers above are unchanged and every real
    // response still carries its own Access-Control-Allow-Origin check.
    maxAge: 7200,
  })
);

app.use(cookieParser());

app.use(morganMiddleware);
app.use(requestLogger);

app.use((req, res, next) => {
  if (req.originalUrl.startsWith("/api/payments/stripe-webhook")) {
    next();
  } else if (req.originalUrl.startsWith("/api/public/contact")) {
    // BB-145: public contact form, small bodies only. A body that is too big
    // or isn't JSON gets the form's own error shape (fixed text, no echo).
    express.json({ limit: "16kb" })(req, res, (err) => {
      if (!err) return next();
      const tooBig = err.type === "entity.too.large";
      return res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Please check the highlighted fields.",
        fields: tooBig ? { message: "Keep your message under 5,000 characters." } : {},
      });
    });
  } else if (
    req.originalUrl.startsWith("/api/task-report-forms/me/punch/") ||
    req.originalUrl.startsWith("/api/timelogs/time-out")
  ) {
    // BB-158: questionnaire answers can carry drawn signatures (base64 images,
    // ≤ 200 KB each after decoding), more than the 100 KB default.
    express.json({ limit: "2mb" })(req, res, next);
  } else if (req.originalUrl === "/api/feedback" || req.originalUrl.startsWith("/api/feedback?")) {
    // BB-112: Send Feedback can carry an optional screenshot (data URL, ≤ 3 MB decoded).
    express.json({ limit: "5mb" })(req, res, next);
  } else if (req.originalUrl.startsWith("/api/schedule-import/confirm")) {
    // BB-103: the confirm body carries every preview item back (up to a few MB).
    express.json({ limit: "5mb" })(req, res, next);
  } else {
    express.json()(req, res, next);
  }
});

module.exports = app;
