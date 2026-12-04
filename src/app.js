import images from "./modules/operations/images.js";
import records from "./modules/operations/records.js";
import operations from "./modules/operations/routes.js";
import catalogue from "./modules/operations/catalogue.js";
import deliveries from "./modules/operations/deliveries.js";
import billing from "./modules/operations/billing.js";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import pino from "pino-http";
import mongoose from "mongoose";
import auth from "./modules/auth/routes.js";
import resources from "./modules/resources/routes.js";
import { authenticate } from "./middleware/auth.js";
import customer, { customerAdmin } from "./modules/customer/routes.js";
import publicRoutes, { submissionsAdmin } from "./modules/customer/public.js";
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) =>
        cb(
          null,
          !origin ||
            (process.env.CORS_ORIGINS || "").split(",").includes(origin),
        ),
    }),
  );
  app.use(express.json({ limit: "128kb" }));
  app.use(
    pino({
      enabled: process.env.NODE_ENV !== "test",
      redact: ["req.headers.authorization", "req.body.password"],
    }),
  );
  app.use(rateLimit({ windowMs: 60000, limit: 300 }));
  app.get("/api/v1/health", (req, res) =>
    res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({
      data: {
        status: mongoose.connection.readyState === 1 ? "ok" : "unavailable",
      },
    }),
  );
  app.use("/api/v1/auth", auth);
  app.use("/api/v1/customer", customer);
  app.use("/api/v1/public", publicRoutes);
  app.use("/api/v1/submissions", submissionsAdmin);
  app.use("/api/v1/customers", customerAdmin);
  app.use("/api/v1", authenticate, deliveries, billing, catalogue, images, records, operations, resources);
  app.use((req, res) =>
    res.status(404).json({ error: { message: "Endpoint not found" } }),
  );
  app.use((err, req, res, _next) => {
    let status = err.status || 500;
    let message = status === 500 ? "An unexpected error occurred" : err.message;
    if (err.name === "ZodError") {
      status = 400;
      message = err.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
    }
    if (
      ["ValidationError", "CastError", "StrictModeError"].includes(err.name)
    ) {
      status = 400;
      message = "Invalid record data";
    }
    if (err.code === 11000) {
      status = 409;
      message = "This record or request already exists";
    }
    if (status === 500) req.log?.error({ err }, "Request failed");
    res.status(status).json({ error: { message } });
  });
  return app;
}
