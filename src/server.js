import { startRecurringJobs } from "./jobs/recurring.js";
import "dotenv/config";
import mongoose from "mongoose";
import { createApp } from "./app.js";
import { prepareCatalogueIndexes } from "./modules/operations/catalogue.js";
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
  throw new Error("JWT_SECRET must contain at least 32 characters");
if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
try {
  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  const stopJobs = startRecurringJobs();
  await prepareCatalogueIndexes();
  const server = createApp().listen(
    Number(process.env.PORT) || 4000,
    process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1",
    () =>
      console.log(
        JSON.stringify({
          event: "listening",
          port: Number(process.env.PORT) || 4000,
        }),
      ),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      stopJobs();
      server.close(async () => {
        await mongoose.disconnect();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    });
} catch (error) {
  console.error(
    JSON.stringify({ event: "startup_failed", message: error.message }),
  );
  process.exit(1);
}
