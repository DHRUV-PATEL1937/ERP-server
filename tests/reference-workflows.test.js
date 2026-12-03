import {runRecurringOnce} from '../src/jobs/recurring.js';
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  Organization,
  User,
  Product,
  Document,
  Movement,
} from "../src/models/index.js";
import { Batch, Recurring, Timesheet } from "../src/models/operations.js";
import { nextOccurrence } from "../src/modules/operations/service.js";
let db,
  app,
  token,
  viewer,
  manager,
  other,
  product,
  customer,
  supplier,
  offer,
  window,
  purchase,
  harvest;
const today = new Date().toISOString().slice(0, 10),
  at = (day, time = "00:00:00.000") => `${day}T${time}Z`;
const dayOffset = (n) =>
  new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const headers = (t) => ({ Authorization: `Bearer ${t}` });
const post = (path, body, t = token, key = crypto.randomUUID()) =>
  request(app)
    .post(`/api/v1${path}`)
    .set({ ...headers(t), "Idempotency-Key": key })
    .send(body);
const get = (path, t = token) =>
  request(app).get(`/api/v1${path}`).set(headers(t));
const patch = (path, body, t = token) =>
  request(app).patch(`/api/v1${path}`).set(headers(t)).send(body);
beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET =
    "reference-workflow-test-secret-more-than-32-characters";
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(db.getUri());
  app = createApp();
  const hash = await bcrypt.hash("Test-Password-123", 4);
  const org = await Organization.create({ name: "Reference Farm" }),
    org2 = await Organization.create({ name: "Other Farm" });
  for (const [email, role, organization] of [
    ["admin@ref.test", "admin", org._id],
    ["viewer@ref.test", "viewer", org._id],
    ["manager@ref.test", "manager", org._id],
    ["other@ref.test", "admin", org2._id],
  ])
    await User.create({
      name: email,
      email,
      role,
      organization,
      passwordHash: hash,
    });
  const tokens = [];
  for (const email of [
    "admin@ref.test",
    "viewer@ref.test",
    "manager@ref.test",
    "other@ref.test",
  ])
    tokens.push(
      (await post("/auth/login", { email, password: "Test-Password-123" })).body
        .data.token,
    );
  [token, viewer, manager, other] = tokens;
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  product = (
    await post("/products", {
      name: "Reference carrots",
      sku: "REF-CAR",
      price: 1300,
      cost: 900,
      category: "Vegetables",
    })
  ).body.data;
  customer = (await post("/customers", { name: "Reference Kitchen" })).body
    .data;
  supplier = (await post("/suppliers", { name: "Reference Farm Supplier" }))
    .body.data;
}, 180000);
afterAll(async () => {
  await mongoose.disconnect();
  await db?.stop();
});
describe("reference catalogue and procurement", () => {
  it("creates/renames categories and safely protects in-use categories", async () => {
    const c = (await post("/categories", { name: "Vegetables" })).body.data;
    expect(c.name).toBe("Vegetables");
    const result = await patch(`/categories/${c._id}`, {
      name: "Root vegetables",
    });
    expect(result.status).toBe(200);
    expect((await Product.findById(product._id)).category).toBe(
      "Root vegetables",
    );
    expect(
      (
        await request(app)
          .delete(`/api/v1/categories/${c._id}`)
          .set(headers(token))
      ).status,
    ).toBe(409);
  });
  it("creates supplier offers and rejects cross-tenant references", async () => {
    offer = (
      await post("/supplier-offers", {
        product: product._id,
        supplier: supplier._id,
        price: 700,
        packQuantity: 2,
        minimumQuantity: 2,
        preferred: true,
      })
    ).body.data;
    expect(offer.price).toBe(700);
    expect(
      (
        await post(
          "/supplier-offers",
          { product: product._id, supplier: supplier._id, price: 1 },
          other,
        )
      ).status,
    ).toBe(400);
    expect((await get("/supplier-offers", other)).body.data).toEqual([]);
  });
  it("consolidates delivery demand and raises purchases once", async () => {
    const order = (
      await post("/orders", {
        contact: customer._id,
        deliveryDate: at(today),
        lines: [{ product: product._id, quantity: 3 }],
      })
    ).body.data;
    await post(`/documents/${order._id}/transition`, { action: "confirmed" });
    window = (
      await post("/buying-windows", {
        name: "Today delivery",
        start: at(today),
        end: at(today, "23:59:59.999"),
      })
    ).body.data;
    const demand = await get(`/buying-windows/${window._id}/demand`);
    expect(demand.body.data.rows[0].demand).toBe(3);
    expect(
      (
        await post(`/buying-windows/${window._id}/purchase`, {
          lines: [{ product: product._id, offer: offer._id, quantity: 3 }],
        })
      ).status,
    ).toBe(400);
    const body = {
      lines: [{ product: product._id, offer: offer._id, quantity: 4 }],
    };
    const result = await post(`/buying-windows/${window._id}/purchase`, body);
    expect(result.status).toBe(200);
    purchase = result.body.data[0];
    expect(purchase.total).toBe(2800);
    expect(purchase.printIdentity.name).toBeTruthy();
    expect(purchase.printContact.name).toBeTruthy();
    expect(purchase.lines[0].taxRate).toBe(0);
    expect(
      (await post(`/buying-windows/${window._id}/purchase`, body)).body.data[0]
        ._id,
    ).toBe(purchase._id);
    expect(
      (await get(`/buying-windows/${window._id}/demand`, other)).status,
    ).toBe(404);
  });
  it("receives into batches and captures FIFO costs on fulfillment", async () => {
    expect(
      (
        await post(`/documents/${purchase._id}/transition`, {
          action: "confirmed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(`/documents/${purchase._id}/receive`, {
          lines: [
            { product: product._id, quantity: 4, bestBefore: at(dayOffset(7)) },
          ],
        })
      ).status,
    ).toBe(200);
    const batch = await Batch.findOne({ source: purchase._id });
    expect(batch.remaining).toBe(4);
    const order = await Document.findOne({
      kind: "order",
      contact: customer._id,
      status: "confirmed",
    });
    expect(
      (
        await post(`/documents/${order._id}/transition`, {
          action: "fulfilled",
        })
      ).status,
    ).toBe(200);
    const saved = await Document.findById(order._id);
    expect(saved.lines[0].costTotal).toBe(2100);
    expect((await Batch.findById(batch._id)).remaining).toBe(1);
    expect(
      (await post(`/buying-windows/${window._id}/state`, { status: "closed" }))
        .status,
    ).toBe(200);
  });
  it("posts harvest once and prevents expired batch fulfillment", async () => {
    const p = (
      await post("/products", {
        name: "Basil harvest",
        sku: "BAS-H",
        price: 2000,
        cost: 800,
      })
    ).body.data;
    harvest = (
      await post("/harvest", {
        name: "Field A basil",
        product: p._id,
        date: at(dayOffset(-3)),
        bestBefore: at(dayOffset(-1)),
        quantity: 2,
        cost: 500,
        origin: "Field A",
      })
    ).body.data;
    expect((await post(`/harvest/${harvest._id}/post`, {})).status).toBe(200);
    expect((await post(`/harvest/${harvest._id}/post`, {})).status).toBe(200);
    expect((await Product.findById(p._id)).stock).toBe(2);
    const order = (
      await post("/orders", {
        contact: customer._id,
        lines: [{ product: p._id, quantity: 1 }],
      })
    ).body.data;
    await post(`/documents/${order._id}/transition`, { action: "confirmed" });
    expect(
      (
        await post(`/documents/${order._id}/transition`, {
          action: "fulfilled",
        })
      ).status,
    ).toBe(409);
    expect((await Product.findById(p._id)).stock).toBe(2);
  });
  it("records batch write-offs once and retains movement costs", async () => {
    const batch = await Batch.findOne({ source: harvest._id });
    const key = crypto.randomUUID();
    const body = { quantity: 2, notes: "Expired batch recorded as waste" };
    expect(
      (await post(`/freshness/${batch._id}/write-off`, body, token, key))
        .status,
    ).toBe(200);
    expect(
      (await post(`/freshness/${batch._id}/write-off`, body, token, key))
        .status,
    ).toBe(200);
    expect((await Product.findById(batch.product)).stock).toBe(0);
    expect(await Movement.countDocuments({ key: `waste:${key}` })).toBe(1);
    expect((await Movement.findOne({ key: `waste:${key}` })).costTotal).toBe(
      1000,
    );
  });
});
describe("reference sales, pricing, credits and schedules", () => {
  it("uses effective customer pricing and rejects overlapping rules", async () => {
    const body = {
      product: product._id,
      start: at(dayOffset(-5)),
      end: at(dayOffset(30), "23:59:59.999"),
      price: 1200,
    };
    expect((await post("/pricing", body)).status).toBe(200);
    expect((await post("/pricing", body)).status).toBe(409);
    expect(
      (await post("/pricing", { ...body, customer: customer._id, price: 1100 }))
        .status,
    ).toBe(200);
    const order = (
      await post("/orders", {
        contact: customer._id,
        lines: [{ product: product._id, quantity: 1 }],
      })
    ).body.data;
    expect(order.total).toBe(1100);
  });
  it("edits only unchanged drafts and preserves confirmed prices", async () => {
    const body = {
      contact: customer._id,
      lines: [{ product: product._id, quantity: 1 }],
    };
    let order = (await post("/orders", body)).body.data;
    const edit = await patch(`/documents/${order._id}`, {
      ...body,
      lines: [{ product: product._id, quantity: 2 }],
      expectedUpdatedAt: order.updatedAt,
    });
    expect(edit.status).toBe(200);
    expect(edit.body.data.total).toBe(2200);
    expect(
      (
        await patch(`/documents/${order._id}`, {
          ...body,
          expectedUpdatedAt: order.updatedAt,
        })
      ).status,
    ).toBe(409);
    order = edit.body.data;
    await post(`/documents/${order._id}/transition`, { action: "confirmed" });
    await patch(`/products/${product._id}`, { price: 9999 });
    expect((await Document.findById(order._id)).total).toBe(2200);
    expect(
      (
        await patch(`/documents/${order._id}`, {
          ...body,
          expectedUpdatedAt: order.updatedAt,
        })
      ).status,
    ).toBe(409);
  });
  it("converts quotes once and rejects expired quotes", async () => {
    const body = {
      contact: customer._id,
      lines: [{ product: product._id, quantity: 1 }],
      dueDate: at(dayOffset(2)),
    };
    const quote = (await post("/quotes", body)).body.data;
    await post(`/documents/${quote._id}/transition`, { action: "confirmed" });
    const first = (await post(`/documents/${quote._id}/invoice`, {})).body.data;
    expect(first.kind).toBe("order");
    expect(
      (await post(`/documents/${quote._id}/invoice`, {})).body.data._id,
    ).toBe(first._id);
    const expired = (
      await post("/quotes", { ...body, dueDate: at(dayOffset(-1)) })
    ).body.data;
    expect(
      (
        await post(`/documents/${expired._id}/transition`, {
          action: "confirmed",
        })
      ).status,
    ).toBe(409);
  });
  it("generates each due recurrence once, advances and pauses", async () => {
    const schedule = (
      await post("/recurring-orders", {
        name: "Weekly kitchen",
        customer: customer._id,
        frequency: "weekly",
        nextDate: at(today),
        lines: [{ product: product._id, quantity: 1 }],
      })
    ).body.data;
    const key = crypto.randomUUID();
    const result = await post(
      `/recurring-orders/${schedule._id}/generate`,
      {},
      token,
      key,
    );
    expect(result.status).toBe(200);
    expect(
      (await post(`/recurring-orders/${schedule._id}/generate`, {}, token, key))
        .body.data._id,
    ).toBe(result.body.data._id);
    expect(
      (await Recurring.findById(schedule._id)).nextDate
        .toISOString()
        .slice(0, 10),
    ).toBe(dayOffset(7));
    expect(
      (await post(`/recurring-orders/${schedule._id}/generate`, {})).status,
    ).toBe(409);
    await post(`/recurring-orders/${schedule._id}/state`, { status: "paused" });
    expect(
      (await post(`/recurring-orders/${schedule._id}/generate`, {})).status,
    ).toBe(409);
    expect(
      nextOccurrence(new Date("2026-01-31T00:00:00Z"), "monthly")
        .toISOString()
        .slice(0, 10),
    ).toBe("2026-02-28");
  });
  it('runs the configured scheduler workflow without duplicating an occurrence',async()=>{const schedule=(await post('/recurring-orders',{name:'Automated daily run',customer:customer._id,frequency:'daily',nextDate:at(today),lines:[{product:product._id,quantity:1}]})).body.data;await runRecurringOnce();await runRecurringOnce();expect(await Document.countDocuments({recurring:schedule._id})).toBe(1);expect((await Recurring.findById(schedule._id)).nextDate.toISOString().slice(0,10)).toBe(dayOffset(1));});
  it("reconciles credits, invoice allocation and refunds with retry protection", async () => {
    const invoice = (
      await post("/invoices", {
        contact: customer._id,
        lines: [{ product: product._id, quantity: 1 }],
      })
    ).body.data;
    await post(`/documents/${invoice._id}/transition`, { action: "confirmed" });
    const key = crypto.randomUUID(),
      body = {
        customer: customer._id,
        type: "credit",
        amount: 1000,
        notes: "Bank deposit",
      };
    expect((await post("/credits", body, token, key)).status).toBe(200);
    expect((await post("/credits", body, token, key)).status).toBe(200);
    expect(
      (await post("/credits", { ...body, amount: 900 }, token, key)).status,
    ).toBe(409);
    expect(
      (
        await post("/credits", {
          customer: customer._id,
          type: "application",
          invoice: invoice._id,
          amount: 600,
        })
      ).status,
    ).toBe(200);
    const saved = await Document.findById(invoice._id);
    expect(saved.paid).toBe(600);
    expect(saved.credited).toBe(600);
    expect(
      (
        await post("/credits", {
          customer: customer._id,
          type: "refund",
          amount: 500,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post("/credits", {
          customer: customer._id,
          type: "refund",
          amount: 100,
        })
      ).status,
    ).toBe(200);
    const account = (await get("/credits")).body.data.find(
      (r) => r.customer === customer._id,
    );
    expect(account.credit).toBe(300);
    expect(account.outstanding).toBe(500);
    expect((await post("/credits", body, viewer)).status).toBe(403);
    expect((await post("/credits", body, other)).status).toBe(400);
  });
});
describe("people, reports, administration and lists", () => {
  it("stores validated product photos with tenant-scoped access", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
      "base64",
    );
    const upload = await request(app)
      .put(`/api/v1/product-images/${product._id}`)
      .set({ ...headers(token), "Content-Type": "image/png" })
      .send(png);
    expect(upload.status).toBe(200);
    const image = (await get(`/product-images/${product._id}`)).body.data;
    expect(image.contentType).toBe("image/png");
    expect(image.base64).toBe(png.toString("base64"));
    expect(
      (await get(`/product-images/${product._id}`, other)).body.data,
    ).toBeNull();
    expect(
      (
        await request(app)
          .put(`/api/v1/product-images/${product._id}`)
          .set({ ...headers(viewer), "Content-Type": "image/png" })
          .send(png)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .put(`/api/v1/product-images/${product._id}`)
          .set({ ...headers(token), "Content-Type": "image/png" })
          .send(Buffer.from("this is not a valid PNG signature"))
      ).status,
    ).toBe(400);
    const review = await get("/photo-review");
    expect(review.body.data.some((p) => p._id === product._id)).toBe(false);
  });
  it("validates effective pay rates, overlap and approval snapshots", async () => {
    const employee = (await post("/employees", { name: "Reference Employee" }))
      .body.data;
    const rate = {
      employee: employee._id,
      start: at(dayOffset(-10)),
      hourlyRate: 2000,
    };
    expect((await post("/pay-rates", rate)).status).toBe(200);
    expect((await post("/pay-rates", rate)).status).toBe(409);
    expect((await get("/pay-rates", manager)).status).toBe(403);
    const shift = {
      employee: employee._id,
      start: at(dayOffset(-1), "08:00:00.000"),
      end: at(dayOffset(-1), "16:00:00.000"),
      breakMinutes: 30,
    };
    const result = await post("/timesheets", shift);
    expect(result.status).toBe(200);
    expect(result.body.data.minutes).toBe(450);
    expect(result.body.data.amount).toBe(15000);
    expect((await post("/timesheets", shift)).status).toBe(409);
    expect(
      (
        await post(`/timesheets/${result.body.data._id}/state`, {
          status: "approved",
        })
      ).status,
    ).toBe(200);
    expect(
      (await patch(`/timesheets/${result.body.data._id}`, shift)).status,
    ).toBe(409);
    expect((await Timesheet.findById(result.body.data._id)).amount).toBe(15000);
  });
  it("reports real fulfilled revenue, costs and stock losses", async () => {
    const result = await get(
      `/reports/summary?start=${dayOffset(-5)}&end=${today}`,
    );
    expect(result.status).toBe(200);
    const report = result.body.data;
    expect(report.revenue).toBe(3900);
    expect(report.cogs).toBe(2100);
    expect(report.grossProfit).toBe(1800);
    expect(report.writeOffs).toBe(1000);
    expect(report.payroll).toBe(15000);
    expect(report.operatingResult).toBe(-14200);
    expect(
      (await get(`/reports/summary?start=${dayOffset(-5)}&end=${today}`, other))
        .body.data.revenue,
    ).toBe(0);
  });
  it("supports sorted lists, lookups and related record navigation", async () => {
    const r = await get("/products?sort=name&direction=asc&limit=1");
    expect(r.body.data[0].name).toBe("Basil harvest");
    expect(r.body.meta.limit).toBe(1);
    expect(
      (await get(`/records/products/${product._id}`)).body.data.documents
        .length,
    ).toBeGreaterThan(0);
    expect((await get(`/records/products/${product._id}`, other)).status).toBe(
      404,
    );
    expect(
      (await get("/lookups?resource=products&q=Reference", other)).body.data,
    ).toEqual([]);
  });
  it("publishes searchable handbook articles and enforces tenant isolation", async () => {
    const article = (
      await post("/articles", {
        name: "Picking standards",
        category: "Operations",
        body: "Pack the carrots carefully.",
      })
    ).body.data;
    expect((await get("/articles?q=carrots")).body.data[0]._id).toBe(
      article._id,
    );
    expect((await get(`/articles/${article._id}`, other)).status).toBe(404);
  });
  it("prevents removing the last administrator and allows safe user deactivation", async () => {
    const users = (await get("/users")).body.data;
    const admin = users.find((u) => u.role === "admin");
    expect(
      (await patch(`/users/${admin._id}`, { role: "viewer" })).status,
    ).toBe(409);
    const target = users.find((u) => u.role === "viewer");
    expect(
      (await patch(`/users/${target._id}`, { active: false })).status,
    ).toBe(200);
    expect((await get("/products", viewer)).status).toBe(401);
  });
});
