import { createHash } from "node:crypto";
import {
  Product,
  Contact,
  Document,
  Movement,
  Payment,
  Organization,
} from "../../models/index.js";
import {
  Category,
  Offer,
  BuyingWindow,
  Batch,
  Harvest,
  PricingRule,
  Recurring,
  Ledger,
  Employee,
  PayRate,
  Timesheet,
  Article,
  SupplierDesk,
  OfferPrice,
} from "../../models/operations.js";
import { assert } from "../../utils/errors.js";
import { transaction, activity, totalFor, identityFor, contactFor } from "../documents/service.js";
import { sellingPrice } from "./pricing.js";
import { roundQuantity } from "./stock.js";
import { nextNumber } from "./calendar.js";

async function offerPriceAt(offer,date,session){
  const historical=await OfferPrice.findOne({organization:offer.organization,offer:offer._id,effectiveFrom:{$lte:date}}).sort({effectiveFrom:-1,createdAt:-1}).session(session);
  return historical?.price??offer.price;
}

export const resources = {
  categories: Category,
  "supplier-offers": Offer,
  "buying-windows": BuyingWindow,
  harvest: Harvest,
  pricing: PricingRule,
  "recurring-orders": Recurring,
  employees: Employee,
  "pay-rates": PayRate,
  timesheets: Timesheet,
  articles: Article,
};
export const privateResources = new Set([
  "employees",
  "pay-rates",
  "timesheets",
]);
const currencyResources = new Set([
  "supplier-offers",
  "harvest",
  "pricing",
  "pay-rates",
  "timesheets",
]);
export function admin(req) {
  assert(
    req.user.role === "admin",
    403,
    "Administrator access required for people and pay information",
  );
}
export async function locked(req, fn) {
  return transaction(async (session) => {
    await Organization.updateOne(
      { _id: req.tenant },
      { $inc: { operationsVersion: 1 } },
      { session },
    );
    return fn(session);
  });
}
export async function reference(model, tenant, id, session, extra = {}) {
  const record = await model
    .findOne({
      _id: id,
      organization: tenant,
      archived: { $ne: true },
      ...extra,
    })
    .session(session);
  assert(
    record,
    400,
    "A referenced record is unavailable in your organization",
  );
  return record;
}
export async function saveResource(req, path, id) {
  return locked(req, async (session) => {
    const Model = resources[path];
    const current = id
      ? await Model.findOne({ _id: id, organization: req.tenant }).session(
          session,
        )
      : null;
    assert(!id || current, 404, "Record not found");
    assert(
      !["posted", "cancelled", "ordered", "closed", "approved"].includes(
        current?.status,
      ),
      409,
      "This record is locked; preserve its history",
    );
    const data = { ...req.body };
    const organization = await Organization.findById(req.tenant).session(session);
    if (currencyResources.has(path) && !data.currency && organization)
      data.currency = organization.currency;
    if (data.product)
      await reference(Product, req.tenant, data.product, session);
    if (data.supplier)
      await reference(Contact, req.tenant, data.supplier, session, {
        kind: "supplier",
      });
    if(data.desk)await reference(SupplierDesk,req.tenant,data.desk,session,{supplier:data.supplier});
    if (data.customer)
      await reference(Contact, req.tenant, data.customer, session, {
        kind: "customer",
      });
    if (data.employee)
      await reference(Employee, req.tenant, data.employee, session);
    if (data.start && data.end)
      assert(
        new Date(data.end) > new Date(data.start),
        400,
        "End must be after start",
      );
    if (data.bestBefore && data.date)
      assert(
        new Date(data.bestBefore) >= new Date(data.date),
        400,
        "Best-before date must not precede harvest date",
      );
    if (data.endDate)
      assert(
        new Date(data.endDate) >= new Date(data.nextDate),
        400,
        "Schedule end must not precede next occurrence",
      );
    if (data.lines) {
      const seen = new Set();
      for (const line of data.lines) {
        assert(!seen.has(line.product), 400, "Combine duplicate products");
        seen.add(line.product);
        await reference(Product, req.tenant, line.product, session);
      }
    }
    if (path === "pricing" || path === "pay-rates") {
      const isPrice = path === "pricing";
      const filter = {
        organization: req.tenant,
        archived: false,
        _id: { $ne: current?._id },
        [isPrice ? "product" : "employee"]:
          data[isPrice ? "product" : "employee"],
        start: { $lte: data.end ? new Date(data.end) : new Date("9999-12-31") },
        $or: [
          { end: { $gte: new Date(data.start) } },
          { end: { $exists: false } },
        ],
      };
      if (isPrice) filter.customer = data.customer || { $exists: false };
      assert(
        !(await Model.exists(filter).session(session)),
        409,
        "Effective dates overlap an existing rule for this record",
      );
    }
    if (path === "timesheets") {
      const start = new Date(data.start),
        end = new Date(data.end);
      const duration = (end - start) / 60000;
      assert(end <= new Date(), 400, "A timesheet cannot end in the future");
      assert(
        duration > 0 && duration <= 1440 && data.breakMinutes < duration,
        400,
        "Use a shift of up to 24 hours with a shorter break",
      );
      assert(
        !(await Timesheet.exists({
          organization: req.tenant,
          employee: data.employee,
          _id: { $ne: current?._id },
          status: { $ne: "rejected" },
          start: { $lt: end },
          end: { $gt: start },
        }).session(session)),
        409,
        "This employee already has an overlapping shift",
      );
      const rate = await PayRate.findOne({
        organization: req.tenant,
        employee: data.employee,
        archived: false,
        start: { $lte: start },
        $or: [{ end: { $gte: end } }, { end: { $exists: false } }],
      }).session(session);
      assert(rate, 400, "Create a pay rate covering the complete shift first");
      data.minutes = Math.round(duration - data.breakMinutes);
      data.hourlyRate = rate.hourlyRate;
      data.amount = Math.round((data.minutes * rate.hourlyRate) / 60);
    }
    if (path === "categories" && current && current.name !== data.name)
      await Product.updateMany(
        { organization: req.tenant, category: current.name },
        { $set: { category: data.name } },
        { session },
      );
    const record = current
      ? Object.assign(current, data)
      : new Model({ ...data, organization: req.tenant });
    await record.save({ session });
    if(path === "supplier-offers")await OfferPrice.create([{organization:req.tenant,offer:record._id,price:record.price,effectiveFrom:data.effectiveFrom||new Date(),actor:req.user.name}],{session});
    await activity(
      req,
      `${current ? "Updated" : "Created"} ${path}: ${record.name || record._id}`,
      session,
    );
    return record;
  });
}

