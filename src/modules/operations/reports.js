import { Router } from "express";
import { z } from "zod";
import {
  Document,
  Expense,
  Movement,
  Product,
  Payment,
} from "../../models/index.js";
import { Batch, Timesheet } from "../../models/operations.js";
import { assert } from "../../utils/errors.js";
const router = Router();
const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
router.get("/summary", async (req, res) => {
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const now = new Date();
  const startText = day.parse(
    req.query.start ||
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
        .toISOString()
        .slice(0, 10),
  );
  const endText = day.parse(req.query.end || now.toISOString().slice(0, 10));
  const start = new Date(`${startText}T00:00:00.000Z`),
    end = new Date(`${endText}T23:59:59.999Z`);
  assert(
    Number.isFinite(+start) &&
      Number.isFinite(+end) &&
      end >= start &&
      (end - start) / 86400000 <= 366,
    400,
    "Select a valid period of up to one year",
  );
  const range = { $gte: start, $lte: end };
  const [
    orders,
    invoices,
    purchases,
    vendorInvoices,
    expenses,
    payroll,
    movements,
    products,
    batches,
    payments,
  ] = await Promise.all([
    Document.find({
      organization: req.tenant,
      kind: "order",
      status: "fulfilled",
      $or: [
        { fulfilledAt: range },
        { fulfilledAt: { $exists: false }, date: range },
      ],
    }),
    Document.find({
      organization: req.tenant,
      kind: "invoice",
      status: { $nin: ["draft", "cancelled"] },
      date: range,
    }),
    Document.find({ organization: req.tenant, kind: "purchase", date: range }),
    Document.find({
      organization: req.tenant,
      kind: "vendor-invoice",
      status: { $nin: ["draft", "cancelled"] },
      date: range,
    }),
    Expense.find({ organization: req.tenant, archived: false, date: range }),
    Timesheet.find({
      organization: req.tenant,
      status: "approved",
      end: range,
    }),
    Movement.find({ organization: req.tenant, createdAt: range }),
    Product.find({ organization: req.tenant, archived: false }),
    Batch.find({ organization: req.tenant, remaining: { $gt: 0 } }),
    Payment.find({ organization: req.tenant, createdAt: range }),
  ]);
  const revenue = sum(orders, "total");
  const missingCost = orders.filter((o) =>
    o.lines.some((l) => l.costTotal == null),
  ).length;
  const cogs = orders.reduce(
    (s, o) => s + o.lines.reduce((a, l) => a + (l.costTotal || 0), 0),
    0,
  );
  const expenseTotal = sum(expenses, "amount"),
    payrollTotal = sum(payroll, "amount");
  const writeOffs = movements
    .filter((m) => m.quantity < 0 && m.reason.startsWith("Write-off:"))
    .reduce((s, m) => s + (m.costTotal || 0), 0);
  const productsSales = new Map(),
    customersSales = new Map();
  for (const order of orders) {
    const customer = customersSales.get(String(order.contact)) || {
      id: order.contact,
      name: order.contactName,
      orders: 0,
      revenue: 0,
    };
    customer.orders++;
    customer.revenue += order.total;
    customersSales.set(String(order.contact), customer);
    for (const line of order.lines) {
      const key = `${line.product}:${line.unit}`,
        row = productsSales.get(key) || {
          id: line.product,
          name: line.name,
          unit: line.unit,
          quantity: 0,
          revenue: 0,
          cogs: 0,
        };
      row.quantity = Math.round((row.quantity + line.quantity) * 1000) / 1000;
      row.revenue += Math.round(line.quantity * line.price);
      row.cogs += line.costTotal || 0;
      productsSales.set(key, row);
    }
  }
  const suppliers = new Map();
  for (const po of purchases) {
    const row = suppliers.get(String(po.contact)) || {
      id: po.contact,
      name: po.contactName,
      orders: 0,
      ordered: 0,
      received: 0,
      value: 0,
    };
    row.orders++;
    row.value += po.total;
    row.ordered += po.lines.length;
    row.received += po.lines.reduce(
      (s, l) => s + (l.quantity ? l.received / l.quantity : 0),
      0,
    );
    suppliers.set(String(po.contact), row);
  }
  const daily = [];
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    const dayOrders = orders.filter(
      (o) => (o.fulfilledAt || o.date).toISOString().slice(0, 10) === key,
    );
    daily.push({
      date: key,
      orders: dayOrders.length,
      revenue: sum(dayOrders, "total"),
      purchases: purchases.filter(
        (p) => p.date.toISOString().slice(0, 10) === key,
      ).length,
    });
  }
  const stockValue = products.reduce((total, p) => {
    const tracked = batches.filter((b) => String(b.product) === String(p._id));
    const trackedQty = tracked.reduce((s, b) => s + b.remaining, 0);
    return (
      total +
      tracked.reduce((s, b) => s + Math.round(b.remaining * b.cost), 0) +
      Math.round(Math.max(0, p.stock - trackedQty) * p.cost)
    );
  }, 0);
  const allLiabilities = await Document.find({
    organization: req.tenant,
    kind: { $in: ["invoice", "vendor-invoice"] },
    status: { $nin: ["draft", "cancelled"] },
  });
  res.json({
    data: {
      start: startText,
      end: endText,
      revenue,
      cogs: missingCost ? null : cogs,
      missingCostOrders: missingCost,
      grossProfit: missingCost ? null : revenue - cogs,
      grossMargin:
        missingCost || !revenue ? null : ((revenue - cogs) / revenue) * 100,
      expenses: expenseTotal,
      payroll: payrollTotal,
      writeOffs,
      operatingResult: missingCost
        ? null
        : revenue - cogs - expenseTotal - payrollTotal - writeOffs,
      invoiced: sum(invoices, "total"),
      vendorInvoiced: sum(vendorInvoices, "total"),
      stockValue,
      cashReceipts: payments
        .filter(
          (p) =>
            p.method !== "credit" &&
            allLiabilities.find(
              (i) =>
                String(i._id) === String(p.invoice) && i.kind === "invoice",
            ),
        )
        .reduce((s, p) => s + p.amount, 0),
      daily,
      products: [...productsSales.values()],
      customers: [...customersSales.values()],
      suppliers: [...suppliers.values()].map((s) => ({
        ...s,
        fillRate: s.ordered ? (s.received / s.ordered) * 100 : null,
      })),
      liabilities: allLiabilities.filter(
        (i) => i.kind === "vendor-invoice" && i.total > i.paid,
      ),
      receivables: allLiabilities.filter(
        (i) => i.kind === "invoice" && i.total > i.paid,
      ),
      stock: products.map((p) => ({
        ...p.toObject(),
        low: p.stock <= p.reorderLevel,
      })),
      definition:
        "Fulfilled sales by fulfillment date, FIFO receipt/harvest costs, active expenses, approved shift costs by end date, and explicit stock write-offs. Excludes tax, depreciation, financing and accrual adjustments. UTC periods. Historical orders without captured costs show unknown margins.",
    },
  });
});
export default router;
