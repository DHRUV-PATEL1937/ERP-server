import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHmac, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { Contact, Organization, Product, Document } from "../../models/index.js";
import { sellingPrice } from "../operations/pricing.js";
import { productUnits } from "../operations/catalogue.js";
import { AgreedPrice } from "../../models/operations.js";
import { createDocument } from "../documents/service.js";
import { assert } from "../../utils/errors.js";
import { authenticate, writeAccess } from "../../middleware/auth.js";
import { document as documentInput } from "../../validators/index.js";
import { activity, transition } from "../documents/service.js";

const digest = code => createHmac("sha256", process.env.JWT_SECRET).update(code.trim().toUpperCase()).digest("hex");
const id = z.string().regex(/^[a-f\d]{24}$/i);
const savedLine = z.object({ product: id, quantity: z.number().positive().max(1000000).refine(v => Math.abs(v * 1000 - Math.round(v * 1000)) < 0.00001, "Use at most three decimal places"), salesUnit:z.string().max(30).optional() }).strict();
const SavedOrder = mongoose.model("CustomerSavedOrder", new mongoose.Schema({ organization: mongoose.Schema.Types.ObjectId, customer: mongoose.Schema.Types.ObjectId, name: String, lines: [{ product: mongoose.Schema.Types.ObjectId, quantity: Number, salesUnit:String, _id: false }] }, { timestamps: true, strict: "throw" }));
const identity = c => ({ id: c._id, name: c.name, email: c.email, customerType: c.customerType || "retailer", showPrices: c.portalShowPrices !== false });
const orgInfo = o => ({ name: o.name, currency: o.currency, locale: o.locale, timezone: o.timezone });
const scope = req => ({ organization: req.tenant, contact: req.customer._id, $or: [{kind:{$in:["order","quote"]}},{kind:"invoice",status:{$nin:["draft","cancelled"]}}] });
function visibleDocument(doc, customer) {
  const show = customer.portalShowPrices !== false || doc.kind === "invoice";
  return { _id: doc._id, number: doc.number, kind: doc.kind, status: doc.status, date: doc.date, dueDate: doc.dueDate, deliveryDate: doc.deliveryDate, currency: doc.currency,
    ...(show ? { total: doc.total, paid: doc.paid } : {}), lines: doc.lines.map(l => ({ product: l.product, name: l.name, unit: l.salesUnit||l.unit, salesUnit:l.salesUnit||l.unit, quantity: l.enteredQuantity??l.quantity, ...(show ? { price: l.enteredPrice??l.price } : {}) })) };
}

const router = Router();
const customerAuth = async (req, _res, next) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer /, "");
    assert(token, 401, "Please sign in");
    let payload;
    try { payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] }); }
    catch { assert(false, 401, "Session expired. Please sign in again."); }
    assert(payload.kind === "customer", 401, "Customer session required");
    const customer = await Contact.findOne({ _id: payload.sub, kind: "customer", archived: false }).select("+portalCodeDigest");
    assert(customer?.portalEnabled && customer.portalSessionVersion === payload.version, 401, "Session is no longer valid");
    req.customer = customer;
    req.tenant = customer.organization;
    req.user = { name: customer.name, role: "customer" };
    next();
  } catch (e) { next(e); }
};

router.post("/login", rateLimit({ windowMs: 900000, limit: 15, message: { error: { message: "Too many sign-in attempts. Please try again later." } } }), async (req, res) => {
  const input = z.union([z.object({ code: z.string().trim().min(6).max(12).regex(/^[a-z0-9]+$/i) }).strict(), z.object({ email: z.string().email(), password: z.string().min(1).max(200) }).strict()]).parse(req.body);
  const customer = await Contact.findOne({ ...(input.code ? { portalCodeDigest: digest(input.code) } : { email: input.email.toLowerCase() }), kind: "customer", archived: false, portalEnabled: true }).select("+portalPasswordHash");
  assert(customer && (input.code || (customer.portalPasswordHash && await bcrypt.compare(input.password, customer.portalPasswordHash))), 401, "The code or credentials were not recognised, or ordering is disabled");
  const token = jwt.sign({ sub: String(customer._id), version: customer.portalSessionVersion, kind: "customer" }, process.env.JWT_SECRET, { algorithm: "HS256" });
  res.json({ data: { token, customer: identity(customer), organization: orgInfo(await Organization.findById(customer.organization)) } });
});