export async function windowDemand(req, id, session) {
  const window = await BuyingWindow.findOne({
    _id: id,
    organization: req.tenant,
  }).session(session);
  assert(window, 404, "Buying window not found");
  const orders = await Document.find({
    organization: req.tenant,
    kind: "order",
    status: {$in:["confirmed","part-delivered"]},
    $or: [
      { deliveryDate: { $gte: window.start, $lte: window.end } },
      {
        deliveryDate: { $exists: false },
        date: { $gte: window.start, $lte: window.end },
      },
    ],
  }).session(session);
  const groups = new Map();
  for (const order of orders)
    for (const line of order.lines) {
      const key = String(line.product);
      const row = groups.get(key) || {
        product: line.product,
        name: line.name,
        unit: line.unit,
        demand: 0,
        orders: [],
      };
      row.demand = roundQuantity(row.demand + Math.max(0,line.quantity-(line.delivered||0)-(line.writtenOff||0)));
      row.orders.push({ id: order._id, number: order.number });
      groups.set(key, row);
    }
  const rows = [];
  for (const row of groups.values()) {
    const product = await Product.findOne({
      _id: row.product,
      organization: req.tenant,
    }).session(session);
    const offers = await Offer.find({
      organization: req.tenant,
      product: row.product,
      archived: false,
    }).session(session);
    const suppliers = await Contact.find({
      organization: req.tenant,
      kind: "supplier",
      archived: false,
      _id: { $in: offers.map((o) => o.supplier) },
    }).session(session);
    row.stock = product?.stock || 0;
    row.shortfall = Math.max(0, roundQuantity(row.demand - row.stock));
    row.offers = offers.map((o) => ({
      ...o.toObject(),
      supplierName:
        suppliers.find((s) => String(s._id) === String(o.supplier))?.name ||
        "Archived supplier",
    }));
    rows.push(row);
  }
  const purchases = await Document.find({
    organization: req.tenant,
    buyingWindow: window._id,
  }).session(session);
  return { window, rows, purchases };
}

