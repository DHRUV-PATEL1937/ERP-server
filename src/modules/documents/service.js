import { Batch } from "../../models/operations.js";
import { consumeBatches } from "../operations/stock.js";
import { sellingPrice } from "../operations/pricing.js";
import mongoose from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import {
  Product,
  Contact,
  Document,
  Movement,
  Payment,
  Activity,
  Organization,
} from "../../models/index.js";
import { assert } from "../../utils/errors.js";
export const totalFor = (lines) => {
  const total = lines.reduce(
    (sum, l) =>
      sum + Math.round((l.price * Math.round(l.quantity * 1000)) / 1000),
    0,
  );
  assert(
    Number.isSafeInteger(total) && total <= 1000000000000,
    400,
    "Document amount exceeds the supported limit",
  );
  return total;
};
export const identityFor = (record) => Object.fromEntries(
  ["name", "legalName", "abn", "address", "phone", "email", "documentTerms"].map(key => [key, record?.[key] || ""]),
);
export const contactFor = (record) => Object.fromEntries(
  ["name", "abn", "address", "phone", "email"].map(key => [key, record?.[key] || ""]),
);
export async function transaction(fn) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => fn(session));
  } finally {
    await session.endSession();
  }
}
export async function activity(req, message, session) {
  await Activity.create(
    [{ organization: req.tenant, actor: req.user.name, message }],
    { session },
  );
}
export async function createDocument(req, kind) {
  const requestHash = createHash("sha256")
    .update(JSON.stringify(req.body))
    .digest("hex");
  const key = req.get("Idempotency-Key");
  assert(key && key.length <= 100, 400, "An Idempotency-Key is required");
  return transaction(async (session) => {
    const organization = await Organization.findById(req.tenant).session(session);
    const existing = await Document.findOne({
      organization: req.tenant,
      kind,
      requestKey: key,
    }).session(session);
    if (existing) {
      assert(
        existing.requestHash === requestHash,
        409,
        "Request key was already used for different data",
      );
      return existing;
    }
    const contact = await Contact.findOne({
      _id: req.body.contact,
      organization: req.tenant,
      archived: false,
      kind: ["purchase", "vendor-invoice"].includes(kind)
        ? "supplier"
        : "customer",
    }).session(session);
    assert(contact, 400, "Choose an active contact from your organization");
    const lines = [];
    const seen = new Set();
    for (const l of req.body.lines) {
      assert(!seen.has(l.product), 400, "Combine duplicate product lines");
      seen.add(l.product);
      const p = await Product.findOne({
        _id: l.product,
        organization: req.tenant,
        archived: false,
      }).session(session);
      assert(p, 400, "Product is unavailable");
      const price = ["purchase", "vendor-invoice"].includes(kind)
        ? (l.price ?? p.cost)
        : await sellingPrice(
            req.tenant,
            p,
            contact._id,
            new Date(req.body.deliveryDate || req.body.date || Date.now()),
            session,
          );
      lines.push({
        product: p._id,
        name: p.name,
        unit: p.unit,
        quantity: l.quantity,
        price,
        taxRate: p.taxRate ?? 0,
      });
    }
    const data = {
      organization: req.tenant,
      kind,
      number: `${kind.toUpperCase()}-${randomUUID().slice(0, 8).toUpperCase()}`,
      contact: contact._id,
      contactName: contact.name,
      lines,
      currency: organization.currency,
      total: totalFor(lines),
      date: req.body.date || new Date(),
      dueDate: req.body.dueDate,
      deliveryDate: req.body.deliveryDate || req.body.date || new Date(),
      notes: req.body.notes,
      printIdentity: identityFor(organization),
      printContact: contactFor(contact),
      requestKey: key,
      requestHash,
    };
    const [doc] = await Document.create([data], { session });
    await activity(req, `Created ${doc.number}`, session);
    return doc;
  });
}
export async function transition(req) {
  return transaction(async (session) => {
    const doc = await Document.findOne({
      _id: req.params.id,
      organization: req.tenant,
    }).session(session);
    assert(doc, 404, "Record not found");
    if (req.customer) {
      assert(doc.kind === "order" && String(doc.contact) === String(req.customer._id) && doc.status === "draft" && req.body.action === "cancelled", 409, "Only your unconfirmed orders can be cancelled");
    }
    const action = req.body?.action;
    if (doc.kind === "quote" && action === "confirmed")
      assert(
        !doc.dueDate || doc.dueDate >= new Date(),
        409,
        "This quote has expired",
      );
    const transitions = {
      draft: ["confirmed", "cancelled"],
      confirmed:
        doc.kind === "purchase" ? ["cancelled"] : ["fulfilled", "cancelled"],
    };
    assert(
      transitions[doc.status]?.includes(action),
      409,
      "This status transition is not allowed",
    );
    assert(
      !["invoice", "vendor-invoice"].includes(doc.kind) ||
        action === "confirmed",
      409,
      "Issued invoices cannot be changed",
    );
    if (action === "fulfilled") {
      assert(doc.kind === "order", 409, "Only orders can be fulfilled");
      for (const l of doc.lines) {
        const p = await Product.findOneAndUpdate(
          {
            _id: l.product,
            organization: req.tenant,
            stock: { $gte: l.quantity },
          },
          [
            {
              $set: {
                stock: { $round: [{ $subtract: ["$stock", l.quantity] }, 3] },
              },
            },
          ],
          { session, new: true },
        );
        assert(p, 409, `Insufficient stock for ${l.name}`);
        l.costTotal = await consumeBatches(req.tenant, p, l.quantity, session);
        await Movement.create(
          [
            {
              organization: req.tenant,
              product: l.product,
              quantity: -l.quantity,
              reason: "Order fulfillment",
              source: doc._id,
              key: `fulfill:${doc._id}`,
            },
          ],
          { session },
        );
      }
    }
    if (action === "fulfilled") doc.fulfilledAt = new Date();
    doc.status = action;
    await doc.save({ session });
    await activity(req, `${doc.number}: ${action}`, session);
    return doc;
  });
}
export async function receive(req) {
  const key = req.get("Idempotency-Key");
  assert(key, 400, "An Idempotency-Key is required");
  return transaction(async (session) => {
    const doc = await Document.findOne({
      _id: req.params.id,
      organization: req.tenant,
      kind: "purchase",
    }).session(session);
    assert(doc, 404, "Purchase order not found");
    const prior = await Movement.findOne({
      organization: req.tenant,
      key: `receive:${key}`,
    }).session(session);
    if (prior) {
      assert(
        String(prior.source) === String(doc._id),
        409,
        "Key already used for another receipt",
      );
      return doc;
    }
    assert(
      ["confirmed", "partial"].includes(doc.status),
      409,
      "Confirm this purchase order before receiving",
    );
    const rows = req.body.lines;
    assert(
      Array.isArray(rows) && rows.length > 0,
      400,
      "Receipt lines are required",
    );
    const seen = new Set();
    for (const row of rows) {
      assert(!seen.has(row.product), 400, "Duplicate receipt line");
      seen.add(row.product);
      const l = doc.lines.find((x) => String(x.product) === row.product);
      assert(
        l &&
          Number.isFinite(row.quantity) &&
          row.quantity > 0 &&
          Math.round(row.quantity * 1000) <=
            Math.round(l.quantity * 1000) - Math.round(l.received * 1000),
        400,
        "Invalid receipt quantity",
      );
      assert(
        Math.abs(row.quantity * 1000 - Math.round(row.quantity * 1000)) <
          0.00001,
        400,
        "Quantities support three decimal places",
      );
      l.received = Math.round((l.received + row.quantity) * 1000) / 1000;
      const bestBefore = row.bestBefore ? new Date(row.bestBefore) : undefined;
      assert(
        !bestBefore || Number.isFinite(+bestBefore),
        400,
        "Invalid best-before date",
      );
      await Batch.create(
        [
          {
            organization: req.tenant,
            product: l.product,
            name:
              row.batchName || `${doc.number}-${String(l.product).slice(-4)}`,
            quantity: row.quantity,
            remaining: row.quantity,
            cost: l.price,
            receivedAt: new Date(),
            bestBefore,
            origin: doc.contactName,
            source: doc._id,
            key: `receive:${key}`,
          },
        ],
        { session },
      );
      await Product.updateOne(
        { _id: l.product, organization: req.tenant },
        [
          {
            $set: {
              stock: { $round: [{ $add: ["$stock", row.quantity] }, 3] },
            },
          },
        ],
        { session },
      );
      await Movement.create(
        [
          {
            organization: req.tenant,
            product: l.product,
            quantity: row.quantity,
            reason: "Goods receipt",
            source: doc._id,
            key: `receive:${key}`,
          },
        ],
        { session },
      );
    }
    doc.status = doc.lines.every((l) => l.received === l.quantity)
      ? "received"
      : "partial";
    await doc.save({ session });
    await activity(req, `Received goods for ${doc.number}`, session);
    return doc;
  });
}
export async function invoice(req) {
  return transaction(async (session) => {
    const source = await Document.findOne({
      _id: req.params.id,
      organization: req.tenant,
      kind: { $in: ["order", "purchase", "quote"] },
    }).session(session);
    assert(source, 404, "Source not found");
    if (source.kind === "quote")
      assert(
        !source.dueDate || source.dueDate >= new Date(),
        409,
        "This quote has expired",
      );
    const kind =
      source.kind === "purchase"
        ? "vendor-invoice"
        : source.kind === "quote"
          ? "order"
          : "invoice";
    const existing = await Document.findOne({
      organization: req.tenant,
      source: source._id,
      kind,
    }).session(session);
    if (existing) return existing;
    if (source.kind === "purchase")
      assert(source.status === "received", 409, "Finish receiving this purchase before creating its supplier bill");
    assert(
      ["confirmed", "fulfilled", "received", "partial"].includes(source.status),
      409,
      "Confirm the source first",
    );
    const lines = source.lines.toObject().map(line => ({
      ...line,
      quantity: source.kind === "purchase" ? line.received : line.quantity,
    })).filter(line => line.quantity > 0);
    assert(lines.length, 409, "No received goods to bill");
    const organization = await Organization.findById(req.tenant).session(session);
    const contact = await Contact.findOne({ _id: source.contact, organization: req.tenant }).session(session);
    const [doc] = await Document.create(
      [
        {
          organization: req.tenant,
          kind,
          number: `${kind.toUpperCase()}-${randomUUID().slice(0, 8)}`,
          contact: source.contact,
          contactName: source.contactName,
          lines,
          currency: source.currency,
          total: totalFor(lines),
          status: kind === "order" ? "draft" : "issued",
          source: source._id,
          date: new Date(),
          deliveryDate: source.deliveryDate,
          dueDate: source.dueDate,
          printIdentity: identityFor(organization),
          printContact: contactFor(contact),
        },
      ],
      { session },
    );
    await activity(req, `Created ${doc.number} from ${source.number}`, session);
    return doc;
  });
}
export async function completeReceipt(req) {
  const reason = req.body?.reason;
  assert(typeof reason === "string" && reason.trim().length >= 3 && reason.length <= 1000, 400, "Explain why receiving is finished");
  return transaction(async session => {
    const doc = await Document.findOne({ _id: req.params.id, organization: req.tenant, kind: "purchase" }).session(session);
    assert(doc, 404, "Purchase order not found");
    if (doc.status === "received") return doc;
    assert(doc.status === "partial" && doc.lines.some(line => line.received > 0), 409, "Receive goods before finishing this purchase");
    doc.status = "received";
    doc.receiptClosedAt = new Date();
    doc.receiptCloseReason = reason.trim();
    await doc.save({ session });
    await activity(req, `Finished receiving ${doc.number}: ${doc.receiptCloseReason}`, session);
    return doc;
  });
}
export async function pay(req) {
  const key = req.get("Idempotency-Key");
  const amount = req.body?.amount;
  assert(
    key && Number.isSafeInteger(amount) && amount > 0,
    400,
    "A positive integer amount and Idempotency-Key are required",
  );
  return transaction(async (session) => {
    const prior = await Payment.findOne({
      organization: req.tenant,
      key,
    }).session(session);
    if (prior) {
      assert(
        String(prior.invoice) === req.params.id && prior.amount === amount,
        409,
        "Payment key already used",
      );
      return prior;
    }
    const doc = await Document.findOne({
      _id: req.params.id,
      organization: req.tenant,
      kind: { $in: ["invoice", "vendor-invoice"] },
      status: { $in: ["issued", "partial", "confirmed"] },
    }).session(session);
    assert(doc, 409, "Invoice is not payable");
    assert(
      amount <= doc.total - doc.paid,
      400,
      "Payment exceeds outstanding balance",
    );
    const [payment] = await Payment.create(
      [{ organization: req.tenant, invoice: doc._id, amount, currency: doc.currency, key }],
      { session },
    );
    doc.paid += amount;
    doc.status = doc.paid === doc.total ? "paid" : "partial";
    await doc.save({ session });
    await activity(req, `Payment recorded for ${doc.number}`, session);
    return payment;
  });
}
