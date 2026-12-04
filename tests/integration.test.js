import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { DeliveryRun } from "../src/models/operations.js";
import {
  Organization,
  User,
  Product,
  Document,
  Movement,
  Payment,
} from "../src/models/index.js";
let mongo, app, token, otherToken, viewerToken, product, customer, supplier;
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const post = (path, body, t = token, key = crypto.randomUUID()) =>
  request(app)
    .post(`/api/v1${path}`)
    .set({ ...auth(t), "Idempotency-Key": key })
    .send(body);
beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "integration-test-secret-longer-than-32-characters";
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri());
  app = createApp();
  const hash = await bcrypt.hash("Correct-Horse-123", 4);
  const a = await Organization.create({ name: "Farm A" });
  const b = await Organization.create({ name: "Farm B" });
  await User.create([
    {
      organization: a._id,
      name: "Admin",
      email: "admin@farm.test",
      passwordHash: hash,
      role: "admin",
    },
    {
      organization: b._id,
      name: "Other",
      email: "other@farm.test",
      passwordHash: hash,
      role: "admin",
    },
    {
      organization: a._id,
      name: "Viewer",
      email: "viewer@farm.test",
      passwordHash: hash,
      role: "viewer",
    },
  ]);
  for (const model of [Product, Document, Movement, Payment])
    await model.init();
  for (const [email, set] of [
    ["admin@farm.test", (v) => (token = v)],
    ["other@farm.test", (v) => (otherToken = v)],
    ["viewer@farm.test", (v) => (viewerToken = v)],
  ]) {
    const r = await post("/auth/login", {
      email,
      password: "Correct-Horse-123",
    });
    expect(r.status).toBe(200);
    const claims = jwt.verify(r.body.data.token, process.env.JWT_SECRET, { clockTimestamp: Math.floor(Date.now() / 1000) + 366 * 86400 });
    expect(claims.exp).toBeUndefined();
    set(r.body.data.token);
  }
  product = (
    await post("/products", {
      name: "Tomatoes",
      sku: "TOM-001",
      unit: "kg",
      price: 1250,
      cost: 800,
      reorderLevel: 2,
    })
  ).body.data;
  customer = (await post("/customers", { name: "Green Kitchen" })).body.data;
  supplier = (await post("/suppliers", { name: "Good Farm" })).body.data;
}, 180000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
describe("authentication and tenant isolation", () => {
  it("rejects unauthenticated and invalid login requests", async () => {
    expect((await request(app).get("/api/v1/products")).status).toBe(401);
    expect(
      (await post("/auth/login", { email: "admin@farm.test", password: "bad" }))
        .status,
    ).toBe(401);
  });
  it("does not expose password hashes or session internals", async () => {
    const r = await request(app).get("/api/v1/auth/me").set(auth(token));
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/passwordHash|sessionVersion/);
  });
  it("isolates lists, search and id writes", async () => {
    const r = await request(app)
      .get("/api/v1/products?q=Tomatoes")
      .set(auth(otherToken));
    expect(r.body.data).toEqual([]);
    expect(
      (await request(app).get("/api/v1/search?q=Tom").set(auth(otherToken)))
        .body.data,
    ).toEqual([]);
    expect(
      (
        await request(app)
          .patch(`/api/v1/products/${product._id}`)
          .set(auth(otherToken))
          .send({ name: "Stolen" })
      ).status,
    ).toBe(404);
    expect(
      (
        await post(
          "/orders",
          {
            contact: customer._id,
            lines: [{ product: product._id, quantity: 1 }],
          },
          otherToken,
        )
      ).status,
    ).toBe(400);
  });
  it("rejects viewer writes and privilege escalation", async () => {
    expect(
      (
        await post(
          "/products",
          { name: "Forbidden", sku: "X", price: 10 },
          viewerToken,
        )
      ).status,
    ).toBe(403);
    expect(
      (await request(app).get("/api/v1/users").set(auth(viewerToken))).status,
    ).toBe(403);
    expect(
      (await post("/customers", { name: "Injected", organization: "123" }))
        .status,
    ).toBe(400);
  });
  it("rejects negative quantities, invalid products and injected values", async () => {
    expect(
      (
        await post("/orders", {
          contact: customer._id,
          lines: [{ product: product._id, quantity: -1 }],
        })
      ).status,
    ).toBe(400);
    expect(
      (await post("/products", { name: "Bad", sku: "BAD", price: -1 })).status,
    ).toBe(400);
    expect((await post("/customers", { name: { $ne: null } })).status).toBe(
      400,
    );
  });
});
describe("connected operational workflows", () => {
  let order, purchase, invoice;
  it("creates a server-priced order and safely retries creation", async () => {
    const key = crypto.randomUUID();
    const body = {
      contact: customer._id,
      lines: [{ product: product._id, quantity: 2, price: 1 }],
    };
    const a = await post("/orders", body, token, key);
    expect(a.status).toBe(201);
    order = a.body.data;
    expect(order.total).toBe(2500);
    const b = await post("/orders", body, token, key);
    expect(b.body.data._id).toBe(order._id);
    expect(
      (
        await post(`/documents/${order._id}/transition`, {
          action: "confirmed",
        })
      ).status,
    ).toBe(200);
  });
  it("rejects insufficient stock without partial mutation", async () => {
    expect(
      (
        await post(`/documents/${order._id}/transition`, {
          action: "fulfilled",
        })
      ).status,
    ).toBe(409);
    expect((await Product.findById(product._id)).stock).toBe(0);
    expect((await Document.findById(order._id)).status).toBe("confirmed");
  });
  it("receives partial quantities once despite retries", async () => {
    purchase = (
      await post("/purchase-orders", {
        contact: supplier._id,
        lines: [{ product: product._id, quantity: 10 }],
      })
    ).body.data;
    expect(
      (
        await post(`/documents/${purchase._id}/transition`, {
          action: "confirmed",
        })
      ).status,
    ).toBe(200);
    const key = crypto.randomUUID();
    const body = { lines: [{ product: product._id, quantity: 4 }] };
    const a = await post(
      `/documents/${purchase._id}/receive`,
      body,
      token,
      key,
    );
    expect(a.status).toBe(200);
    expect(a.body.data.status).toBe("partial");
    const b = await post(
      `/documents/${purchase._id}/receive`,
      body,
      token,
      key,
    );
    expect(b.status).toBe(200);
    expect((await Product.findById(product._id)).stock).toBe(4);
    expect(
      (
        await post(`/documents/${purchase._id}/receive`, {
          lines: [{ product: product._id, quantity: 7 }],
        })
      ).status,
    ).toBe(400);
    expect((await Product.findById(product._id)).stock).toBe(4);
  });
  it("fulfills once and records inventory history", async () => {
    expect(
      (
        await post(`/documents/${order._id}/transition`, {
          action: "fulfilled",
        })
      ).status,
    ).toBe(200);
    expect((await Product.findById(product._id)).stock).toBe(2);
    expect(
      (
        await post(`/documents/${order._id}/transition`, {
          action: "fulfilled",
        })
      ).status,
    ).toBe(409);
    expect(await Movement.countDocuments({ source: order._id })).toBe(1);
  });
  it("creates one invoice and rejects cross-tenant detail access", async () => {
    invoice = (await post(`/documents/${order._id}/invoice`, {})).body.data;
    expect(invoice.total).toBe(2500);
    expect(
      (await post(`/documents/${order._id}/invoice`, {})).body.data._id,
    ).toBe(invoice._id);
    expect(
      (
        await request(app)
          .get(`/api/v1/documents/${invoice._id}`)
          .set(auth(otherToken))
      ).status,
    ).toBe(404);
  });
  it("records one payment per key and rejects overpayment", async () => {
    const key = crypto.randomUUID();
    const a = await post(
      `/documents/${invoice._id}/pay`,
      { amount: 1000 },
      token,
      key,
    );
    expect(a.status).toBe(200);
    expect(
      (
        await post(
          `/documents/${invoice._id}/pay`,
          { amount: 1000 },
          token,
          key,
        )
      ).body.data._id,
    ).toBe(a.body.data._id);
    expect((await Document.findById(invoice._id)).paid).toBe(1000);
    expect(
      (await post(`/documents/${invoice._id}/pay`, { amount: 2000 })).status,
    ).toBe(400);
    expect(
      (await post(`/documents/${invoice._id}/pay`, { amount: 1500 })).status,
    ).toBe(200);
    expect((await Document.findById(invoice._id)).status).toBe("paid");
  });
  it("updates dashboard and paginated lists from persisted data", async () => {
    const d = (await request(app).get("/api/v1/dashboard").set(auth(token)))
      .body.data;
    expect(d.revenue).toBe(2500);
    expect(d.receivable).toBe(0);
    expect(d.orders).toBe(1);
    const r = await request(app).get("/api/v1/orders?limit=1").set(auth(token));
    expect(r.body.meta.total).toBe(1);
    expect(r.body.data).toHaveLength(1);
  });
  it("cancels a draft and prevents fulfillment", async () => {
    const draft = (
      await post("/orders", {
        contact: customer._id,
        lines: [{ product: product._id, quantity: 1 }],
      })
    ).body.data;
    expect(
      (
        await post(`/documents/${draft._id}/transition`, {
          action: "cancelled",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(`/documents/${draft._id}/transition`, {
          action: "fulfilled",
        })
      ).status,
    ).toBe(409);
  });

  it("rejects expired sessions", async () => {
    const user = await User.findOne({ email: "admin@farm.test" });
    const expired = jwt.sign(
      { sub: String(user._id), version: 0 },
      process.env.JWT_SECRET,
      { expiresIn: -1 },
    );
    expect(
      (await request(app).get("/api/v1/products").set(auth(expired))).status,
    ).toBe(401);
  });
  it("keeps fractional stock exact to three decimal places", async () => {
    const p = (
      await post("/products", {
        name: "Basil",
        sku: "BAS-001",
        price: 1000,
        cost: 500,
      })
    ).body.data;
    const po = (
      await post("/purchase-orders", {
        contact: supplier._id,
        lines: [{ product: p._id, quantity: 0.3 }],
      })
    ).body.data;
    await post(`/documents/${po._id}/transition`, { action: "confirmed" });
    for (const quantity of [0.1, 0.2])
      expect(
        (
          await post(`/documents/${po._id}/receive`, {
            lines: [{ product: p._id, quantity }],
          })
        ).status,
      ).toBe(200);
    expect((await Product.findById(p._id)).stock).toBe(0.3);
  });
  it("rejects unsafe totals and over-precise quantities", async () => {
    expect(
      (
        await post("/orders", {
          contact: customer._id,
          lines: [{ product: product._id, quantity: 0.0001 }],
        })
      ).status,
    ).toBe(400);
    const p = (
      await post("/products", {
        name: "Expensive",
        sku: "BIG",
        price: 100000000,
      })
    ).body.data;
    expect(
      (
        await post("/orders", {
          contact: customer._id,
          lines: [{ product: p._id, quantity: 1000000 }],
        })
      ).status,
    ).toBe(400);
  });
  it("concurrent fulfillment cannot oversell", async () => {
    const a = (
      await post("/orders", {
        contact: customer._id,
        lines: [{ product: product._id, quantity: 2 }],
      })
    ).body.data;
    const b = (
      await post("/orders", {
        contact: customer._id,
        lines: [{ product: product._id, quantity: 2 }],
      })
    ).body.data;
    await post(`/documents/${a._id}/transition`, { action: "confirmed" });
    await post(`/documents/${b._id}/transition`, { action: "confirmed" });
    const rs = await Promise.all([
      post(`/documents/${a._id}/transition`, { action: "fulfilled" }),
      post(`/documents/${b._id}/transition`, { action: "fulfilled" }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Product.findById(product._id)).stock).toBe(0);
  });
  it("bills only received goods after explicitly closing a short supplier delivery", async () => {
    const p = (await post("/products", {name:"Bill test",sku:"BILL-TEST",price:220,cost:110,taxRate:10})).body.data;
    const po = (await post("/purchase-orders", {contact:supplier._id,lines:[{product:p._id,quantity:10}]})).body.data;
    await post(`/documents/${po._id}/transition`,{action:"confirmed"});
    expect((await post(`/documents/${po._id}/invoice`,{})).status).toBe(409);
    await post(`/documents/${po._id}/receive`,{lines:[{product:p._id,quantity:4}]});
    expect((await post(`/documents/${po._id}/invoice`,{})).status).toBe(409);
    expect((await post(`/documents/${po._id}/complete-receipt`,{reason:""})).status).toBe(400);
    expect((await post(`/documents/${po._id}/complete-receipt`,{reason:"Supplier short"},otherToken)).status).toBe(404);
    expect((await post(`/documents/${po._id}/complete-receipt`,{reason:"Supplier short"},viewerToken)).status).toBe(403);
    const closed = await post(`/documents/${po._id}/complete-receipt`,{reason:"Supplier short"});
    expect(closed.body.data.status).toBe("received");
    expect((await post(`/documents/${po._id}/complete-receipt`,{reason:"Supplier short"})).status).toBe(200);
    const bill = await post(`/documents/${po._id}/invoice`,{});
    expect(bill.status).toBe(200);
    expect(bill.body.data.total).toBe(440);
    expect(bill.body.data.lines[0]).toMatchObject({quantity:4,taxRate:10,price:110});
    expect(bill.body.data.printContact.name).toBe("Good Farm");
    expect((await post(`/documents/${po._id}/invoice`,{})).body.data._id).toBe(bill.body.data._id);
    expect((await post(`/documents/${po._id}/receive`,{lines:[{product:p._id,quantity:6}]})).status).toBe(409);
    expect((await Product.findById(p._id)).stock).toBe(4);
    const detail = await request(app).get(`/api/v1/documents/${bill.body.data._id}`).set(auth(token));
    expect(detail.body.data.sourceNumber).toBe(po.number);
  });
  it("records partial deliveries and bills each delivery run only once", async () => {
    const p=(await post("/products",{name:"Delivery billing test",sku:"DEL-BILL",price:1250,cost:500})).body.data;
    const billCustomer=(await post("/customers",{name:"Weekly billing test customer"})).body.data;
    const po=(await post("/purchase-orders",{contact:supplier._id,lines:[{product:p._id,quantity:5}]})).body.data;
    await post(`/documents/${po._id}/transition`,{action:"confirmed"});
    await post(`/documents/${po._id}/receive`,{lines:[{product:p._id,quantity:5}]});
    const order=(await post("/orders",{contact:billCustomer._id,deliveryDate:new Date().toISOString(),lines:[{product:p._id,quantity:5}]})).body.data;
    await post(`/documents/${order._id}/transition`,{action:"confirmed"});
    const delivered=await post(`/documents/${order._id}/deliver`,{lines:[{product:p._id,quantity:2}]},token,"partial-delivery-test");
    expect(delivered.status).toBe(200);
    expect(delivered.body.data.lines[0]).toMatchObject({quantity:2,enteredQuantity:2,enteredPrice:1250});
    expect((await Document.findById(order._id)).status).toBe("part-delivered");
    expect((await Product.findById(p._id)).stock).toBe(3);
    const today=new Date().toISOString().slice(0,10),dow=new Date(`${today}T12:00:00Z`).getUTCDay(),week=new Date(Date.parse(`${today}T12:00:00Z`)-((dow+6)%7)*86400000).toISOString().slice(0,10);
    const unbilled=await request(app).get(`/api/v1/billing/weekly?week=${week}`).set(auth(token));
    expect(unbilled.body.data.clients.some(c=>String(c.customer)===String(billCustomer._id))).toBe(true);
    const bill=await post("/billing/weekly",{week,customers:[String(billCustomer._id)]},token,"weekly-bill-test");
    expect(bill.status).toBe(200);
    expect(bill.body.data).toHaveLength(1);
    expect(bill.body.data[0].total).toBe(2500);
    expect(bill.body.data[0].deliveryRuns).toHaveLength(1);
    expect((await post("/billing/weekly",{week,customers:[String(billCustomer._id)]},token,"weekly-bill-test")).body.data[0]._id).toBe(bill.body.data[0]._id);
    expect((await post(`/documents/${bill.body.data[0]._id}/void`,{reason:"Correct the test invoice"})).status).toBe(200);
    const run=await DeliveryRun.findById(delivered.body.data._id);
    expect(run.invoice).toBeUndefined();
    expect((await post(`/deliveries/${run._id}/reverse`,{reason:"Test reversal"})).status).toBe(200);
    expect((await Product.findById(p._id)).stock).toBe(5);
    expect((await Document.findById(order._id)).status).toBe("confirmed");
    expect((await post(`/deliveries/${run._id}/reverse`,{reason:"Test reversal"})).status).toBe(200);
    expect((await Product.findById(p._id)).stock).toBe(5);
  });
  it("corrects supplier-confirmed receipt prices and reverses an unused receipt safely", async () => {
    const p=(await post("/products",{name:"Receipt correction test",sku:"RECEIPT-PRICE",price:900,cost:200})).body.data;
    const po=(await post("/purchase-orders",{contact:supplier._id,lines:[{product:p._id,quantity:3}]})).body.data;
    await post(`/documents/${po._id}/transition`,{action:"confirmed"});
    await post(`/documents/${po._id}/receive`,{lines:[{product:p._id,quantity:3}]});
    const fixed=await post(`/documents/${po._id}/received-prices`,{lines:[{product:String(p._id),price:350}]},token,"receipt-price-test");
    expect(fixed.status).toBe(200);
    expect(fixed.body.data.lines[0].price).toBe(350);
    expect((await Product.findById(p._id)).cost).toBe(350);
    expect((await post(`/documents/${po._id}/received-prices`,{lines:[{product:String(p._id),price:350}]},token,"receipt-price-test")).status).toBe(200);
    expect((await post(`/documents/${po._id}/undo-receipt`,{reason:"Supplier collection test"},token,"undo-receipt-test")).body.data.status).toBe("confirmed");
    expect((await Product.findById(p._id)).stock).toBe(0);
    expect((await Product.findById(p._id)).cost).toBe(200);
    expect((await post(`/documents/${po._id}/undo-receipt`,{reason:"Supplier collection test"},token,"undo-receipt-test")).status).toBe(200);
    expect((await Product.findById(p._id)).stock).toBe(0);
  });
  it("preserves document tax and business identity after settings and catalogue changes", async () => {
    const settings = {name:"Farm A",currency:"INR",locale:"en-IN",timezone:"Asia/Kolkata",legalName:"Original Farm Ltd",abn:"TEST-ABN",address:"Old address",documentTerms:"Original terms"};
    expect((await request(app).patch("/api/v1/settings").set(auth(token)).send(settings)).status).toBe(200);
    const p = (await post("/products",{name:"Snapshot",sku:"PRINT-SNAPSHOT",price:110,cost:55,taxRate:10})).body.data;
    const po = (await post("/purchase-orders",{contact:supplier._id,lines:[{product:p._id,quantity:1}]})).body.data;
    await request(app).patch(`/api/v1/products/${p._id}`).set(auth(token)).send({taxRate:0});
    await request(app).patch("/api/v1/settings").set(auth(token)).send({...settings,legalName:"Changed Farm Ltd"});
    const saved = await Document.findById(po._id);
    expect(saved.lines[0].taxRate).toBe(10);
    expect(saved.printIdentity.legalName).toBe("Original Farm Ltd");
    expect(saved.printIdentity.documentTerms).toBe("Original terms");
  });
  it("revokes bearer sessions on logout", async () => {
    expect((await post("/auth/logout", {})).status).toBe(200);
    expect(
      (await request(app).get("/api/v1/products").set(auth(token))).status,
    ).toBe(401);
  });
});
