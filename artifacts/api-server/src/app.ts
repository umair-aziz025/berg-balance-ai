import express, { type Express, type ErrorRequestHandler } from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();
app.disable("x-powered-by");
const origins = new Set(
  (
    process.env.CORS_ORIGINS ??
    (process.env.NODE_ENV === "production"
      ? process.env.DYNO
        ? "https://ai-balance-fc2cc.web.app,https://ai-balance-fc2cc.firebaseapp.com"
        : ""
      : "http://localhost:8081,http://127.0.0.1:8081")
  )
    .split(",")
    .map((o) => o.trim())
    .filter((o) => /^https?:\/\/[^/*\s]+$/.test(o)),
);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req: (req) => ({ id: req.id, method: req.method }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  }),
);
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  res.set("X-Content-Type-Options", "nosniff");
  if (req.headers.origin && !origins.has(req.headers.origin)) {
    res.status(403).json({ error: "Origin not allowed." });
    return;
  }
  next();
});
app.use(
  cors({
    origin: [...origins],
    methods: ["POST", "GET"],
    allowedHeaders: ["Authorization", "Content-Type"],
  }),
);
const limit = (max: number) =>
  rateLimit({
    windowMs: 60_000,
    limit: max,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Please wait a minute." },
  });
app.use("/api", limit(180));
app.use(
  [
    "/api/patient/link",
    "/api/patient/invite",
    "/api/clinic/request",
    "/api/admin",
  ],
  limit(20),
);
app.use(express.json({ limit: "192kb", inflate: false }));
app.use("/api", router);
const errors: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = [400, 413, 415].includes(err.status) ? err.status : 500;
  res
    .status(status)
    .json({
      error: status === 500 ? "Request failed." : "Invalid request body.",
    });
};
app.use(errors);
export default app;
