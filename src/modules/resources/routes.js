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
import {Unit} from "../../models/operations.js";
import {allocations} from "../operations/deliveries.js";
import {
  createDocument,
  transition,
  receive,
  invoice,
  pay,
  completeReceipt,
} from "../documents/service.js";
import {locked} from "../operations/service.js";
import {activity} from "../documents/service.js";
import {totalFor} from "../documents/service.js";
import {createHash} from "node:crypto";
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
  if(req.query.inStock==='true' && model===Product)filter.stock={$gt:0};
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
  const allocated=model===Product?await allocations(req.tenant):null;
  res.json({
    data:allocated?data.map(p=>({...p.toObject(),allocated:allocated.get(String(p._id))||0,available:Math.round((p.stock-(allocated.get(String(p._id))||0))*1000)/1000})):data,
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
  router.post(`/${path}`, writeAccess, validate(schema), async (req, res) => {
    if(model===Product && !["kg","g","piece","bunch","box","bag","pack","punnet"].includes(req.body.unit))assert(await Unit.exists({organization:req.tenant,code:req.body.unit,archived:false}),400,"Create this stock unit in Settings first");
    return (
    res.status(201).json({
      data: await model.create({
        ...req.body,
        ...extra,
        organization: req.tenant,
        ...(model === Product || model === Expense
          ? { currency: (await Organization.findById(req.tenant)).currency }
          : {}),
      }),
    }));
  });
  router.patch(
    `/${path}/:id`,
    writeAccess,
    validate(schema.partial()),
    async (req, res) => {
      if(model===Product && req.body.unit){const current=await Product.findOne({_id:req.params.id,organization:req.tenant});assert(current,404,"Record not found");if(req.body.unit!==current.unit){assert(!current.stock && !await Document.exists({organization:req.tenant,"lines.product":current._id}),409,"Stock unit is locked once the product has stock or documents");assert(["kg","g","piece","bunch","box","bag","pack","punnet"].includes(req.body.unit)||await Unit.exists({organization:req.tenant,code:req.body.unit,archived:false}),400,"Create this stock unit first");}}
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
router.post("/documents/:id/received-prices",writeAccess,async(req,res)=>{
  const body=z.object({lines:z.array(z.object({product:z.string().regex(/^[a-f\d]{24}$/i),price:z.number().int().min(0).max(100000000)}).strict()).min(1).max(100)}).strict().parse(req.body);
  const key=req.get("Idempotency-Key");assert(key&&key.length<=100,400,"An Idempotency-Key is required");
  const hash=createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const result=await locked(req,async session=>{
    const previous=await Movement.findOne({organization:req.tenant,key:new RegExp(`^receipt-price:${key.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}:`)}).session(session);
    const doc=await Document.findOne({_id:req.params.id,organization:req.tenant,kind:"purchase",status:{$in:["partial","received"]}}).session(session);
    assert(doc,409,"Receive goods before setting supplier-confirmed prices");
    if(previous){assert(String(previous.source)===String(doc._id)&&previous.requestHash===hash,409,"Price correction key already used");return doc;}
    assert(!await Document.exists({organization:req.tenant,source:doc._id,kind:"vendor-invoice",status:{$ne:"cancelled"}}).session(session),409,"Void the supplier bill before changing received prices");
    const seen=new Set();
    for(const row of body.lines){assert(!seen.has(row.product),400,"Duplicate price row");seen.add(row.product);const line=doc.lines.find(l=>String(l.product)===row.product);assert(line&&line.received>0,400,"Price only products that were actually received");const old=line.price;line.price=row.price;line.priceHistory.push({price:row.price,date:new Date(),actor:req.user.name});await Batch.updateMany({organization:req.tenant,source:doc._id,product:line.product},{$set:{cost:row.price}},{session});const product=await Product.findOneAndUpdate({_id:line.product,organization:req.tenant},{$set:{cost:row.price}},{new:true,session});assert(product,404,"Product not found");await Movement.create([{organization:req.tenant,product:line.product,quantity:0,costAdjustment:Math.round((row.price-old)*line.received),currency:doc.currency,reason:`Supplier price corrected from ${old} to ${row.price} per ${line.unit}`,source:doc._id,key:`receipt-price:${key}:${line.product}`,requestHash:hash}],{session});}
    doc.total=totalFor(doc.lines);doc.events.push({action:"received-prices-updated",actor:req.user.name,date:new Date(),note:"Updated supplier-confirmed buy costs for received quantities"});await doc.save({session});await activity(req,`Updated received supplier prices for ${doc.number}`,session);return doc;
  });output(res,result);
});
router.post("/documents/:id/undo-receipt",writeAccess,async(req,res)=>{
  const reason=z.string().trim().min(3).max(1000).parse(req.body.reason),key=req.get("Idempotency-Key");assert(key&&key.length<=100,400,"An Idempotency-Key is required");const hash=createHash("sha256").update(reason).digest("hex");
  const result=await locked(req,async session=>{
    const doc=await Document.findOne({_id:req.params.id,organization:req.tenant,kind:"purchase"}).session(session);assert(doc,404,"Purchase order not found");
    const old=await Movement.findOne({organization:req.tenant,key:new RegExp(`^undo-receipt:${key.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}:`)}).session(session);if(old){assert(String(old.source)===String(doc._id)&&old.requestHash===hash,409,"Receipt reversal key already used");return doc;}
    assert(["partial","received"].includes(doc.status),409,"There is no receipt to undo");assert(!await Document.exists({organization:req.tenant,source:doc._id,kind:"vendor-invoice",status:{$ne:"cancelled"}}).session(session),409,"Void the supplier bill before undoing the receipt");
    for(const line of doc.lines.filter(l=>l.received>0)){const batches=await Batch.find({organization:req.tenant,source:doc._id,product:line.product,reversedAt:{$exists:false}}).session(session);assert(batches.reduce((n,b)=>n+b.quantity,0)===line.received&&batches.every(b=>b.remaining===b.quantity),409,`Received stock for ${line.name} has already been used`);const product=await Product.findOneAndUpdate({_id:line.product,organization:req.tenant,stock:{$gte:line.received}},[{$set:{stock:{$round:[{$subtract:["$stock",line.received]},3]}}}],{new:true,session});assert(product,409,"On-hand stock no longer covers this receipt");await Batch.updateMany({_id:{$in:batches.map(b=>b._id)},organization:req.tenant},{$set:{remaining:0,reversedAt:new Date(),reversalReason:reason}},{session});await Movement.create([{organization:req.tenant,product:line.product,quantity:-line.received,costTotal:Math.round(line.received*line.price),currency:doc.currency,reason:`Receipt reversed: ${reason}`,source:doc._id,key:`undo-receipt:${key}:${line.product}`,requestHash:hash}],{session});if(line.previousProductCost!=null)await Product.updateOne({_id:line.product,organization:req.tenant},{$set:{cost:line.previousProductCost}},{session});line.received=0;}
    doc.status="confirmed";doc.receiptClosedAt=undefined;doc.receiptCloseReason=undefined;doc.events.push({action:"receipt-reversed",actor:req.user.name,date:new Date(),note:reason});await doc.save({session});await activity(req,`Receipt reversed for ${doc.number}: ${reason}`,session);return doc;
  });output(res,result);
});
router.post("/documents/:id/complete-receipt", writeAccess, async (req, res) =>
  output(res, await completeReceipt(req)),
);
router.post("/documents/:id/invoice", writeAccess, async (req, res) =>
  output(res, await invoice(req)),
);
router.post("/documents/:id/pay", writeAccess, async (req, res) =>
  output(res, await pay(req)),
);
router.post("/documents/:id/payment-corrections", writeAccess, async (req,res) => {
  const body=z.object({amount:z.number().int().positive().max(100000000),reason:z.string().trim().min(3).max(1000)}).strict().parse(req.body);
  const key=req.get("Idempotency-Key");assert(key&&key.length<=100,400,"An Idempotency-Key is required");
  const payment=await locked(req,async session=>{
    const prior=await Payment.findOne({organization:req.tenant,key}).session(session);
    if(prior){assert(String(prior.invoice)===req.params.id&&prior.amount===-body.amount,409,"Correction key already used");return prior;}
    const invoice=await Document.findOne({_id:req.params.id,organization:req.tenant,kind:{ $in:["invoice","vendor-invoice"]},status:{ $in:["issued","partial","paid","confirmed"]}}).session(session);
    assert(invoice&&body.amount<=invoice.paid,409,"Correction exceeds recorded payments");
    const [entry]=await Payment.create([{organization:req.tenant,invoice:invoice._id,amount:-body.amount,currency:invoice.currency,method:"other",receivedAt:new Date(),reference:"Correction",notes:body.reason,key}],{session});
    invoice.paid-=body.amount;invoice.status=invoice.paid===invoice.total?"paid":invoice.paid>0?"partial":"issued";invoice.events.push({action:"payment-corrected",actor:req.user.name,date:new Date(),note:body.reason});await invoice.save({session});await activity(req,`Payment corrected for ${invoice.number}: ${body.reason}`,session);return entry;
  });output(res,payment);
});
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
    status: { $in: ["draft", "confirmed", "part-delivered"] },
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
      row[order.status === "draft" ? "draft" : "confirmed"] += Math.max(0,l.quantity-(l.delivered||0)-(l.writtenOff||0));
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