router.get("/me", customerAuth, async (req, res) => res.json({ data: { customer: identity(req.customer), organization: orgInfo(await Organization.findById(req.tenant)) } }));

router.post("/change-code",customerAuth,async(req,res)=>{
  const body=z.object({currentCode:z.string().trim().min(6).max(12),newCode:z.string().trim().min(6).max(12).regex(/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]+$/),repeatCode:z.string().trim().min(6).max(12)}).strict().parse(req.body);
  assert(req.customer.portalCodeDigest&&digest(body.currentCode)===req.customer.portalCodeDigest,401,"Current code was not recognised");assert(body.newCode===body.repeatCode,400,"The new codes do not match");assert(body.newCode.toLowerCase()!==req.customer.name.toLowerCase(),400,"Choose a code different from the business name");
  req.customer.portalCodeDigest=digest(body.newCode);req.customer.portalSessionVersion+=1;await req.customer.save();res.json({data:{ok:true}});
});

router.get("/catalog", customerAuth, async (req, res) => {
  const products = await Product.find({
    organization: req.tenant, archived: false, portalVisible: { $ne: false },
  }).sort({ "referenceCatalogue.position": 1, name: 1 });
  const date = req.query.deliveryDate ? new Date(z.string().datetime().parse(req.query.deliveryDate)) : new Date();
  const org = await Organization.findById(req.tenant);
  const data = await Promise.all(products.map(async (p) => {
    const basePrice=await sellingPrice(req.tenant,p,req.customer._id,date);
    const unitOptions=await Promise.all(productUnits(p).map(async u=>{
      const agreed=await AgreedPrice.findOne({organization:req.tenant,product:p._id,customer:req.customer._id,unit:u.code});
      const tierPrice=req.customer.customerType==="wholesaler"?(u.wholesalePrice??(p.wholesalePrice==null?undefined:Math.round(p.wholesalePrice*u.factor))):(u.retailerPrice??(p.retailerPrice==null?undefined:Math.round(p.retailerPrice*u.factor)));
      const price=agreed?.price??tierPrice??(basePrice!==p.price?Math.round(basePrice*u.factor):(u.autoPrice?Math.round((p.loadedCost??p.cost)*u.factor*(1+(org.defaultMarkup??25)/100)):u.price??Math.round(p.price*u.factor)));
      const minimum=req.customer.customerType==="wholesaler"?(u.wholesaleMinimum??p.wholesaleMinimum??1):1;
      return {code:u.code,label:u.label,factor:u.factor,fractional:u.fractional,minimum,...(req.customer.portalShowPrices!==false?{price}:{})};
    }));
    return ({
    id: p._id,
    name: p.name,
    sku: p.sku,
    unit: p.unit,
    category: p.category,
    unitOptions,
    ...(req.customer.portalShowPrices !== false
      ? { price: basePrice, currency: org.currency }
      : {}),
  });}));
  res.json({ data });
});

router.get("/orders", customerAuth, async (req, res) => {
  const data = await Document.find(scope(req)).sort({ date: -1 }).limit(100);
  res.json({ data: data.map(d => visibleDocument(d, req.customer)) });
});

router.post("/orders", customerAuth, async (req, res) => {
  const input = z.object({ lines: z.array(savedLine).min(1).max(100), deliveryDate: z.string().datetime(), notes: z.string().max(2000).default("") }).strict().parse(req.body);
  assert(new Date(input.deliveryDate).getTime() >= Date.now() - 60000, 400, "Choose a future delivery date");
  if(req.customer.customerType==="wholesaler")for(const line of input.lines){const p=await Product.findOne({_id:line.product,organization:req.tenant,archived:false});assert(p,404,"Product not found");const unit=productUnits(p).find(u=>u.code===(line.salesUnit||p.unit));const minimum=unit?.wholesaleMinimum??p.wholesaleMinimum??1;assert(line.quantity>=minimum,400,`${p.name} has a wholesale minimum of ${minimum} ${unit?.label||p.unit}`);}
  req.body = documentInput.parse({ ...input, contact: String(req.customer._id) });
  const doc = await createDocument(req, "order");
  res.status(201).json({ data: visibleDocument(doc, req.customer) });
});

