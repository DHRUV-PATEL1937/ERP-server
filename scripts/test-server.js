// Local, ephemeral test harness. Never use this as a production start command.
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import {
  Organization,
  User,
  Product,
  Contact,
  Document,
  Movement,
  Payment,
  Activity,
} from "../src/models/index.js";
import { createApp } from "../src/app.js";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ephemeral-e2e-secret-not-for-production-12345";
process.env.CORS_ORIGINS = "http://127.0.0.1:5173";
const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(db.getUri());
const org = await Organization.create({ name: "Harvest Test Market" });
await User.create({
  organization: org._id,
  name: "Test Administrator",
  email: "e2e@harvest.test",
  passwordHash: await bcrypt.hash("Test-Only-Password-123", 4),
  role: "admin",
});
const product = await Product.create({
  organization: org._id,
  name: "Heirloom tomatoes",
  sku: "TOM-001",
  price: 8500,
  cost: 4800,
  unit: "kg",
});
const contacts = await Contact.create([
  { organization: org._id, name: "The Green Table", kind: "customer" },
  { organization: org._id, name: "Valley Fresh Farms", kind: "supplier" },
]);
await Document.create(
  [0, 1, 2].map((i) => ({
    organization: org._id,
    kind: "order",
    number: `ORD-TEST-00${i + 1}`,
    contact: contacts[0]._id,
    contactName: contacts[0].name,
    lines: [
      {
        product: product._id,
        name: product.name,
        unit: "kg",
        quantity: i + 1,
        price: product.price,
      },
    ],
    total: product.price * (i + 1),
    status: i === 0 ? "draft" : "confirmed",
    date: new Date(),
  })),
);
await Activity.create({
  organization: org._id,
  actor: "System",
  message: "Test organization and catalogue created",
});
for (const model of [Product, Document, Movement, Payment, Activity])
  await model.init();
const server = createApp().listen(4000, "127.0.0.1");
for (const sig of ["SIGTERM", "SIGINT"])
  process.on(sig, async () => {
    server.close();
    await mongoose.disconnect();
    await db.stop();
    process.exit(0);
  });
