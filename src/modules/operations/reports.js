import { Router } from "express";
import { z } from "zod";
import {
  Document,
  Expense,
  Movement,
  Product,
  Payment,
  Organization,
} from "../../models/index.js";
import { Batch, Timesheet, DeliveryRun } from "../../models/operations.js";
import { businessDay,dayStart,addDays } from "./calendar.js";
import { assert } from "../../utils/errors.js";
const router = Router();
const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
router.get("/summary", async (req, res) => {
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const now = new Date(),org=await Organization.findById(req.tenant),zone=org?.timezone||"UTC",today=businessDay(now,zone);
  const startText = day.parse(
    req.query.start ||
      `${today.slice(0,7)}-01`,
  );
  const endText = day.parse(req.query.end || today);
  const start = dayStart(startText,zone), end = new Date(dayStart(addDays(endText,1),zone).getTime()-1);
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
    deliveryRuns,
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
    DeliveryRun.find({organization:req.tenant,reversedAt:{$exists:false},date:range}),
  ]);
  const runOrderIds=new Set(deliveryRuns.map(r=>String(r.order)));
  const legacyOrders=orders.filter(o=>!runOrderIds.has(String(o._id)));
  const lineRevenue=l=>l.enteredPrice!=null&&l.enteredQuantity!=null?Math.round(l.enteredPrice*l.enteredQuantity):Math.round(l.quantity*l.price);
  const revenue=deliveryRuns.reduce((s,r)=>s+r.lines.reduce((n,l)=>n+lineRevenue(l),0),0)+sum(legacyOrders,"total");
  const missingCost=deliveryRuns.filter(r=>r.lines.some(l=>l.costTotal==null)).length+legacyOrders.filter(o=>o.lines.some(l=>l.costTotal==null)).length;
  const cogs=deliveryRuns.reduce((s,r)=>s+r.lines.reduce((a,l)=>a+(l.costTotal||0),0),0)+legacyOrders.reduce((s,o)=>s+o.lines.reduce((a,l)=>a+(l.costTotal||0),0),0);
  const expenseTotal = sum(expenses, "amount"),
    payrollTotal = sum(payroll, "amount");
  const writeOffs = movements
    .filter((m) => m.quantity < 0 && m.reason.startsWith("Write-off:"))
    .reduce((s, m) => s + (m.costTotal || 0), 0);
  const productsSales = new Map(),
    customersSales = new Map();
  const salesEntries=[...deliveryRuns.map(run=>({order:run.order,contact:run.contact,contactName:run.contactName,total:run.lines.reduce((n,l)=>n+lineRevenue(l),0),lines:run.lines})),...legacyOrders.map(order=>({order:order._id,contact:order.contact,contactName:order.contactName,total:order.total,lines:order.lines}))];
  for (const order of salesEntries) {
    const customer = customersSales.get(String(order.contact)) || {
      id: order.contact,
      name: order.contactName,
      orders: 0,
      orderIds: new Set(),
      revenue: 0,
    };
    customer.orderIds.add(String(order.order));
    customer.orders=customer.orderIds.size;
    customer.revenue += order.total;
    customersSales.set(String(order.contact), customer);
    for (const line of order.lines) {
      const key = `${line.product}:${line.unit}`,
        row = productsSales.get(key) || {
          id: line.product,
          name: line.name,
          unit: line.salesUnit || line.unit,
          quantity: 0,
          revenue: 0,
          cogs: 0,
        };
      row.quantity = Math.round((row.quantity + (line.enteredQuantity ?? line.quantity)) * 1000) / 1000;
      row.revenue += lineRevenue(line);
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
  for (let key=startText;key<=endText;key=addDays(key,1)) {
    const dayRuns=deliveryRuns.filter(r=>businessDay(r.date,zone)===key);
    const dayLegacyOrders=legacyOrders.filter(o=>businessDay(o.fulfilledAt||o.date,zone)===key);
    const dayOrders=new Set([...dayRuns.map(r=>String(r.order)),...dayLegacyOrders.map(o=>String(o._id))]);
    daily.push({
      date: key,
      orders: dayOrders.size,
      revenue: dayRuns.reduce((s,r)=>s+r.lines.reduce((n,l)=>n+lineRevenue(l),0),0)+sum(dayLegacyOrders,"total"),
      purchases: purchases.filter(
        (p) => businessDay(p.date,zone) === key,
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
        `Recorded un-reversed delivery runs by ${zone} business date, captured FIFO receipt/harvest costs, active expenses, approved shift costs by end date, and explicit stock write-offs. Excludes tax, depreciation, financing and accrual adjustments. Historical orders without captured costs show unknown margins.`,
    },
  });
});
export default router;