router.get("/orders/:id", customerAuth, async (req, res) => {
  const d = await Document.findOne({ ...scope(req), _id: id.parse(req.params.id) }); assert(d, 404, "Order not found"); res.json({ data: visibleDocument(d, req.customer) });
});
router.post("/orders/:id/cancel", customerAuth, async (req, res) => {
  const d = await Document.findOne({ ...scope(req), _id: id.parse(req.params.id), kind: "order" }); assert(d, 404, "Order not found"); assert(d.status === "draft", 409, "Only unconfirmed orders can be cancelled");
  req.body = { action: "cancelled" }; res.json({ data: visibleDocument(await transition(req), req.customer) });
});
router.get("/saved-orders", customerAuth, async (req, res) => res.json({ data: await SavedOrder.find({ organization: req.tenant, customer: req.customer._id }).sort({ name: 1 }) }));
router.get("/usual", customerAuth, async (req,res)=>{
  const docs=await Document.find({organization:req.tenant,contact:req.customer._id,kind:"order",status:{$in:["confirmed","fulfilled"]}}).sort({date:-1}).limit(20);
  const counts=new Map();
  for(const d of docs)for(const l of d.lines){const key=String(l.product),v=counts.get(key)||{product:key,count:0,total:0};v.count++;v.total+=l.quantity;counts.set(key,v)}
  res.json({data:[...counts.values()].sort((a,b)=>b.count-a.count).slice(0,20).map(v=>({product:v.product,quantity:Math.round(v.total/v.count*1000)/1000}))});
});
router.post("/saved-orders", customerAuth, async (req, res) => {
  const input = z.object({ name: z.string().trim().min(1).max(80), lines: z.array(savedLine).min(1).max(100) }).strict().parse(req.body);
  const ids = [...new Set(input.lines.map(l => l.product))];
  assert(await Product.countDocuments({ organization: req.tenant, archived: false, _id: { $in: ids } }) === ids.length, 400, "One or more products are unavailable");
  res.status(201).json({ data: await SavedOrder.create({ ...input, organization: req.tenant, customer: req.customer._id }) });
});
router.delete("/saved-orders/:id", customerAuth, async (req, res) => {
  const result = await SavedOrder.deleteOne({ _id: id.parse(req.params.id), organization: req.tenant, customer: req.customer._id }); assert(result.deletedCount, 404, "Saved order not found"); res.json({ data: { ok: true } });
});

router.post("/logout", customerAuth, async (req, res) => { await Contact.updateOne({ _id: req.customer._id }, { $inc: { portalSessionVersion: 1 } }); res.json({ data: { ok: true } }); });
export default router;

export const customerAdmin = Router();
customerAdmin.use("/:id/portal", authenticate, writeAccess);
customerAdmin.get("/:id/portal", async (req, res) => {
  const c = await Contact.findOne({ _id: id.parse(req.params.id), organization: req.tenant, kind: "customer" }).select("+portalCodeDigest"); assert(c, 404, "Client not found");
  res.json({ data: { enabled: c.portalEnabled, showPrices: c.portalShowPrices, hasCode: !!c.portalCodeDigest } });
});
customerAdmin.patch("/:id/portal", async (req, res) => {
  const input = z.object({ enabled: z.boolean(), showPrices: z.boolean(), generateCode: z.boolean().default(false) }).strict().parse(req.body);
  const c = await Contact.findOne({ _id: id.parse(req.params.id), organization: req.tenant, kind: "customer", archived: false }); assert(c, 404, "Client not found");
  const code = input.generateCode ? randomBytes(6).toString("hex").toUpperCase() : undefined;
  c.portalEnabled = input.enabled; c.portalShowPrices = input.showPrices; c.portalSessionVersion += 1;
  if (code) c.portalCodeDigest = digest(code);
  await c.save(); await activity(req, `Updated portal access for ${c.name}`);
  res.json({ data: { enabled: c.portalEnabled, showPrices: c.portalShowPrices, ...(code ? { code } : {}) } });
});
