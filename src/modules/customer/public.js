import { Router } from "express";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { Activity, Contact, Organization } from "../../models/index.js";
import { authenticate, writeAccess } from "../../middleware/auth.js";
import { assert } from "../../utils/errors.js";

const Submission = mongoose.model("PublicSubmission", new mongoose.Schema({
  organization: { type: mongoose.Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: ["trade", "contact", "newsletter"], required: true },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  passwordHash: { type: String, select: false },
  status: { type: String, enum: ["new", "reviewed"], default: "new" },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "Contact" },
}, { timestamps: true, strict: "throw" }));

const router = Router();
const text = z.string().trim().min(1).max(200);
const input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trade"), customerType: z.enum(["retailer", "wholesaler"]).default("wholesaler"), businessName: text, abn: z.string().trim().default(""), contactName: text, email: z.string().email().max(254), phone: text, address: z.string().max(1000).default(""), message: z.string().max(2000).default(""), password: z.string().min(10).max(200) }).strict(),
  z.object({ kind: z.literal("contact"), name: text, email: z.string().email(), phone: z.string().max(40).default(""), topic: text, message: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ kind: z.literal("newsletter"), email: z.string().email() }).strict(),
]);

async function publicOrganization() {
  if (process.env.PUBLIC_ORGANIZATION_ID) return Organization.findById(process.env.PUBLIC_ORGANIZATION_ID);
  const organizations = await Organization.find().limit(2);
  return organizations.length === 1 ? organizations[0] : null;
}

router.post("/submissions", rateLimit({ windowMs: 900000, limit: 10, message: { error: { message: "Too many requests. Please try again later." } } }), async (req, res) => {
  const body = input.parse(req.body);
  assert(body.kind !== "trade" || body.customerType !== "wholesaler" || /^\d{11}$/.test(body.abn), 400, "Wholesaler applications require an 11-digit ABN");
  const org = await publicOrganization();
  assert(org, 503, "Public enquiries are not configured for an organization yet");
  if (body.kind !== "trade") {
    await Submission.create({ organization: org._id, kind: body.kind, data: body });
    return res.status(201).json({ data: { ok: true, message: "Thank you. Your request has been recorded." } });
  }

  const email = body.email.trim().toLowerCase();
  assert(!await Contact.exists({ organization: org._id, kind: "customer", email, archived: false }), 409, "An account already exists for this email");
  if (body.customerType === "wholesaler") {
    assert(!await Submission.exists({ organization: org._id, kind: "trade", status: "new", "data.email": { $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } }), 409, "A wholesale application is already pending for this email");
  }
  const passwordHash = await bcrypt.hash(body.password, 12);
  const safeData = { ...body, email };
  delete safeData.password;
  if (body.customerType === "retailer") {
    const session = await mongoose.startSession();
    let customer;
    try {
      await session.withTransaction(async () => {
        assert(!await Contact.exists({ organization: org._id, kind: "customer", email, archived: false }).session(session), 409, "An account already exists for this email");
        [customer] = await Contact.create([{ organization: org._id, kind: "customer", name: body.businessName, email, phone: body.phone, address: body.address, abn: body.abn, notes: body.message, customerType: "retailer", portalEnabled: true, portalShowPrices: true, portalSessionVersion: 0, portalPasswordHash: passwordHash }], { session });
        await Submission.create([{ organization: org._id, kind: "trade", data: safeData, status: "reviewed", customer: customer._id }], { session });
        await Activity.create([{ organization: org._id, message: `Retailer account created: ${customer.name}` }], { session });
      });
    } finally { await session.endSession(); }
    return res.status(201).json({ data: { ok: true, accountCreated: true, message: "Your retailer account is ready. Sign in with your email and password." } });
  }

  await Submission.create({ organization: org._id, kind: "trade", data: safeData, passwordHash });
  return res.status(201).json({ data: { ok: true, accountCreated: false, message: "Your wholesale application is pending review. You can sign in with this email and password after approval." } });
});

export const submissionsAdmin = Router();
submissionsAdmin.use(authenticate, writeAccess);
submissionsAdmin.get("/", async (req, res) => res.json({ data: await Submission.find({ organization: req.tenant }).sort({ createdAt: -1 }).limit(100) }));
submissionsAdmin.post("/:id/approve", async (req, res) => {
  const submissionId = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
  const session = await mongoose.startSession();
  let account;
  try {
    await session.withTransaction(async () => {
      const submission = await Submission.findOne({ _id: submissionId, organization: req.tenant }).select("+passwordHash").session(session);
      assert(submission, 404, "Application not found");
      assert(submission.kind === "trade" && submission.data.customerType === "wholesaler", 400, "Only pending wholesale applications need approval");
      assert(submission.status === "new", 409, "This application has already been reviewed");
      assert(submission.passwordHash, 409, "This application needs a new password before approval");
      const data = submission.data;
      const email = data.email.toLowerCase();
      assert(!await Contact.exists({ organization: req.tenant, kind: "customer", email, archived: false }).session(session), 409, "A customer account already exists for this email");
      const [customer] = await Contact.create([{ organization: req.tenant, kind: "customer", name: data.businessName, email, phone: data.phone, address: data.address, abn: data.abn, notes: data.message, customerType: "wholesaler", portalEnabled: true, portalShowPrices: true, portalSessionVersion: 0, portalPasswordHash: submission.passwordHash }], { session });
      submission.status = "reviewed";
      submission.customer = customer._id;
      submission.passwordHash = undefined;
      await submission.save({ session });
      await Activity.create([{ organization: req.tenant, actor: req.user.name, message: `Approved wholesaler application and created customer ${customer.name}` }], { session });
      account = { id: String(customer._id), name: customer.name, email: customer.email, customerType: customer.customerType };
    });
  } finally { await session.endSession(); }
  res.status(201).json({ data: { customer: account } });
});
submissionsAdmin.patch("/:id", async (req, res) => {
  const id = z.string().regex(/^[a-f\d]{24}$/i).parse(req.params.id);
  const r = await Submission.findOneAndUpdate({ _id: id, organization: req.tenant }, { $set: { status: "reviewed" }, $unset: { passwordHash: 1 } }, { new: true });
  assert(r, 404, "Submission not found");
  res.json({ data: r });
});
export default router;
