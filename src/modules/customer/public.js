import { Router } from "express";
import mongoose from "mongoose";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { createHmac, randomBytes } from "node:crypto";
import { Activity, Contact, Organization } from "../../models/index.js";
import { authenticate, writeAccess } from "../../middleware/auth.js";
import { assert } from "../../utils/errors.js";
const Submission = mongoose.model("PublicSubmission", new mongoose.Schema({ organization: { type: mongoose.Schema.Types.ObjectId, required: true }, kind: { type:String, enum:["trade", "contact", "newsletter"], required:true }, data: { type:mongoose.Schema.Types.Mixed, required:true }, status:{type:String,enum:["new","reviewed"],default:"new"}, customer:{type:mongoose.Schema.Types.ObjectId,ref:"Contact"} }, {timestamps:true,strict:"throw"}));
const router=Router();
const text=z.string().trim().min(1).max(200);
const input=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("trade"),customerType:z.enum(["retailer","wholesaler"]).default("wholesaler"),businessName:text,abn:z.string().trim().default(""),contactName:text,email:z.string().email(),phone:text,address:z.string().max(1000).default(""),message:z.string().max(2000).default("")}).strict(),
  z.object({kind:z.literal("contact"),name:text,email:z.string().email(),phone:z.string().max(40).default(""),topic:text,message:z.string().trim().min(1).max(2000)}).strict(),
  z.object({kind:z.literal("newsletter"),email:z.string().email()}).strict()
]);
router.post("/submissions",rateLimit({windowMs:900000,limit:10,message:{error:{message:"Too many requests. Please try again later."}}}),async(req,res)=>{
  const body=input.parse(req.body);
  assert(body.kind!=="trade"||body.customerType!=="wholesaler"||/^\d{11}$/.test(body.abn),400,"Wholesaler applications require an 11-digit ABN");
  let org;
  if(process.env.PUBLIC_ORGANIZATION_ID) org=await Organization.findById(process.env.PUBLIC_ORGANIZATION_ID);
  else { const orgs=await Organization.find().limit(2); if(orgs.length===1)org=orgs[0]; }
  assert(org,503,"Public enquiries are not configured for an organization yet");
  await Submission.create({organization:org._id,kind:body.kind,data:body});
  res.status(201).json({data:{ok:true,message:body.kind==="trade"?"Application received for review. Your account is not active until approved.":"Thank you. Your request has been recorded."}});
});
export const submissionsAdmin=Router();
submissionsAdmin.use(authenticate,writeAccess);
submissionsAdmin.get("/",async(req,res)=>res.json({data:await Submission.find({organization:req.tenant}).sort({createdAt:-1}).limit(100)}));
submissionsAdmin.post("/:id/approve",async(req,res)=>{
  const submissionId=z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
  const code=randomBytes(6).toString("hex").toUpperCase();
  const portalCodeDigest=createHmac("sha256",process.env.JWT_SECRET).update(code).digest("hex");
  const session=await mongoose.startSession();let account;
  try{await session.withTransaction(async()=>{
    const submission=await Submission.findOne({_id:submissionId,organization:req.tenant}).session(session);
    assert(submission,404,"Application not found");assert(submission.kind==="trade",400,"Only retailer and wholesaler applications create customer accounts");assert(submission.status==="new",409,"This application has already been reviewed");
    const data=submission.data;const email=data.email.toLowerCase();
    assert(!await Contact.exists({organization:req.tenant,kind:"customer",email,archived:false}).session(session),409,"A customer account already exists for this email");
    const [customer]=await Contact.create([{organization:req.tenant,kind:"customer",name:data.businessName,email,phone:data.phone,address:data.address,abn:data.abn,notes:data.message,customerType:data.customerType||"wholesaler",portalEnabled:true,portalShowPrices:true,portalSessionVersion:0,portalCodeDigest}],{session});
    submission.status="reviewed";submission.customer=customer._id;await submission.save({session});
    await Activity.create([{organization:req.tenant,actor:req.user.name,message:`Approved ${customer.customerType} application and created customer ${customer.name}`}],{session});
    account={id:String(customer._id),name:customer.name,email:customer.email,customerType:customer.customerType};
  });}finally{await session.endSession();}
  res.status(201).json({data:{customer:account,orderingCode:code}});
});
submissionsAdmin.patch("/:id",async(req,res)=>{
  const id=z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
  const r=await Submission.findOneAndUpdate({_id:id,organization:req.tenant},{$set:{status:"reviewed"}},{new:true});assert(r,404,"Submission not found");res.json({data:r});
});
export default router;
