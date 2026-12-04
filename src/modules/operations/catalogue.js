import {Router} from "express";
import {z} from "zod";
import {Product,Organization,Contact} from "../../models/index.js";
import {SupplierDesk,Unit,OfferPrice,Offer,AgreedPrice} from "../../models/operations.js";
import {writeAccess} from "../../middleware/auth.js";
import {assert} from "../../utils/errors.js";
import {locked,reference} from "./service.js";
import {activity} from "../documents/service.js";
import {id,quantity,amount,name} from "./validation.js";
const router=Router();
router.get("/customer-pricing",async(req,res)=>res.json({data:await Product.find({organization:req.tenant,archived:false}).sort({name:1})}));
router.patch("/customer-pricing/:id",writeAccess,async(req,res)=>{const body=z.object({retailerPrice:amount,wholesalePrice:amount,wholesaleMinimum:quantity}).strict().parse(req.body);const p=await Product.findOneAndUpdate({_id:id.parse(req.params.id),organization:req.tenant,archived:false},{$set:body},{new:true,runValidators:true});assert(p,404,"Product not found");await activity(req,`Updated retailer and wholesaler pricing for ${p.name}`);res.json({data:p});});
export function productUnits(p){
  if(p.sellingUnits?.length)return p.sellingUnits.filter(u=>u.sellable!==false);
  if(p.referenceCatalogue?.options?.length)return [{code:p.unit,label:p.unit,factor:1,sellable:true,fractional:["kg","g","litre"].includes(p.unit),price:p.price},...p.referenceCatalogue.options.map(u=>({code:u.label,label:u.label,factor:u.factor,sellable:u.factor!=null,fractional:["kg","g","litre"].includes(u.label)}))];
  return [{code:p.unit,label:p.unit,factor:1,sellable:true,fractional:["kg","g","litre"].includes(p.unit),autoPrice:false,price:p.price}];
}
export async function pricedLine(tenant,p,contact,input,when,session,customerId,portal=false){
  const {sellingPrice}=await import("./pricing.js");
  const base=await sellingPrice(tenant,p,contact,when,session);
  const customer=customerId?await Contact.findOne({_id:customerId,organization:tenant,kind:"customer"}).session(session):null;
  const selected=productUnits(p).find(u=>u.code===(input.salesUnit||p.unit));
  assert(selected,400,"Choose a sellable unit for this product");
  const entered=input.quantity;
  assert(selected.fractional || Number.isInteger(entered),400,"This selling unit requires a whole quantity");
  const factor=selected.factor;
  const normalized=Math.round(entered*factor*1000)/1000;
  assert(normalized>0 && Math.abs(normalized-entered*factor)<0.000001,400,"Converted stock quantity supports three decimals");
  const agreed=customerId?await AgreedPrice.findOne({organization:tenant,product:p._id,customer:customerId,unit:selected.code}).session(session):null;
  const tierPrice=customer?.customerType==="wholesaler"?(selected.wholesalePrice??(p.wholesalePrice==null?undefined:Math.round(p.wholesalePrice*factor))):(customer?.customerType==="retailer"?(selected.retailerPrice??(p.retailerPrice==null?undefined:Math.round(p.retailerPrice*factor))):undefined);
  let enteredPrice=Math.round(base*factor),priceSource="catalogue";
  const rulePrice=base!==p.price;
  if(agreed){enteredPrice=agreed.price;priceSource="agreed";}
  else if(rulePrice)priceSource="price-rule";
  else if(tierPrice!=null){enteredPrice=tierPrice;priceSource=customer.customerType;}
  else if(selected.autoPrice){const org=await Organization.findById(tenant).session(session);enteredPrice=Math.round((p.loadedCost??p.cost)*factor*(1+(org.defaultMarkup??25)/100));priceSource="auto";}
  else if(selected.price!=null){enteredPrice=selected.price;priceSource="pinned";}
  if(input.manualPrice!=null){assert(!portal,403,"Customers cannot override agreed prices");enteredPrice=input.manualPrice;priceSource="custom";}
  return {product:p._id,name:p.name,unit:p.unit,quantity:normalized,price:enteredPrice/factor,enteredQuantity:entered,enteredPrice,unitFactor:factor,salesUnit:selected.code,priceSource,priceSetAt:new Date(),taxRate:p.taxRate??0};
}
const unitInput=z.object({code:name,label:name,factor:quantity,price:amount.optional(),autoPrice:z.boolean().default(false),sellable:z.boolean().default(true),fractional:z.boolean().default(false)}).strict();
router.get("/catalogue/:id",async(req,res)=>{
  const p=await Product.findOne({_id:id.parse(req.params.id),organization:req.tenant});assert(p,404,"Product not found");
  const grades=await Product.find({organization:req.tenant,archived:false,$or:[{familyName:p.familyName||p.name},{_id:p._id}]});
  res.json({data:{product:p,units:productUnits(p),grades,unitDefinitions:await Unit.find({organization:req.tenant,archived:false})}});
});
router.patch("/catalogue/:id",writeAccess,async(req,res)=>{
  const input=z.object({familyName:name,grade:z.string().max(100).default("Standard"),loadedCost:amount.optional(),perishable:z.boolean().default(false),shelfLifeDays:z.number().int().min(0).max(3650).optional(),competitor:z.object({price:amount,source:name,date:z.string().datetime(),notes:z.string().max(1000).default("")}).optional(),units:z.array(unitInput).min(1).max(30)}).strict().parse(req.body);
  const result=await locked(req,async session=>{
    const p=await reference(Product,req.tenant,id.parse(req.params.id),session);
    const seen=new Set();for(const unit of input.units){assert(!seen.has(unit.code),400,"Duplicate unit");seen.add(unit.code);if(unit.code===p.unit)assert(unit.factor===1,400,"Base-unit conversion must remain one");else assert(await Unit.exists({organization:req.tenant,code:unit.code,archived:false}).session(session),400,"Add this unit in Settings first");}
    assert(seen.has(p.unit),400,"Keep the base stock unit");
    p.familyName=input.familyName;p.grade=input.grade;p.loadedCost=input.loadedCost;p.perishable=input.perishable;p.shelfLifeDays=input.shelfLifeDays;if(input.competitor)p.competitor=input.competitor;p.sellingUnits=input.units;
    const base=input.units.find(u=>u.code===p.unit);const org=await Organization.findById(req.tenant).session(session);
    p.price=base.autoPrice?Math.round((p.loadedCost??p.cost)*(1+(org.defaultMarkup??25)/100)):(base.price??p.price);
    await p.save({session});await activity(req,`Updated units and grade for ${p.name}`,session);return p;
  });res.json({data:result});
});
router.get("/units",async(req,res)=>res.json({data:await Unit.find({organization:req.tenant}).sort({code:1})}));
router.post("/units",writeAccess,async(req,res)=>{
  const body=z.object({code:z.string().regex(/^[a-z][a-z0-9-]{0,29}$/),name,fractional:z.boolean().default(false)}).strict().parse(req.body);
  res.status(201).json({data:await Unit.create({...body,organization:req.tenant})});
});
router.patch("/units/:id",writeAccess,async(req,res)=>{
  const body=z.object({name:name.optional(),fractional:z.boolean().optional(),archived:z.boolean().optional()}).strict().parse(req.body);
  const data=await locked(req,async session=>{const unit=await Unit.findOne({_id:id.parse(req.params.id),organization:req.tenant}).session(session);assert(unit,404,"Unit not found");if(body.archived||body.fractional!==undefined)assert(!await Product.exists({organization:req.tenant,archived:false,$or:[{unit:unit.code},{"sellingUnits.code":unit.code}]}).session(session),409,"This unit is in use; change the item units first");Object.assign(unit,body);await unit.save({session});return unit;});res.json({data});
});
router.get("/supplier-desks",async(req,res)=>res.json({data:await SupplierDesk.find({organization:req.tenant,archived:false,...(req.query.supplier?{supplier:id.parse(req.query.supplier)}:{})}).sort({name:1})}));
const deskInput=z.object({supplier:id,name,phone:z.string().max(40).default(""),email:z.union([z.string().email(),z.literal("")]).default(""),bay:z.string().max(200).default(""),notes:z.string().max(2000).default(""),contacts:z.array(z.object({name,role:z.string().max(100).default(""),phone:z.string().max(40).default(""),email:z.union([z.string().email(),z.literal("")]).default(""),callFirst:z.boolean().default(false)}).strict()).max(30).default([])}).strict();
router.post("/supplier-desks",writeAccess,async(req,res)=>{const body=deskInput.parse(req.body);res.status(201).json({data:await locked(req,async session=>{await reference(Contact,req.tenant,body.supplier,session,{kind:"supplier"});const [desk]=await SupplierDesk.create([{...body,organization:req.tenant}],{session});return desk;})});});
router.patch("/supplier-desks/:id",writeAccess,async(req,res)=>{const body=deskInput.omit({supplier:true}).parse(req.body);const data=await SupplierDesk.findOneAndUpdate({_id:id.parse(req.params.id),organization:req.tenant,archived:false},{$set:body},{new:true,runValidators:true});assert(data,404,"Desk not found");res.json({data});});
router.delete("/supplier-desks/:id",writeAccess,async(req,res)=>{const data=await locked(req,async session=>{const desk=await SupplierDesk.findOne({_id:id.parse(req.params.id),organization:req.tenant}).session(session);assert(desk,404,"Desk not found");assert(!await Offer.exists({organization:req.tenant,desk:desk._id,archived:false}).session(session),409,"Remove active catalogue lines before retiring this desk");desk.archived=true;await desk.save({session});return desk;});res.json({data});});
router.get("/supplier-offers/:id/prices",async(req,res)=>{await reference(Offer,req.tenant,id.parse(req.params.id));res.json({data:await OfferPrice.find({organization:req.tenant,offer:req.params.id}).sort({effectiveFrom:-1,createdAt:-1})});});
export async function prepareCatalogueIndexes(){
  await Offer.collection.createIndex({organization:1,product:1,supplier:1,desk:1},{unique:true});
  const indexes=await Offer.collection.indexes();if(indexes.some(i=>i.name==="organization_1_product_1_supplier_1"))await Offer.collection.dropIndex("organization_1_product_1_supplier_1");
}
export default router;
