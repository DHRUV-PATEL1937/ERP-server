import { beforeAll, afterAll, it, expect } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { Organization, User, Contact, Product, Document } from "../src/models/index.js";
import { PricingRule } from "../src/models/operations.js";
let db,app,org,admin,a,b,p,tokenA,tokenB;
const get=(path,token)=>request(app).get('/api/v1'+path).set('Authorization','Bearer '+token);
const post=(path,body,token,key=crypto.randomUUID())=>request(app).post('/api/v1'+path).set('Authorization','Bearer '+token).set('Idempotency-Key',key).send(body);
beforeAll(async()=>{
  process.env.NODE_ENV='test';process.env.JWT_SECRET='customer-test-secret-which-is-long-enough';
  db=await MongoMemoryReplSet.create({replSet:{count:1}});await mongoose.connect(db.getUri());app=createApp();
  org=await Organization.create({name:'Local portal test',currency:'AUD'});
  const u=await User.create({organization:org._id,name:'Admin',email:'admin@portal.test',passwordHash:await bcrypt.hash('Test-Password-123',4),role:'admin'});
  admin=jwt.sign({sub:String(u._id),version:0},process.env.JWT_SECRET);
  [a,b]=await Contact.create([{organization:org._id,name:'Client A',email:'client0@portal.test',kind:'customer'},{organization:org._id,name:'Client B',email:'client1@portal.test',kind:'customer'}]);
  p=await Product.create({organization:org._id,name:'Spinach',sku:'SP',price:600,cost:250,retailerPrice:500,wholesalePrice:400,wholesaleMinimum:5});
  await PricingRule.create({organization:org._id,product:p._id,customer:a._id,price:450,start:new Date('2020-01-01'),end:new Date('2099-01-01')});
  for(const [index,c] of [a,b].entries()){
    const password=`Portal-Password-${index}-2026`;
    const r=await request(app).patch('/api/v1/customers/'+c._id+'/portal').set('Authorization','Bearer '+admin).send({enabled:true,showPrices:c===a,password});expect(r.status).toBe(200);
    const login=await post('/customer/login',{email:`client${index}@portal.test`,password});expect(login.status).toBe(200);expect(jwt.verify(login.body.data.token,process.env.JWT_SECRET,{clockTimestamp:Math.floor(Date.now()/1000)+366*86400}).exp).toBeUndefined();if(c===a)tokenA=login.body.data.token;else tokenB=login.body.data.token;
  }
},180000);
afterAll(async()=>{await mongoose.disconnect();await db?.stop()});
it('uses client prices and redacts prices and stock when disabled',async()=>{
  const x=await get('/customer/catalog',tokenA),y=await get('/customer/catalog',tokenB);
  expect(x.body.data[0].price).toBe(450);expect(y.body.data[0].price).toBeUndefined();expect(y.body.data[0].cost).toBeUndefined();expect(y.body.data[0].stock).toBeUndefined();
});
it('creates retailer accounts immediately and keeps wholesale accounts pending approval',async()=>{
  const base={businessName:'Market Applicant',contactName:'Taylor',email:'apply@example.test',phone:'0400000000',address:'Perth',password:'Signup-Password-2026'};
  const retailer=await request(app).post('/api/v1/public/submissions').send({kind:'trade',customerType:'retailer',...base});
  expect(retailer.status).toBe(201);expect(retailer.body.data.accountCreated).toBe(true);
  const retailerLogin=await post('/customer/login',{email:base.email,password:base.password});expect(retailerLogin.status).toBe(200);
  const wholesaler=await request(app).post('/api/v1/public/submissions').send({kind:'trade',customerType:'wholesaler',abn:'12345678901',...base,email:'wholesale@example.test'});
  expect(wholesaler.status).toBe(201);
  expect(wholesaler.body.data.accountCreated).toBe(false);
  expect((await post('/customer/login',{email:'wholesale@example.test',password:base.password})).status).toBe(401);
  const invalid=await request(app).post('/api/v1/public/submissions').send({kind:'trade',customerType:'wholesaler',...base,email:'invalid@example.test'});
  expect(invalid.status).toBe(400);
  expect(await Contact.countDocuments({organization:org._id,kind:'customer'})).toBe(3);
});
it('lets an admin approve wholesale access and then sign in with the application credentials',async()=>{
  const submitted=await request(app).post('/api/v1/public/submissions').send({kind:'trade',customerType:'wholesaler',abn:'12345678901',businessName:'New Wholesale',contactName:'Morgan',email:'new-wholesale@example.test',phone:'0412345678',address:'Perth',password:'Wholesale-Password-2026'});
  expect(submitted.status).toBe(201);
  const applications=await get('/submissions',admin);const application=applications.body.data.find(x=>x.data.email==='new-wholesale@example.test');
  expect(application).toBeTruthy();
  const approved=await request(app).post(`/api/v1/submissions/${application._id}/approve`).set('Authorization','Bearer '+admin);
  expect(approved.status).toBe(201);expect(approved.body.data.customer).toMatchObject({name:'New Wholesale',customerType:'wholesaler'});
  expect(approved.body.data.orderingCode).toBeUndefined();
  const login=await request(app).post('/api/v1/customer/login').send({email:'new-wholesale@example.test',password:'Wholesale-Password-2026'});
  expect(login.status).toBe(200);expect(login.body.data.customer.customerType).toBe('wholesaler');
  expect((await request(app).post(`/api/v1/submissions/${application._id}/approve`).set('Authorization','Bearer '+admin)).status).toBe(409);
});
it('creates normal server-priced orders, rejects forged prices and retries idempotently',async()=>{
  const body={lines:[{product:String(p._id),quantity:2}],deliveryDate:'2090-01-02T12:00:00.000Z'},key=crypto.randomUUID();
  const x=await post('/customer/orders',body,tokenA,key);expect(x.status).toBe(201);expect(x.body.data.total).toBe(900);
  const y=await post('/customer/orders',body,tokenA,key);expect(y.body.data._id).toBe(x.body.data._id);
  const stored=await Document.findById(x.body.data._id);expect(String(stored.contact)).toBe(String(a._id));expect(stored.status).toBe('draft');
  expect((await get('/customer/orders/'+stored._id,tokenB)).status).toBe(404);
  expect((await post('/customer/orders',{...body,lines:[{...body.lines[0],price:1}]},tokenA)).status).toBe(400);
  expect((await get('/orders',tokenA)).status).toBe(401);
  expect((await get('/customer/orders',tokenB)).body.data).toEqual([]);
});
it('shows tier pricing and enforces wholesaler minimums at checkout',async()=>{
  await Contact.updateOne({_id:b._id},{$set:{customerType:'wholesaler',portalShowPrices:true}});
  const catalog=await get('/customer/catalog',tokenB);
  expect(catalog.body.data[0].unitOptions[0]).toMatchObject({price:400,minimum:5});
  const body={deliveryDate:'2090-01-02T12:00:00.000Z',lines:[{product:String(p._id),quantity:4}]};
  const rejected=await post('/customer/orders',body,tokenB);
  expect(rejected.status).toBe(400);expect(rejected.body.error.message).toMatch(/minimum of 5/);
  const accepted=await post('/customer/orders',{...body,lines:[{...body.lines[0],quantity:5}]},tokenB);
  expect(accepted.status).toBe(201);expect(accepted.body.data.total).toBe(2000);
});
it('keeps saved lists private and rejects cross-tenant products',async()=>{
  const x=await post('/customer/saved-orders',{name:'Usual',lines:[{product:String(p._id),quantity:3}]},tokenA);expect(x.status).toBe(201);
  expect((await get('/customer/saved-orders',tokenB)).body.data).toEqual([]);
  expect((await request(app).delete('/api/v1/customer/saved-orders/'+x.body.data._id).set('Authorization','Bearer '+tokenB)).status).toBe(404);
  const other=await Organization.create({name:'Other'});const q=await Product.create({organization:other._id,name:'Other produce',sku:'OTHER',price:1});
  expect((await post('/customer/saved-orders',{name:'Invalid',lines:[{product:String(q._id),quantity:1}]},tokenA)).status).toBe(400);
});
it('revokes existing sessions when portal access is disabled and rejects ordering codes',async()=>{
  const draft=await Document.create({organization:org._id,kind:'invoice',number:'DRAFT-INVOICE-PRIVATE',contact:a._id,contactName:a.name,lines:[{product:p._id,name:p.name,unit:'kg',quantity:1,price:450}],total:450,date:new Date(),status:'draft'});
  expect((await get('/customer/orders/'+draft._id,tokenA)).status).toBe(404);
  const order=await Document.findOne({organization:org._id,kind:'order',contact:a._id});
  expect((await post('/customer/orders/'+order._id+'/cancel',{},tokenB)).status).toBe(404);
  expect((await post('/customer/orders/'+order._id+'/cancel',{},tokenA)).status).toBe(200);
  expect((await Document.findById(order._id)).status).toBe('cancelled');
  await request(app).patch('/api/v1/customers/'+a._id+'/portal').set('Authorization','Bearer '+admin).send({enabled:false,showPrices:true});
  expect((await get('/customer/catalog',tokenA)).status).toBe(401);expect((await post('/customer/login',{code:'LEGACYCODE123'})).status).toBe(400);
});
