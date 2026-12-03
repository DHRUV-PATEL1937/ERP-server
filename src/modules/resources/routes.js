import { editDocument } from "../documents/edit.js";
import { Router } from "express";
import { z } from "zod";
import {
  Product,
  Contact,
  Document,
  Movement,
  Expense,
  Activity,
  Organization,
  User,
  Payment,
} from "../../models/index.js";
import {
  Offer,
  Batch,
  Harvest,
  PricingRule,
  Ledger,
  PayRate,
  Timesheet,
} from "../../models/operations.js";
import { writeAccess } from "../../middleware/auth.js";
import {
  validate,
  product,
  contact,
  document,
  expense,
} from "../../validators/index.js";
import { assert } from "../../utils/errors.js";
import {
  createDocument,
  transition,
  receive,
  invoice,
  pay,
  completeReceipt,
} from "../documents/service.js";
const router = Router();
const output = (res, data) => res.json({ data });
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pageOptions = (req) => ({
  page: Math.max(1, Math.min(100000, Number.parseInt(req.query.page) || 1)),
  limit: Math.max(1, Math.min(100, Number.parseInt(req.query.limit) || 20)),
});
async function list(req, res, model, extra = {}) {
  const { page, limit } = pageOptions(req);
  const filter = { organization: req.tenant, ...extra };
  if (req.query.q) {
    const q = escape(String(req.query.q).slice(0, 100));
    filter.$or = [
      { name: { $regex: q, $options: "i" } },
      { number: { $regex: q, $options: "i" } },
      { contactName: { $regex: q, $options: "i" } },
      { sku: { $regex: q, $options: "i" } },
    ];
  }
  if (req.query.status) filter.status = String(req.query.status).slice(0, 40);
  if (req.query.contact)
    filter.contact = z
      .string()
      .regex(/^[a-f0-9]{24}$/i)
      .parse(req.query.contact);
  if (req.query.category && model === Product)
    filter.category = z.string().max(100).parse(req.query.category);
  if (req.query.lowStock === "true" && model === Product)
    filter.$expr = { $lte: ["$stock", "$reorderLevel"] };
  const sortFields = [
    "createdAt",
    "name",
    "sku",
    "date",
    "number",
    "contactName",
    "total",
    "stock",
    "price",
    "status",
    "category",
    "unit",
    "paid",
    "reorderLevel",
    "amount",
  ];
  const sortField = sortFields.includes(req.query.sort)
    ? req.query.sort
    : "createdAt";
  const direction = req.query.direction === "asc" ? 1 : -1;
  const [data, total] = await Promise.all([
    model
      .find(filter)
      .sort({ [sortField]: direction, _id: direction })
      .skip((page - 1) * limit)
      .limit(limit),
    model.countDocuments(filter),
  ]);
  res.json({
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) },
  });
}
for (const [path, model, schema, extra] of [
  ["products", Product, product, {}],
  ["customers", Contact, contact, { kind: "customer" }],
  ["suppliers", Contact, contact, { kind: "supplier" }],
  ["expenses", Expense, expense, {}],
]) {
  router.get(`/${path}`, (req, res) =>
    list(req, res, model, { ...extra, archived: false }),
  );
  router.post(`/${path}`, writeAccess, validate(schema), async (req, res) =>
    res.status(201).json({
      data: await model.create({
        ...req.body,
        ...extra,
        organization: req.tenant,
        ...(model === Product || model === Expense
          ? { currency: (await Organization.findById(req.tenant)).currency }
          : {}),
      }),
    }),
  );
  router.patch(
    `/${path}/:id`,
    writeAccess,
    validate(schema.partial()),
    async (req, res) => {
      const data = await model.findOneAndUpdate(
        { _id: req.params.id, organization: req.tenant, ...extra },
        { $set: req.body },
        { new: true, runValidators: true },
      );
      assert(data, 404, "Record not found");
      output(res, data);
    },
  );
  router.delete(`/${path}/:id`, writeAccess, async (req, res) => {
    const data = await model.findOneAndUpdate(
      { _id: req.params.id, organization: req.tenant, ...extra },
      { $set: { archived: true } },
      { new: true },
    );
    assert(data, 404, "Record not found");
    output(res, data);
  });
}
for (const [path, kind] of [
  ["orders", "order"],
  ["purchase-orders", "purchase"],
  ["invoices", "invoice"],
  ["vendor-invoices", "vendor-invoice"],
  ["quotes", "quote"],
]) {
  router.get(`/${path}`, (req, res) => list(req, res, Document, { kind }));
  router.post(`/${path}`, writeAccess, validate(document), async (req, res) =>
    res.status(201).json({ data: await createDocument(req, kind) }),
  );
}
router.patch(
  "/documents/:id",
  writeAccess,
  validate(document.extend({ expectedUpdatedAt: z.string().datetime() })),
  async (req, res) => output(res, await editDocument(req)),
);
router.get("/documents/:id", async (req, res) => {
  const doc = await Document.findOne({
    _id: req.params.id,
    organization: req.tenant,
  });
  assert(doc, 404, "Record not found");
  const [payments, movements] = await Promise.all([
    Payment.find({ organization: req.tenant, invoice: doc._id }),
    Movement.find({ organization: req.tenant, source: doc._id }),
  ]);
  const source = doc.source ? await Document.findOne({_id:doc.source,organization:req.tenant}).select("number") : null;
  output(res, { ...doc.toObject(), sourceNumber: source?.number, payments, movements });
});
router.post("/documents/:id/transition", writeAccess, async (req, res) =>
  output(res, await transition(req)),
);
router.post("/documents/:id/receive", writeAccess, async (req, res) =>
  output(res, await receive(req)),
);
router.post("/documents/:id/complete-receipt", writeAccess, async (req, res) =>
  output(res, await completeReceipt(req)),
);
router.post("/documents/:id/invoice", writeAccess, async (req, res) =>
  output(res, await invoice(req)),
);
router.post("/documents/:id/pay", writeAccess, async (req, res) =>
  output(res, await pay(req)),
);
router.get("/inventory", async (req, res) =>
  list(req, res, Product, { archived: false }),
);
router.get("/movements", async (req, res) => list(req, res, Movement));
router.get("/activity", async (req, res) => list(req, res, Activity));
router.get("/orders-demand", async (req, res) => {
  const filter = {};
  if (req.query.start || req.query.end) {
    filter.deliveryDate = {};
    if (req.query.start)
      filter.deliveryDate.$gte = new Date(
        z.string().date().parse(req.query.start) + "T00:00:00.000Z",
      );
    if (req.query.end)
      filter.deliveryDate.$lte = new Date(
        z.string().date().parse(req.query.end) + "T23:59:59.999Z",
      );
  }
  const orders = await Document.find({
    ...filter,
    organization: req.tenant,
    kind: "order",
    status: { $in: ["draft", "confirmed"] },
  });
  const groups = new Map();
  for (const order of orders)
    for (const l of order.lines) {
      const key = `${l.product}:${l.unit}`;
      const row = groups.get(key) || {
        product: l.product,
        name: l.name,
        unit: l.unit,
        confirmed: 0,
        draft: 0,
        orders: [],
      };
      row[order.status === "confirmed" ? "confirmed" : "draft"] += l.quantity;
      row.orders.push({ id: order._id, number: order.number });
      groups.set(key, row);
    }
  output(res, [...groups.values()]);
});
router.get("/dashboard", async (req, res) => {
  const [orders, products, documents, expenses, activity] = await Promise.all([
    Document.find({ organization: req.tenant, kind: "order" }),
    Product.find({ organization: req.tenant, archived: false }),
    Document.find({
      organization: req.tenant,
      kind: { $in: ["invoice", "vendor-invoice", "purchase"] },
    }),
    Expense.find({ organization: req.tenant, archived: false }),
    Activity.find({ organization: req.tenant })
      .sort({ createdAt: -1 })
      .limit(8),
  ]);
  const invoices = documents.filter(
    (d) => d.kind === "invoice" && d.status !== "draft",
  );
  const vendors = documents.filter(
    (d) => d.kind === "vendor-invoice" && d.status !== "draft",
  );
  const revenue = invoices.reduce((s, d) => s + d.total, 0);
  const costs = vendors.reduce((s, d) => s + d.total, 0);
  const expenseTotal = expenses.reduce((s, e) => s + e.amount, 0);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - 6 + i);
    const key = date.toISOString().slice(0, 10);
    return {
      date: key,
      sales: invoices
        .filter((d) => d.date.toISOString().slice(0, 10) === key)
        .reduce((s, d) => s + d.total, 0),
    };
  });
  output(res, {
    orders: orders.length,
    awaiting: orders.filter((d) => d.status === "draft").length,
    fulfillment: orders.filter((d) => d.status === "confirmed").length,
    purchases: documents.filter(
      (d) =>
        d.kind === "purchase" && ["confirmed", "partial"].includes(d.status),
    ).length,
    revenue,
    receivable: invoices.reduce((s, d) => s + d.total - d.paid, 0),
    payable: vendors.reduce((s, d) => s + d.total - d.paid, 0),
    expenses: expenseTotal,
    purchaseCosts: costs,
    operatingSurplus: revenue - costs - expenseTotal,
    lowStock: products.filter((p) => p.stock <= p.reorderLevel),
    days,
    activity,
    recentOrders: orders.sort((a, b) => b.createdAt - a.createdAt).slice(0, 5),
  });
});
router.get("/search", async (req, res) => {
  const q = escape(String(req.query.q || "").slice(0, 100));
  if (q.length < 2) return output(res, []);
  const pattern = { $regex: q, $options: "i" };
  const [products, contacts, documents] = await Promise.all([
    Product.find({
      organization: req.tenant,
      archived: false,
      name: pattern,
    }).limit(6),
    Contact.find({
      organization: req.tenant,
      archived: false,
      name: pattern,
    }).limit(6),
    Document.find({
      organization: req.tenant,
      $or: [{ number: pattern }, { contactName: pattern }],
    }).limit(6),
  ]);
  output(res, [
    ...products.map((x) => ({
      id: x._id,
      label: x.name,
      path: `/records/products/${x._id}`,
    })),
    ...contacts.map((x) => ({
      id: x._id,
      label: x.name,
      path: `/records/${x.kind === "supplier" ? "suppliers" : "customers"}/${x._id}`,
    })),
    ...documents.map((x) => ({
      id: x._id,
      label: x.number,
      path: `/documents/${x._id}`,
    })),
  ]);
});
router.get("/settings", async (req, res) =>
  output(res, await Organization.findById(req.tenant)),
);
router.patch("/settings", writeAccess, async (req, res) => {
  assert(req.user.role === "admin", 403, "Administrator access required");
  const data = z
    .object({
      name: z.string().trim().min(1).max(100),
      currency: z.enum(["INR", "USD", "AUD", "GBP", "EUR"]),
      locale: z.enum(["en-IN", "en-US", "en-AU", "en-GB"]),
      timezone: z.enum([
        "Asia/Kolkata",
        "UTC",
        "Australia/Sydney",
        "Europe/London",
      ]),
      legalName: z.string().trim().max(200).optional(),
      abn: z.string().trim().max(40).optional(),
      address: z.string().trim().max(1000).optional(),
      phone: z.string().trim().max(40).optional(),
      email: z.union([z.string().email(), z.literal("")]).optional(),
      documentTerms: z.string().max(4000).optional(),
    })
    .strict()
    .parse(req.body);
  const current = await Organization.findById(req.tenant);
  if (data.currency !== current.currency) {
    const models = [
      Product,
      Document,
      Payment,
      Expense,
      Movement,
      Offer,
      Batch,
      Harvest,
      PricingRule,
      Ledger,
      PayRate,
      Timesheet,
    ];
    for (const model of models)
      await model.updateMany(
        { organization: req.tenant, currency: { $exists: false } },
        { $set: { currency: current.currency } },
      );
  }
  output(res, await Organization.findByIdAndUpdate(req.tenant, { $set: data }, { new: true, runValidators: true }));
});
router.get("/users", async (req, res) => {
  assert(req.user.role === "admin", 403, "Administrator access required");
  output(
    res,
    await User.find({ organization: req.tenant }).select(
      "name email role active",
    ),
  );
});
router.post("/users", writeAccess, async (req, res) => {
  assert(req.user.role === "admin", 403, "Administrator access required");
  const data = z
    .object({
      name: z.string().min(1).max(100),
      email: z.string().email(),
      password: z.string().min(12).max(100),
      role: z.enum(["admin", "manager", "viewer"]),
    })
    .strict()
    .parse(req.body);
  const bcrypt = await import("bcryptjs");
  const user = await User.create({
    name: data.name,
    email: data.email.toLowerCase(),
    role: data.role,
    organization: req.tenant,
    passwordHash: await bcrypt.default.hash(data.password, 12),
  });
  output(res, { name: user.name, email: user.email, role: user.role });
});
export default router;