export async function raisePurchases(req, id) {
  return locked(req, async (session) => {
    const { window, rows } = await windowDemand(req, id, session);
    if (window.status === "ordered")
      return Document.find({
        organization: req.tenant,
        buyingWindow: window._id,
      }).session(session);
    assert(window.status === "open", 409, "This buying window is not open");
    const plans = req.body.lines;
    const groups = new Map();
    const seen = new Set();
    for (const plan of plans) {
      assert(!seen.has(plan.product), 400, "Duplicate plan line");
      seen.add(plan.product);
      const demand = rows.find((r) => String(r.product) === plan.product);
      assert(demand, 400, "Product is not in the window demand");
      const offer = await reference(Offer, req.tenant, plan.offer, session, {
        product: plan.product,
      });
      const supplier = await reference(
        Contact,
        req.tenant,
        offer.supplier,
        session,
        { kind: "supplier" },
      );
      assert(
        plan.quantity >= offer.minimumQuantity &&
          Math.abs(
            plan.quantity / offer.packQuantity -
              Math.round(plan.quantity / offer.packQuantity),
          ) < 0.00001,
        400,
        "Quantity must meet minimum order and pack multiple",
      );
      const p = await reference(Product, req.tenant, plan.product, session);
      const desk=offer.desk?await reference(SupplierDesk,req.tenant,offer.desk,session,{supplier:supplier._id}):null;
      const key = `${supplier._id}:${desk?._id || "main"}`;
      const group = groups.get(key) || { contact: supplier, desk, lines: [] };
      group.lines.push({
        product: p._id,
        name: p.name,
        unit: p.unit,
        quantity: plan.quantity,
        price: await offerPriceAt(offer,window.start,session),
        packQuantity:offer.packQuantity,
        packLabel:offer.packLabel,
        taxRate: p.taxRate ?? 0,
      });
      groups.set(key, group);
    }
    assert(groups.size, 400, "Select at least one purchase line");
    const documents = [];
    for (const group of groups.values()) {
      const [doc] = await Document.create(
        [
          {
            organization: req.tenant,
            kind: "purchase",
            number: await nextNumber("purchase",req.tenant,new Date(),session),
            contact: group.contact._id,
            contactName: group.contact.name,
            supplierDesk:group.desk?._id,
            supplierDeskName:group.desk?.name,
            printContact: contactFor(group.contact),
            printIdentity: identityFor(await Organization.findById(req.tenant).session(session)),
            lines: group.lines,
            currency: (await Organization.findById(req.tenant).session(session)).currency,
            total: totalFor(group.lines),
            status: "draft",
            date: new Date(),
            deliveryDate: window.start,
            buyingWindow: window._id,
            requestKey: `window:${id}:${group.contact._id}:${group.desk?._id || "main"}`,
          },
        ],
        { session },
      );
      documents.push(doc);
    }
    window.status = "ordered";
    window.purchaseIds = documents.map((d) => d._id);
    await window.save({ session });
    await activity(
      req,
      `Raised ${documents.length} purchase orders from ${window.name}`,
      session,
    );
    return documents;
  });
}

export async function postHarvest(req, id) {
  return locked(req, async (session) => {
    const harvest = await Harvest.findOne({
      _id: id,
      organization: req.tenant,
    }).session(session);
    assert(harvest, 404, "Harvest not found");
    if (harvest.status === "posted") return harvest;
    assert(
      harvest.status === "draft",
      409,
      "Only draft harvests can be posted",
    );
    assert(harvest.date <= new Date(), 409, "Harvest date is in the future");
    const product = await reference(
      Product,
      req.tenant,
      harvest.product,
      session,
    );
    await Product.updateOne(
      { _id: product._id, organization: req.tenant },
      [
        {
          $set: {
            stock: { $round: [{ $add: ["$stock", harvest.quantity] }, 3] },
          },
        },
      ],
      { session },
    );
    await Batch.create(
      [
        {
          organization: req.tenant,
          product: product._id,
          name: harvest.name,
          quantity: harvest.quantity,
          remaining: harvest.quantity,
          cost: harvest.cost,
          receivedAt: harvest.date,
          harvestDate: harvest.date,
          bestBefore: harvest.bestBefore,
          origin: harvest.origin,
          source: harvest._id,
          key: `harvest:${id}`,
        },
      ],
      { session },
    );
    await Movement.create(
      [
        {
          organization: req.tenant,
          product: product._id,
          quantity: harvest.quantity,
          reason: "Our harvest",
          source: harvest._id,
          key: `harvest:${id}`,
        },
      ],
      { session },
    );
    harvest.status = "posted";
    await harvest.save({ session });
    await activity(req, `Posted harvest ${harvest.name}`, session);
    return harvest;
  });
}

