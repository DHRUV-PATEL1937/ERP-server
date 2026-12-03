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
      category: String,
      unit: {
        type: String,
        enum: ["kg", "g", "piece", "bunch", "box", "bag", "pack", "punnet"],
        default: "kg",
      },
      price: { type: Number, min: 0, required: true },
      cost: { type: Number, min: 0, default: 0 },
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
    received: { type: Number, default: 0 },
    costTotal: { type: Number, min: 0 },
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
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      source: Schema.Types.ObjectId,
      key: String,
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
      amount: { type: Number, min: 1 },
      currency: { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] },
      method: { type: String, enum: ["cash", "credit"], default: "cash" },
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
