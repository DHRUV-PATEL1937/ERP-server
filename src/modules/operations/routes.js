import mongoose from "mongoose";
import { Router } from "express";
import { z } from "zod";
import {
  Product,
  Contact,
  Document,
  Movement,
  User,
} from "../../models/index.js";
import { Batch, Ledger, SupplierDesk } from "../../models/operations.js";
import { writeAccess } from "../../middleware/auth.js";
import { assert } from "../../utils/errors.js";
import { schemas, id, amount, quantity, notes, date } from "./validation.js";
import {
  resources,
  privateResources,
  admin,
  saveResource,
  windowDemand,
  raisePurchases,
  postHarvest,
  generateRecurring,
  creditOperation,
  locked,
} from "./service.js";
import { activity } from "../documents/service.js";
import reports from "./reports.js";
const router = Router();
const output = (res, data) => res.json({ data });
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
async function labels(tenant, rows) {
  const ids = rows.flatMap((r) =>
    [
      r.product,
      r.customer,
      r.supplier,
      r.employee,
      r.desk,
      ...(r.lines || []).map((l) => l.product),
    ].filter(Boolean),
  );
  const { Employee } = await import("../../models/operations.js");
  const records = [
    ...(await SupplierDesk.find({organization:tenant,_id:{$in:ids}}).select("name")),
    ...(await Product.find({ organization: tenant, _id: { $in: ids } }).select(
      "name unit",
    )),
    ...(await Contact.find({ organization: tenant, _id: { $in: ids } }).select(
      "name",
    )),
    ...(await Employee.find({ organization: tenant, _id: { $in: ids } }).select(
      "name",
    )),
  ];
  const map = new Map(records.map((r) => [String(r._id), r]));
  return rows.map((r) => {
    const row = r.toObject ? r.toObject() : r;
    for (const key of ["product", "customer", "supplier", "employee", "desk"])
      if (row[key])
        row[`${key}Name`] =
          map.get(String(row[key]))?.name || "Archived record";
    if (row.product) row.unit = map.get(String(row.product))?.unit;
    if (row.lines)
      row.lines = row.lines.map((l) => ({
        ...l,
        productName: map.get(String(l.product))?.name,
        unit: map.get(String(l.product))?.unit,
      }));
    return row;
  });
}
async function list(req, res, path, Model) {
  if (privateResources.has(path)) admin(req);
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
    limit = Math.max(1, Math.min(100, parseInt(req.query.limit) || 20));
  const filter = { organization: req.tenant, archived: { $ne: true } };
  for (const key of ["product", "supplier", "customer", "employee"])
    if (req.query[key]) filter[key] = id.parse(req.query[key]);
  if (req.query.status)
    filter.status = z.string().max(30).parse(req.query.status);
  if (req.query.q) {
    const q = escape(z.string().max(100).parse(req.query.q));
    const related = await Promise.all([
      Product.find({
        organization: req.tenant,
        name: { $regex: q, $options: "i" },
      }).select("_id"),
      Contact.find({
        organization: req.tenant,
        name: { $regex: q, $options: "i" },
      }).select("_id"),
    ]);
    filter.$or = [
      { name: { $regex: q, $options: "i" } },
      { notes: { $regex: q, $options: "i" } },
      { body: { $regex: q, $options: "i" } },
      { product: { $in: related[0].map((r) => r._id) } },
      { customer: { $in: related[1].map((r) => r._id) } },
      { supplier: { $in: related[1].map((r) => r._id) } },
    ];
  }
  const aliases = {
    productName: ["products", "product"],
    supplierName: ["contacts", "supplier"],
    customerName: ["contacts", "customer"],
    employeeName: ["employees", "employee"],
  };
  const allowed = [
    "name",
    "createdAt",
    "updatedAt",
    "start",
    "end",
    "date",
    "nextDate",
    "price",
    "amount",
    "status",
    "packQuantity",
    "minimumQuantity",
    "preferred",
    "frequency",
    "quantity",
    "minutes",
    "hourlyRate",
    "category",
    "description",
  ];
  const sort =
    allowed.includes(req.query.sort) || aliases[req.query.sort]
      ? req.query.sort
      : "createdAt";
  const direction = req.query.direction === "asc" ? 1 : -1;
  let rows, total;
  total = await Model.countDocuments(filter);
  if (aliases[sort]) {
    const [collection, key] = aliases[sort];
    const cast = {
      ...filter,
      organization: new mongoose.Types.ObjectId(req.tenant),
    };
    for (const field of ["product", "supplier", "customer", "employee"])
      if (typeof cast[field] === "string")
        cast[field] = new mongoose.Types.ObjectId(cast[field]);
    rows = await Model.aggregate([
      { $match: cast },
      {
        $lookup: {
          from: collection,
          let: { related: "$" + key },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$related"] },
                    {
                      $eq: [
                        "$organization",
                        new mongoose.Types.ObjectId(req.tenant),
                      ],
                    },
                  ],
                },
              },
            },
          ],
          as: "_label",
        },
      },
      { $set: { _sortLabel: { $arrayElemAt: ["$_label.name", 0] } } },
      { $sort: { _sortLabel: direction, _id: direction } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      { $unset: ["_label", "_sortLabel"] },
    ]);
  } else
    rows = await Model.find(filter)
      .sort({ [sort]: direction, _id: direction })
      .skip((page - 1) * limit)
      .limit(limit);
  res.json({
    data: await labels(req.tenant, rows),
    meta: { page, limit, total, pages: Math.ceil(total / limit) },
  });
}
for (const [path, Model] of Object.entries(resources)) {
  router.get(`/${path}`, (req, res) => list(req, res, path, Model));
  router.get(`/${path}/:id`, async (req, res) => {
    if (privateResources.has(path)) admin(req);
    const record = await Model.findOne({
      _id: req.params.id,
      organization: req.tenant,
    });
    assert(record, 404, "Record not found");
    output(res, (await labels(req.tenant, [record]))[0]);
  });
  for (const method of ["post", "patch"])
    router[method](
      `/${path}${method === "patch" ? "/:id" : ""}`,
      writeAccess,
      async (req, res) => {
        if (privateResources.has(path)) admin(req);
        req.body = schemas[path].parse(req.body);
        output(res, await saveResource(req, path, req.params.id));
      },
    );
  router.delete(`/${path}/:id`, writeAccess, async (req, res) => {
    if (privateResources.has(path)) admin(req);
    assert(
      !["timesheets", "harvest", "buying-windows", "recurring-orders"].includes(
        path,
      ),
      409,
      "Use a status action to preserve operational history",
    );
    output(
      res,
      await locked(req, async (session) => {
        const record = await Model.findOne({
          _id: req.params.id,
          organization: req.tenant,
        }).session(session);
        assert(record, 404, "Record not found");
        if (path === "categories")
          assert(
            !(await Product.exists({
              organization: req.tenant,
              category: record.name,
              archived: false,
            }).session(session)),
            409,
            "Move active products to another category before archiving",
          );
        record.archived = true;
        await record.save({ session });
        await activity(req, `Archived ${path}`, session);
        return record;
      }),
    );
  });
}
router.get("/buying-windows/:id/demand", async (req, res) =>
  output(res, await windowDemand(req, req.params.id)),
);
router.post("/buying-windows/:id/purchase", writeAccess, async (req, res) => {
  req.body = z
    .object({
      lines: z
        .array(z.object({ product: id, offer: id, quantity }).strict())
        .min(1)
        .max(100),
    })
    .strict()
    .parse(req.body);
  output(res, await raisePurchases(req, req.params.id));
});
router.post("/harvest/:id/post", writeAccess, async (req, res) =>
  output(res, await postHarvest(req, req.params.id)),
);
router.post("/recurring-orders/:id/generate", writeAccess, async (req, res) =>
  output(res, await generateRecurring(req, req.params.id)),
);
router.post("/:resource/:id/state", writeAccess, async (req, res, next) => {
  const path = req.params.resource;
  if (
    !["buying-windows", "harvest", "recurring-orders", "timesheets"].includes(
      path,
    )
  )
    return next();
  if (privateResources.has(path)) admin(req);
  const action = z
    .enum(["closed", "cancelled", "paused", "active", "approved", "rejected"])
    .parse(req.body?.status);
  output(
    res,
    await locked(req, async (session) => {
      const record = await resources[path]
        .findOne({ _id: req.params.id, organization: req.tenant })
        .session(session);
      assert(record, 404, "Record not found");
      const allowed =
        path === "buying-windows"
          ? { open: ["cancelled", "closed"], ordered: ["closed"] }
          : path === "harvest"
            ? { draft: ["cancelled"] }
            : path === "recurring-orders"
              ? {
                  active: ["paused", "cancelled"],
                  paused: ["active", "cancelled"],
                }
              : { submitted: ["approved", "rejected"] };
      assert(
        allowed[record.status]?.includes(action),
        409,
        "Status transition is not allowed",
      );
      if (path === "buying-windows" && record.status === "ordered")
        assert(
          !(await Document.exists({
            organization: req.tenant,
            buyingWindow: record._id,
            status: { $nin: ["received", "cancelled"] },
          }).session(session)),
          409,
          "Receive or cancel the linked purchases before closing",
        );
      record.status = action;
      await record.save({ session });
      await activity(req, `${path}: ${action}`, session);
      return record;
    }),
  );
});
router.get("/freshness", async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1),
    limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const filter = { organization: req.tenant };
  if (req.query.product) filter.product = id.parse(req.query.product);
  if (req.query.q)
    filter.name = {
      $regex: escape(String(req.query.q).slice(0, 100)),
      $options: "i",
    };
  const today = new Date(new Date().toISOString().slice(0, 10));
  if (req.query.status === "expired") filter.bestBefore = { $lt: today };
  if (req.query.status === "soon")
    filter.bestBefore = { $gte: today, $lte: new Date(+today + 3 * 86400000) };
  const [rows, total] = await Promise.all([
    Batch.find(filter)
      .sort({ receivedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Batch.countDocuments(filter),
  ]);
  const data = (await labels(req.tenant, rows)).map((r) => ({
    ...r,
    status:
      r.remaining === 0
        ? "depleted"
        : !r.bestBefore
          ? "unknown"
          : new Date(r.bestBefore) < today
            ? "expired"
            : new Date(r.bestBefore) <= new Date(+today + 3 * 86400000)
              ? "soon"
              : "dated",
  }));
  res.json({
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});
router.get("/freshness/:id", async (req, res) => {
  const row = await Batch.findOne({
    _id: req.params.id,
    organization: req.tenant,
  });
  assert(row, 404, "Batch not found");
  output(res, (await labels(req.tenant, [row]))[0]);
});
router.patch("/freshness/:id", writeAccess, async (req, res) => {
  const values = z
    .object({
      bestBefore: date.optional(),
      harvestDate: date.optional(),
      origin: z.string().max(200).optional(),
    })
    .strict()
    .parse(req.body);
  assert(
    !values.harvestDate ||
      !values.bestBefore ||
      new Date(values.harvestDate) <= new Date(values.bestBefore),
    400,
    "Harvest date must not follow best-before date",
  );
  const record = await Batch.findOneAndUpdate(
    { _id: req.params.id, organization: req.tenant },
    { $set: values },
    { new: true, runValidators: true },
  );
  assert(record, 404, "Batch not found");
  output(res, record);
});
router.post("/freshness/:id/write-off", writeAccess, async (req, res) => {
  const values = z
    .object({ quantity, notes: z.string().trim().min(1).max(2000) })
    .strict()
    .parse(req.body);
  const key = req.get("Idempotency-Key");
  assert(key && key.length <= 100, 400, "An Idempotency-Key is required");
  output(
    res,
    await locked(req, async (session) => {
      const batch = await Batch.findOne({
        _id: req.params.id,
        organization: req.tenant,
      }).session(session);
      assert(batch, 404, "Batch not found");
      const previous = await Movement.findOne({
        organization: req.tenant,
        key: `waste:${key}`,
      }).session(session);
      if (previous) {
        assert(
          String(previous.source) === String(batch._id) &&
            previous.quantity === -values.quantity,
          409,
          "Request key already used",
        );
        return batch;
      }
      assert(
        values.quantity <= batch.remaining,
        400,
        "Quantity exceeds remaining batch stock",
      );
      const product = await Product.findOneAndUpdate(
        {
          _id: batch.product,
          organization: req.tenant,
          stock: { $gte: values.quantity },
        },
        [
          {
            $set: {
              stock: {
                $round: [{ $subtract: ["$stock", values.quantity] }, 3],
              },
            },
          },
        ],
        { new: true, session },
      );
      assert(product, 409, "Insufficient on-hand stock");
      batch.remaining =
        Math.round((batch.remaining - values.quantity) * 1000) / 1000;
      await batch.save({ session });
      await Movement.create(
        [
          {
            organization: req.tenant,
            product: batch.product,
            quantity: -values.quantity,
            costTotal: Math.round(values.quantity * batch.cost),
            reason: `Write-off: ${values.notes}`,
            source: batch._id,
            key: `waste:${key}`,
          },
        ],
        { session },
      );
      await activity(req, `Stock written off from ${batch.name}`, session);
      return batch;
    }),
  );
});
router.get("/credits", async (req, res) => {
  const customers = await Contact.find({
    organization: req.tenant,
    kind: "customer",
  }).sort({ name: 1 });
  const invoices = await Document.find({
    organization: req.tenant,
    kind: "invoice",
    status: { $nin: ["draft", "cancelled"] },
  });
  const ledger = await Ledger.find({ organization: req.tenant }).sort({
    createdAt: -1,
  });
  output(
    res,
    customers.map((c) => ({
      customer: c._id,
      name: c.name,
      credit: ledger
        .filter((l) => String(l.customer) === String(c._id))
        .reduce((s, l) => s + (l.type === "credit" ? l.amount : -l.amount), 0),
      outstanding: invoices
        .filter((i) => String(i.contact) === String(c._id))
        .reduce((s, i) => s + i.total - i.paid, 0),
      entries: ledger.filter((l) => String(l.customer) === String(c._id)),
      invoices: invoices.filter(
        (i) => String(i.contact) === String(c._id) && i.total > i.paid,
      ),
    })),
  );
});
router.post("/credits", writeAccess, async (req, res) => {
  req.body = z
    .object({
      customer: id,
      type: z.enum(["credit", "application", "refund"]),
      amount: amount.refine((v) => v > 0),
      invoice: id.optional(),
      notes,
    })
    .strict()
    .refine(
      (v) => v.type !== "application" || v.invoice,
      "Select an invoice for credit allocation",
    )
    .parse(req.body);
  output(res, await creditOperation(req));
});
router.patch("/users/:id", writeAccess, async (req, res) => {
  admin(req);
  const values = z
    .object({
      name: z.string().trim().min(1).max(100).optional(),
      role: z.enum(["admin", "manager", "viewer"]).optional(),
      active: z.boolean().optional(),
    })
    .strict()
    .parse(req.body);
  output(
    res,
    await locked(req, async (session) => {
      const user = await User.findOne({
        _id: req.params.id,
        organization: req.tenant,
      }).session(session);
      assert(user, 404, "User not found");
      assert(
        String(user._id) !== String(req.user._id) || values.active !== false,
        409,
        "You cannot deactivate your own account",
      );
      if (
        user.role === "admin" &&
        ((values.role && values.role !== "admin") || values.active === false)
      )
        assert(
          (await User.countDocuments({
            organization: req.tenant,
            role: "admin",
            active: true,
          }).session(session)) > 1,
          409,
          "Keep at least one active administrator",
        );
      Object.assign(user, values);
      user.sessionVersion += 1;
      await user.save({ session });
      await activity(req, `Updated access for ${user.name}`, session);
      return {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        active: user.active,
      };
    }),
  );
});
router.use("/reports", reports);
export default router;