export function nextOccurrence(value, frequency) {
  const date = new Date(value);
  if (frequency === "monthly") {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const last = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    ).getUTCDate();
    date.setUTCDate(Math.min(day, last));
  } else
    date.setUTCDate(
      date.getUTCDate() + { daily: 1, weekly: 7, fortnightly: 14 }[frequency],
    );
  return date;
}
export async function generateRecurring(req, id) {
  return locked(req, async (session) => {
    const requestKey = req.get("Idempotency-Key");
    assert(
      requestKey && requestKey.length <= 100,
      400,
      "An Idempotency-Key is required",
    );
    const existing = await Document.findOne({
      organization: req.tenant,
      requestKey: `recurring-request:${requestKey}`,
    }).session(session);
    if (existing) {
      assert(
        String(existing.recurring) === id,
        409,
        "Request key already used",
      );
      return existing;
    }
    const recurring = await Recurring.findOne({
      _id: id,
      organization: req.tenant,
    }).session(session);
    assert(recurring, 404, "Recurring order not found");
    assert(recurring.status === "active", 409, "Schedule is not active");
    assert(
      recurring.nextDate <= new Date(),
      409,
      "The next occurrence is not due yet",
    );
    assert(
      !recurring.endDate || recurring.nextDate <= recurring.endDate,
      409,
      "Schedule has ended",
    );
    const key = `recurring-request:${requestKey}`;
    const customer = await reference(
      Contact,
      req.tenant,
      recurring.customer,
      session,
      { kind: "customer" },
    );
    const lines = [];
    for (const line of recurring.lines) {
      const product = await reference(
        Product,
        req.tenant,
        line.product,
        session,
      );
      lines.push({
        product: product._id,
        name: product.name,
        unit: product.unit,
        quantity: line.quantity,
        price: await sellingPrice(
          req.tenant,
          product,
          customer._id,
          recurring.nextDate,
          session,
        ),
      });
    }
    const [doc] = await Document.create(
      [
        {
          organization: req.tenant,
          kind: "order",
          number: await nextNumber("order",req.tenant,new Date(),session),
          contact: customer._id,
          contactName: customer.name,
          lines,
          currency: (await Organization.findById(req.tenant).session(session)).currency,
          total: totalFor(lines),
          date: new Date(),
          deliveryDate: recurring.nextDate,
          status: "draft",
          notes: recurring.notes,
          requestKey: key,
          recurring: recurring._id,
        },
      ],
      { session },
    );
    recurring.nextDate = nextOccurrence(
      recurring.nextDate,
      recurring.frequency,
    );
    if (recurring.endDate && recurring.nextDate > recurring.endDate)
      recurring.status = "cancelled";
    await recurring.save({ session });
    await activity(
      req,
      `Generated ${doc.number} from ${recurring.name}`,
      session,
    );
    return doc;
  });
}

export async function creditBalance(tenant, customer, session) {
  const rows = await Ledger.find({ organization: tenant, customer }).session(
    session,
  );
  return rows.reduce(
    (s, r) => s + (r.type === "credit" ? r.amount : -r.amount),
    0,
  );
}
export async function creditOperation(req) {
  return locked(req, async (session) => {
    const { customer, amount, type, invoice, notes } = req.body;
    await reference(Contact, req.tenant, customer, session, {
      kind: "customer",
    });
    const key = req.get("Idempotency-Key");
    assert(key && key.length <= 100, 400, "An Idempotency-Key is required");
    const hash = createHash("sha256")
      .update(JSON.stringify(req.body))
      .digest("hex");
    const prior = await Ledger.findOne({
      organization: req.tenant,
      key,
    }).session(session);
    if (prior) {
      assert(
        prior.requestHash === hash,
        409,
        "Request key already used for different data",
      );
      return prior;
    }
    if (type !== "credit")
      assert(
        (await creditBalance(req.tenant, customer, session)) >= amount,
        409,
        "Insufficient customer credit",
      );
    if (type === "application") {
      const doc = await reference(Document, req.tenant, invoice, session, {
        contact: customer,
        kind: "invoice",
        status: { $in: ["issued", "confirmed", "partial"] },
      });
      assert(
        amount <= doc.total - doc.paid,
        400,
        "Credit exceeds the invoice balance",
      );
      doc.paid += amount;
      doc.credited = (doc.credited || 0) + amount;
      doc.status = doc.paid === doc.total ? "paid" : "partial";
      await doc.save({ session });
      await Payment.create(
        [
          {
            organization: req.tenant,
            invoice: doc._id,
            amount,
            currency: doc.currency,
            key: `credit:${key}`,
            method: "credit",
          },
        ],
        { session },
      );
    }
    const [entry] = await Ledger.create(
      [
        {
          organization: req.tenant,
          customer,
          type,
          amount,
          currency: type === "application"
            ? (await Document.findById(invoice).session(session))?.currency
            : (await Organization.findById(req.tenant).session(session))?.currency,
          invoice: type === "application" ? invoice : undefined,
          notes,
          requestHash: hash,
          key,
        },
      ],
      { session },
    );
    await activity(req, `Customer credit ${type} recorded`, session);
    return entry;
  });
}
