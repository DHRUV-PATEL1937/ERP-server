import {
  invoice,
  pay,
  createDocument,
  transition,
} from "../src/modules/documents/service.js";
import {
  Category,
  Offer,
  BuyingWindow,
  Harvest,
  PricingRule,
  Recurring,
  Employee,
  PayRate,
  Article,
} from "../src/models/operations.js";
import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import {
  Organization,
  User,
  Product,
  Contact,
  Document,
  Activity,
  Expense,
} from "../src/models/index.js";
if (process.env.NODE_ENV === "production")
  throw new Error("Development seed is disabled in production");
if (
  !process.env.BOOTSTRAP_EMAIL ||
  !process.env.BOOTSTRAP_PASSWORD ||
  process.env.BOOTSTRAP_PASSWORD.length < 12
)
  throw new Error(
    "Set BOOTSTRAP_EMAIL and a BOOTSTRAP_PASSWORD of at least 12 characters",
  );
await mongoose.connect(process.env.MONGODB_URI);
try {
  if (await User.exists({ email: process.env.BOOTSTRAP_EMAIL.toLowerCase() }))
    throw new Error("Bootstrap account already exists; no changes made");
  const org = await Organization.create({ name: "Harvest Farmers Market" });
  await User.create({
    organization: org._id,
    name: "Administrator",
    email: process.env.BOOTSTRAP_EMAIL.toLowerCase(),
    passwordHash: await bcrypt.hash(process.env.BOOTSTRAP_PASSWORD, 12),
    role: "admin",
  });
  const products = await Product.create(
    [
      ["Heirloom tomatoes", "VEG-001", "Vegetables", 8500, 4800],
      ["Baby spinach", "VEG-002", "Leafy greens", 6000, 3200],
      ["Alphonso mangoes", "FRT-001", "Fruits", 18000, 11000],
      ["Fresh basil", "HRB-001", "Herbs", 4500, 2200],
      ["Organic carrots", "VEG-003", "Vegetables", 7000, 3800],
      ["Avocados", "FRT-002", "Fruits", 12000, 7500],
    ].map(([name, sku, category, price, cost]) => ({
      organization: org._id,
      name,
      sku,
      category,
      price,
      cost,
    })),
  );
  const contacts = await Contact.create(
    [
      ["The Green Table", "customer"],
      ["Olive & Earth", "customer"],
      ["Sunday Kitchen", "customer"],
      ["Sahyadri Organics", "supplier"],
      ["Valley Fresh Farms", "supplier"],
    ].map(([name, kind], index) => ({
      organization: org._id,
      name,
      kind,
      email: kind === "customer" && index < 2 ? `customer${index + 1}@harvest.test` : "",
      portalEnabled: kind === "customer" && index < 2,
      address: "Pune, Maharashtra",
    })),
  );
  contacts[0].portalPasswordHash = await bcrypt.hash("Customer-One-2026!", 12);
  contacts[1].portalPasswordHash = await bcrypt.hash("Customer-Two-2026!", 12);
  await contacts[0].save();
  await contacts[1].save();
  const sampleOrders = await Document.create(
    [0, 1, 2].map((i) => ({
      organization: org._id,
      kind: "order",
      number: `ORD-DEMO-00${i + 1}`,
      contact: contacts[i]._id,
      contactName: contacts[i].name,
      lines: [
        {
          product: products[i]._id,
          name: products[i].name,
          unit: "kg",
          quantity: 5,
          price: products[i].price,
        },
      ],
      total: products[i].price * 5,
      status: i === 0 ? "draft" : "confirmed",
      date: new Date(),
      deliveryDate: new Date(),
    })),
  );
  const context = {
    tenant: org._id,
    user: { name: "Development seed" },
    get: () => `seed:${org._id}:purchase`,
    params: {},
    body: {},
  };
  context.body = {
    contact: String(contacts[3]._id),
    lines: [{ product: String(products[0]._id), quantity: 20 }],
    notes: "Sample supplier procurement",
  };
  const samplePurchase = await createDocument(context, "purchase");
  context.params = { id: String(samplePurchase._id) };
  context.body = { action: "confirmed" };
  await transition(context);
  context.params = { id: String(sampleOrders[1]._id) };
  const sampleInvoice = await invoice(context);
  context.params = { id: String(sampleInvoice._id) };
  context.get = () => `seed:${org._id}:payment`;
  context.body = { amount: Math.min(10000, sampleInvoice.total) };
  await pay(context);
  await Expense.create({
    organization: org._id,
    name: "Sample delivery packaging",
    amount: 2500,
    date: new Date(),
    category: "Packaging",
  });
  await Category.create(
    ["Vegetables", "Leafy greens", "Fruits", "Herbs"].map((name) => ({
      organization: org._id,
      name,
    })),
  );
  await Offer.create(
    products.map((product, i) => ({
      organization: org._id,
      product: product._id,
      supplier: contacts[3 + (i % 2)]._id,
      price: product.cost,
      packQuantity: 1,
      minimumQuantity: 1,
      preferred: true,
    })),
  );
  const day = new Date().toISOString().slice(0, 10);
  const end = new Date(day + "T23:59:59.999Z");
  await BuyingWindow.create({
    organization: org._id,
    name: "Current delivery window",
    start: new Date(day),
    end,
  });
  await Harvest.create({
    organization: org._id,
    name: "Field harvest draft",
    product: products[1]._id,
    date: new Date(day),
    quantity: 8,
    cost: products[1].cost,
    origin: "Local farm",
  });
  await PricingRule.create({
    organization: org._id,
    product: products[0]._id,
    start: new Date(day),
    end,
    price: products[0].price,
  });
  await Recurring.create({
    organization: org._id,
    name: "Weekly Green Table",
    customer: contacts[0]._id,
    frequency: "weekly",
    nextDate: new Date(Date.now() + 7 * 86400000),
    lines: [{ product: products[0]._id, quantity: 5 }],
  });
  const employee = await Employee.create({
    organization: org._id,
    name: "Sample operations employee",
    jobTitle: "Produce operations",
  });
  await PayRate.create({
    organization: org._id,
    employee: employee._id,
    start: new Date(day),
    hourlyRate: 25000,
  });
  await Article.create({
    organization: org._id,
    name: "Daily packing checklist",
    category: "Operations",
    body: "Review confirmed delivery demand. Check batches and dates. Receive supplier deliveries before fulfilling orders. Confirm quantities and record any losses explicitly.",
  });
  await Activity.create({
    organization: org._id,
    actor: "System",
    message: "Development organization and catalogue created",
  });
  console.log(
    "Development seed created. Stock begins at zero; receive a purchase order to add stock.",
  );
} finally {
  await mongoose.disconnect();
}
