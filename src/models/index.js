import mongoose from "mongoose";
const { Schema } = mongoose;
const options = { timestamps: true, strict: "throw" };
const org = new Schema(
  {
    name: { type: String, required: true },
    currency: { type: String, default: "INR" },
    locale: { type: String, default: "en-IN" },
    timezone: { type: String, default: "Asia/Kolkata" },
    legalName: String,
    abn: String,
    address: String,
    phone: String,
    email: String,
    documentTerms: String,
    defaultMarkup:{type:Number,default:25},
    wholesaleMarkup:{type:Number,default:18},
    demandDays:{type:Number,default:7},
    quoteValidityDays:{type:Number,default:7},
    pickupTime:String,
    smsFooter:String,
    orderAlertEmails:String,
    bankAccountName:String,
    bankBsb:String,
    bankAccountNumber:String,
    documentCounters:{type:Map,of:Number,default:{}},
    operationsVersion: { type: Number, default: 0 },
  },
  options,
);
export const Organization = mongoose.model("Organization", org);
export const User = mongoose.model(
  "User",
  new Schema(
    {
      organization: { type: Schema.Types.ObjectId, required: true },
      name: String,
      email: { type: String, required: true, unique: true },
      passwordHash: { type: String, required: true, select: false },
      role: {
        type: String,
        enum: ["admin", "manager", "viewer"],
        default: "viewer",
      },
      active: { type: Boolean, default: true },
      sessionVersion: { type: Number, default: 0 },
    },
    options,
  ),
);
const base = {
  organization: { type: Schema.Types.ObjectId, required: true, index: true },
  name: { type: String, required: true },
  archived: { type: Boolean, default: false },
};
export const Product = mongoose.model(
  "Product",
  new Schema(
    {
      ...base,
      sku: { type: String, required: true },
      familyName: String,
      grade: String,
      category: String,
      unit: {
        type: String,
        default: "kg",
      },
      price: { type: Number, min: 0, required: true },
      cost: { type: Number, min: 0, default: 0 },
      loadedCost: { type: Number, min: 0 },
      perishable: { type: Boolean, default: false },
      shelfLifeDays: { type: Number, min: 0 },
      competitor: { price: Number, source: String, date: Date, notes: String },
      sellingUnits: [{code:String,label:String,factor:Number,price:Number,autoPrice:Boolean,sellable:Boolean,fractional:Boolean,_id:false}],
      retailerPrice: { type: Number, min: 0 },
      wholesalePrice: { type: Number, min: 0 },
      wholesaleMinimum: { type: Number, min: 1, default: 5 },
      taxRate: { type: Number, enum: [0, 10], default: 0 },
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      reorderLevel: { type: Number, min: 0, default: 10 },
      stock: { type: Number, default: 0, min: 0 },
      portalVisible: { type: Boolean, default: true },
      referenceCatalogue: {
        position: Number,
        options: [{
          _id: false,
          label: String,
          factor: Number,
        }],
      },
    },
    options,
  ).index({ organization: 1, sku: 1 }, { unique: true }),
);
export const Contact = mongoose.model(
  "Contact",
  new Schema(
    {
      ...base,
      kind: { type: String, enum: ["customer", "supplier"], required: true },
      customerType: { type: String, enum: ["retailer", "wholesaler"], default: "retailer" },
      email: String,
      phone: String,
      address: String,
      abn: String,
      notes: String,
      portalEnabled: { type: Boolean, default: false },
      portalPasswordHash: { type: String, select: false },
      portalCodeDigest: { type: String, select: false },
      portalShowPrices: { type: Boolean, default: true },
      portalSessionVersion: { type: Number, default: 0 },
    },
    options,
  ).index({ portalCodeDigest: 1 }, { unique: true, partialFilterExpression: { portalCodeDigest: { $type: 'string' } } }),
);
const line = new Schema(
  {
    product: { type: Schema.Types.ObjectId, required: true },
    name: String,
    unit: String,
    quantity: { type: Number, required: true, min: 0.001 },
    price: { type: Number, required: true, min: 0 },
    enteredQuantity: Number,
    enteredPrice: Number,
    unitFactor: Number,
    salesUnit: String,
    packQuantity:Number,
    packLabel:String,
    priceSource: String,
    priceSetAt: Date,
    received: { type: Number, default: 0 },
    delivered: {type:Number,default:0},
    writtenOff: {type:Number,default:0},
    costTotal: { type: Number, min: 0 },
    priceHistory:[{price:Number,date:Date,actor:String,_id:false}],
    previousProductCost:Number,
    taxRate: { type: Number, enum: [0, 10] },
  },
  { _id: false },
);
export const Document = mongoose.model(
  "Document",
  new Schema(
    {
      organization: {
        type: Schema.Types.ObjectId,
        required: true,
        index: true,
      },
      kind: {
        type: String,
        enum: ["order", "purchase", "invoice", "vendor-invoice", "quote"],
        required: true,
      },
      number: { type: String, required: true },
      contact: { type: Schema.Types.ObjectId, required: true },
      contactName: String,
      supplierDesk: Schema.Types.ObjectId,
      supplierDeskName: String,
      lines: { type: [line], required: true },
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      total: { type: Number, min: 0, required: true },
      paid: { type: Number, min: 0, default: 0 },
      status: { type: String, default: "draft" },
      date: { type: Date, required: true },
      dueDate: Date,
      deliveryDate: Date,
      fulfilledAt: Date,
      buyingWindow: Schema.Types.ObjectId,
      recurring: Schema.Types.ObjectId,
      credited: { type: Number, default: 0, min: 0 },
      notes: String,
      receiptClosedAt: Date,
      staffNotes:String,
      clientNotes:String,
      driver:Schema.Types.ObjectId,
      deliveryAddress:String,
      cancelReason:String,
      deliveryRuns:[Schema.Types.ObjectId],
      discount:{type:Number,default:0},
      deliveryFee:{type:Number,default:0},
      events:[{action:String,actor:String,date:Date,note:String,_id:false}],
      receiptCloseReason: String,
      printIdentity: { name: String, legalName: String, abn: String, address: String, phone: String, email: String, documentTerms: String },
      printContact: { name: String, abn: String, address: String, phone: String, email: String },
      source: { type: Schema.Types.ObjectId },
      requestKey: String,
      requestHash: String,
    },
    options,
  )
    .index({ organization: 1, number: 1 }, { unique: true })
    .index(
      { organization: 1, kind: 1, requestKey: 1 },
      {
        unique: true,
        partialFilterExpression: { requestKey: { $type: "string" } },
      },
    )
    .index(
      { organization: 1, kind: 1, source: 1 },
      {
        unique: true,
        partialFilterExpression: { source: { $type: "objectId" } },
      },
    ),
);
export const Movement = mongoose.model(
  "Movement",
  new Schema(
    {
      organization: {
        type: Schema.Types.ObjectId,
        required: true,
        index: true,
      },
      product: { type: Schema.Types.ObjectId, required: true },
      quantity: Number,
      reason: String,
      costTotal: { type: Number, min: 0 },
      costAdjustment: Number,
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      source: Schema.Types.ObjectId,
      key: String,
      requestHash: String,
    },
    options,
  ).index({ organization: 1, key: 1, product: 1 }, { unique: true }),
);
export const Payment = mongoose.model(
  "Payment",
  new Schema(
    {
      organization: {
        type: Schema.Types.ObjectId,
        required: true,
        index: true,
      },
      invoice: { type: Schema.Types.ObjectId, required: true },
      amount: { type: Number },
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      method: { type: String, enum: ["cash", "credit", "bank transfer", "card", "cheque", "other"], default: "cash" },
      receivedAt:Date,
      reference:String,
      notes:String,
      key: { type: String, required: true },
    },
    options,
  ).index({ organization: 1, key: 1 }, { unique: true }),
);
export const Expense = mongoose.model(
  "Expense",
  new Schema(
    {
      ...base,
      amount: { type: Number, required: true, min: 1 },
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      date: { type: Date, required: true },
      category: String,
      notes: String,
    },
    options,
  ),
);
export const Activity = mongoose.model(
  "Activity",
  new Schema(
    {
      organization: {
        type: Schema.Types.ObjectId,
        required: true,
        index: true,
      },
      message: String,
      actor: String,
    },
    options,
  ),
);
