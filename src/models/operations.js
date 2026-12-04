import mongoose from "mongoose";
const { Schema } = mongoose;
const options = { timestamps: true, strict: "throw" };
const tenant = {
  organization: { type: Schema.Types.ObjectId, required: true, index: true },
};
const ref = { type: Schema.Types.ObjectId, required: true };
const named = {
  ...tenant,
  name: { type: String, required: true },
  archived: { type: Boolean, default: false },
};
const currency = { type: String, enum: ["INR", "USD", "AUD", "GBP", "EUR"] };
export const Category = mongoose.model(
  "Category",
  new Schema({ ...named, description: String, sortOrder: {type:Number,default:0} }, options).index(
    { organization: 1, name: 1 },
    { unique: true },
  ),
);
export const Offer = mongoose.model(
  "Offer",
  new Schema(
    {
      ...tenant,
      product: ref,
      supplier: ref,
      desk: Schema.Types.ObjectId,
      effectiveFrom: Date,
      packLabel: String,
      price: { type: Number, min: 0, required: true },
      currency,
      packQuantity: { type: Number, min: 0.001, default: 1 },
      minimumQuantity: { type: Number, min: 0.001, default: 1 },
      preferred: { type: Boolean, default: false },
      notes: String,
      archived: { type: Boolean, default: false },
    },
    options,
  ).index({ organization: 1, product: 1, supplier: 1, desk: 1 }, { unique: true }),
);
export const SupplierDesk = mongoose.model("SupplierDesk", new Schema({
  ...named, supplier:ref, phone:String, email:String, bay:String, notes:String,
  contacts:[{name:String,role:String,phone:String,email:String,callFirst:Boolean,_id:false}],
},options));
export const Unit = mongoose.model("Unit",new Schema({...named,code:{type:String,required:true},fractional:{type:Boolean,default:false}},options).index({organization:1,code:1},{unique:true}));
export const OfferPrice = mongoose.model("OfferPrice",new Schema({...tenant,offer:ref,price:Number,effectiveFrom:Date,actor:String},options));
export const DeliveryRun=mongoose.model("DeliveryRun",new Schema({...tenant,
  order:ref,contact:ref,contactName:String,number:String,date:Date,actor:String,notes:String,currency,
  lines:[{product:ref,name:String,unit:String,quantity:Number,price:Number,enteredQuantity:Number,enteredPrice:Number,unitFactor:Number,salesUnit:String,taxRate:Number,costTotal:Number,priceSource:String,_id:false}],
  priceHistory:[{product:Schema.Types.ObjectId,unit:String,price:Number,source:String,actor:String,date:Date,_id:false}],
  priceActions:[{key:String,hash:String,_id:false}],
  consumptions:[{product:ref,batch:Schema.Types.ObjectId,quantity:Number,_id:false}],
  departedAt:Date,reversedAt:Date,reversalReason:String,invoice:Schema.Types.ObjectId,
  key:{type:String,required:true},requestHash:String,
},options).index({organization:1,key:1},{unique:true}));
export const AgreedPrice=mongoose.model('AgreedPrice',new Schema({...tenant,product:ref,customer:ref,unit:String,price:Number,actor:String,history:[{price:Number,date:Date,actor:String,_id:false}]},options).index({organization:1,product:1,customer:1,unit:1},{unique:true}));
export const BuyingWindow = mongoose.model(
  "BuyingWindow",
  new Schema(
    {
      ...named,
      start: Date,
      end: Date,
      status: {
        type: String,
        enum: ["open", "ordered", "closed", "cancelled"],
        default: "open",
      },
      notes: String,
      purchaseIds: [Schema.Types.ObjectId],
    },
    options,
  ),
);
export const Batch = mongoose.model(
  "Batch",
  new Schema(
    {
      ...tenant,
      product: ref,
      name: { type: String, required: true },
      receivedAt: { type: Date, required: true },
      harvestDate: Date,
      bestBefore: Date,
      quantity: { type: Number, min: 0, required: true },
      remaining: { type: Number, min: 0, required: true },
      reversedAt:Date,
      reversalReason:String,
      cost: { type: Number, min: 0, required: true },
      currency,
      origin: String,
      source: Schema.Types.ObjectId,
      key: { type: String, required: true },
    },
    options,
  ).index({ organization: 1, key: 1, product: 1 }, { unique: true }),
);
export const Harvest = mongoose.model(
  "Harvest",
  new Schema(
    {
      ...named,
      product: ref,
      date: { type: Date, required: true },
      bestBefore: Date,
      quantity: { type: Number, min: 0.001, required: true },
      cost: { type: Number, min: 0, default: 0 },
      currency,
      origin: String,
      notes: String,
      status: {
        type: String,
        enum: ["draft", "posted", "cancelled"],
        default: "draft",
      },
    },
    options,
  ),
);
export const PricingRule = mongoose.model(
  "PricingRule",
  new Schema(
    {
      ...tenant,
      product: ref,
      customer: Schema.Types.ObjectId,
      start: { type: Date, required: true },
      end: { type: Date, required: true },
      price: { type: Number, min: 0, required: true },
      currency,
      archived: { type: Boolean, default: false },
    },
    options,
  ),
);
export const Recurring = mongoose.model(
  "Recurring",
  new Schema(
    {
      ...named,
      customer: ref,
      lines: [
        {
          product: ref,
          quantity: { type: Number, min: 0.001, required: true },
          _id: false,
        },
      ],
      frequency: {
        type: String,
        enum: ["daily", "weekly", "fortnightly", "monthly"],
        required: true,
      },
      nextDate: { type: Date, required: true },
      endDate: Date,
      notes: String,
      status: {
        type: String,
        enum: ["active", "paused", "cancelled"],
        default: "active",
      },
    },
    options,
  ),
);
export const Ledger = mongoose.model(
  "Ledger",
  new Schema(
    {
      ...tenant,
      customer: ref,
      type: {
        type: String,
        enum: ["credit", "application", "refund"],
        required: true,
      },
      amount: { type: Number, min: 1, required: true },
      currency,
      invoice: Schema.Types.ObjectId,
      notes: String,
      requestHash: String,
      key: { type: String, required: true },
    },
    options,
  ).index({ organization: 1, key: 1 }, { unique: true }),
);
export const Employee = mongoose.model(
  "Employee",
  new Schema({ ...named, email: String, jobTitle: String }, options),
);
export const PayRate = mongoose.model(
  "PayRate",
  new Schema(
    {
      ...tenant,
      employee: ref,
      start: { type: Date, required: true },
      end: Date,
      hourlyRate: { type: Number, min: 0, required: true },
      currency,
      archived: { type: Boolean, default: false },
    },
    options,
  ),
);
export const Timesheet = mongoose.model(
  "Timesheet",
  new Schema(
    {
      ...tenant,
      employee: ref,
      start: { type: Date, required: true },
      end: { type: Date, required: true },
      breakMinutes: { type: Number, min: 0, default: 0 },
      minutes: { type: Number, min: 1, required: true },
      hourlyRate: { type: Number, min: 0, required: true },
      currency,
      amount: { type: Number, min: 0, required: true },
      notes: String,
      status: {
        type: String,
        enum: ["submitted", "approved", "rejected"],
        default: "submitted",
      },
    },
    options,
  ),
);
export const Article = mongoose.model(
  "Article",
  new Schema(
    { ...named, category: String, body: { type: String, required: true } },
    options,
  ),
);
