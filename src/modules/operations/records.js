import { Router } from "express";
import { z } from "zod";
import {
  Product,
  Contact,
  Document,
  Movement,
  Expense,
} from "../../models/index.js";
import { Batch, Offer, Employee, Category, SupplierDesk } from "../../models/operations.js";
import { assert } from "../../utils/errors.js";
import { writeAccess } from "../../middleware/auth.js";
import { locked } from "./service.js";
import { activity } from "../documents/service.js";
const router = Router();
const models = {
  products: Product,
  customers: Contact,
  suppliers: Contact,
  expenses: Expense,
};
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
router.get("/lookups", async (req, res) => {
  const lookup = {
    ...models,
    employees: Employee,
    categories: Category,
    invoices: Document,
    "supplier-desks":SupplierDesk,
  };
  const model = lookup[req.query.resource];
  assert(model, 400, "Unknown lookup");
  if (req.query.resource === "employees")
    assert(req.user.role === "admin", 403, "Administrator access required");
  const filter = { organization: req.tenant, archived: { $ne: true } };
  if (req.query.resource === "customers") filter.kind = "customer";
  if (req.query.resource === "suppliers") filter.kind = "supplier";
  if (req.query.resource === "invoices") {
    filter.kind = "invoice";
    filter.status = { $nin: ["draft", "cancelled"] };
  }
  if (req.query.id)
    filter._id = z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .parse(req.query.id);
  if (req.query.q) {
    const q = escaped(String(req.query.q).slice(0, 100));
    filter.$or = [
      { name: { $regex: q, $options: "i" } },
      { number: { $regex: q, $options: "i" } },
      { sku: { $regex: q, $options: "i" } },
    ];
  }
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
  const [rows, total] = await Promise.all([
    model
      .find(filter)
      .sort({ name: 1, number: 1, _id: 1 })
      .skip((page - 1) * 20)
      .limit(20),
    model.countDocuments(filter),
  ]);
  res.json({
    data: rows.map((r) => ({
      id: r._id,
      label: r.name || `${r.number} Â· ${r.contactName}`,
      unit: r.unit,
      price: r.price,
      cost: r.cost,
      unitOptions:r.sellingUnits?.filter(u=>u.sellable!==false),
    })),
    meta: { page, total, pages: Math.ceil(total / 20) },
  });
});
router.get("/records/:resource/:id", async (req, res) => {
  const resource = req.params.resource;
  const model = models[resource];
  assert(model, 404, "Unknown record type");
  const extra =
    resource === "customers"
      ? { kind: "customer" }
      : resource === "suppliers"
        ? { kind: "supplier" }
        : {};
  const record = await model.findOne({
    _id: req.params.id,
    organization: req.tenant,
    ...extra,
  });
  assert(record, 404, "Record not found");
  const data = { record };
  if (resource === "products") {
    data.documents = await Document.find({
      organization: req.tenant,
      "lines.product": record._id,
    })
      .sort({ createdAt: -1 })
      .limit(50);
    data.movements = await Movement.find({
      organization: req.tenant,
      product: record._id,
    })
      .sort({ createdAt: -1 })
      .limit(50);
    data.batches = await Batch.find({
      organization: req.tenant,
      product: record._id,
      remaining: { $gt: 0 },
    }).sort({ receivedAt: 1 });
    data.offers = await Offer.find({
      organization: req.tenant,
      product: record._id,
      archived: false,
    });
    const suppliers = await Contact.find({
      organization: req.tenant,
      _id: { $in: data.offers.map((o) => o.supplier) },
    });
    data.offers = data.offers.map((o) => ({
      ...o.toObject(),
      supplierName:
        suppliers.find((s) => String(s._id) === String(o.supplier))?.name ||
        "Archived supplier",
    }));
  } else if (resource === "customers" || resource === "suppliers") {
    data.documents = await Document.find({
      organization: req.tenant,
      contact: record._id,
    })
      .sort({ createdAt: -1 })
      .limit(100);
    const invoices = await Document.find({
      organization: req.tenant,
      contact: record._id,
      kind: resource === "suppliers" ? "vendor-invoice" : "invoice",
      status: { $nin: ["draft", "cancelled"] },
    });
    data.outstanding = invoices.reduce((s, i) => s + i.total - i.paid, 0);
    data.offers =
      resource === "suppliers"
        ? await Offer.find({
            organization: req.tenant,
            supplier: record._id,
            archived: false,
          })
        : [];
  }
  res.json({ data });
});
router.get("/stock-movements", async (req, res) => {
  const filter = { organization: req.tenant };
  if (req.query.product)
    filter.product = z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .parse(req.query.product);
  if (req.query.q)
    filter.reason = {
      $regex: escaped(String(req.query.q).slice(0, 100)),
      $options: "i",
    };
  const page = Math.max(1, parseInt(req.query.page) || 1),
    limit = 20;
  const [rows, total] = await Promise.all([
    Movement.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Movement.countDocuments(filter),
  ]);
  const products = await Product.find({
    organization: req.tenant,
    _id: { $in: rows.map((r) => r.product) },
  });
  res.json({
    data: rows.map((r) => ({
      ...r.toObject(),
      productName:
        products.find((p) => String(p._id) === String(r.product))?.name ||
        "Archived product",
    })),
    meta: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});
router.post("/bulk/archive", writeAccess, async (req, res) => {
  const body = z
    .object({
      resource: z.enum(["products", "customers", "suppliers", "expenses"]),
      ids: z
        .array(z.string().regex(/^[a-f\d]{24}$/i))
        .min(1)
        .max(100),
    })
    .strict()
    .parse(req.body);
  const filter = { organization: req.tenant, _id: { $in: body.ids } };
  if (body.resource === "customers") filter.kind = "customer";
  if (body.resource === "suppliers") filter.kind = "supplier";
  const data = await locked(req, async (session) => {
    const model = models[body.resource];
    assert(
      (await model.countDocuments(filter).session(session)) ===
        new Set(body.ids).size,
      404,
      "Some selected records are unavailable",
    );
    await model.updateMany(filter, { $set: { archived: true } }, { session });
    await activity(
      req,
      `Archived ${body.ids.length} ${body.resource}`,
      session,
    );
    return { count: body.ids.length };
  });
  res.json({ data });
});
export default router;
