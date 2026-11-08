import express, { Router } from "express";
import mongoose from "mongoose";
import { Product } from "../../models/index.js";
import { writeAccess } from "../../middleware/auth.js";
import { assert } from "../../utils/errors.js";
const Image = mongoose.model(
  "ProductImage",
  new mongoose.Schema(
    {
      organization: { type: mongoose.Schema.Types.ObjectId, required: true },
      product: { type: mongoose.Schema.Types.ObjectId, required: true },
      contentType: { type: String, required: true },
      data: { type: Buffer, required: true, select: false },
    },
    { timestamps: true, strict: "throw" },
  ).index({ organization: 1, product: 1 }, { unique: true }),
);
const router = Router();
router.get("/product-images/:id", async (req, res) => {
  const record = await Image.findOne({
    organization: req.tenant,
    product: req.params.id,
  }).select("+data");
  res.json({
    data: record
      ? {
          contentType: record.contentType,
          base64: record.data.toString("base64"),
          updatedAt: record.updatedAt,
        }
      : null,
  });
});
router.put(
  "/product-images/:id",
  writeAccess,
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "1mb",
  }),
  async (req, res) => {
    assert(
      await Product.exists({
        _id: req.params.id,
        organization: req.tenant,
        archived: false,
      }),
      404,
      "Product not found",
    );
    const bytes = req.body;
    assert(
      Buffer.isBuffer(bytes) && bytes.length > 12 && bytes.length <= 1048576,
      400,
      "Choose a JPEG, PNG or WebP image of up to 1 MB",
    );
    const png = bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp =
      bytes.subarray(0, 4).toString() === "RIFF" &&
      bytes.subarray(8, 12).toString() === "WEBP";
    const mime = png
      ? "image/png"
      : jpeg
        ? "image/jpeg"
        : webp
          ? "image/webp"
          : null;
    assert(
      mime && mime === req.get("Content-Type"),
      400,
      "Image signature does not match the declared format",
    );
    await Image.findOneAndUpdate(
      { organization: req.tenant, product: req.params.id },
      { $set: { data: bytes, contentType: mime } },
      { upsert: true, runValidators: true },
    );
    res.json({ data: { saved: true } });
  },
);
router.get("/photo-review", async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const products = await Product.aggregate([
    {
      $match: {
        organization: new mongoose.Types.ObjectId(req.tenant),
        archived: false,
      ...(req.query.q?{$or:[{name:{$regex:String(req.query.q).slice(0,100).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),$options:"i"}},{sku:{$regex:String(req.query.q).slice(0,100).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),$options:"i"}}]}:{}),
      },
    },
    {
      $lookup: {
        from: "productimages",
        localField: "_id",
        foreignField: "product",
        as: "_images",
        pipeline: [
          { $match: { organization: new mongoose.Types.ObjectId(req.tenant) } },
          { $project: { _id: 1 } },
        ],
      },
    },
    { $match: { "_images.0": { $exists: false } } },
    { $project: { name: 1, sku: 1, category: 1 } },
    { $sort: { name: 1, _id: 1 } },
    {
      $facet: {
        data: [{ $skip: (page - 1) * 20 }, { $limit: 20 }],
        count: [{ $count: "total" }],
      },
    },
  ]);
  const result = products[0];
  const total = result.count[0]?.total || 0;
  res.json({
    data: result.data,
    meta: { page, limit: 20, total, pages: Math.ceil(total / 20) },
  });
});
export default router;
