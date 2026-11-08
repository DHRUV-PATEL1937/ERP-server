import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { Organization, Product } from "../src/models/index.js";

const uri = "mongodb://127.0.0.1:27117/harvest_local?replicaSet=rs0";
const rows = JSON.parse(await readFile(
  new URL("./reference-catalogue.json", import.meta.url),
  "utf8",
));
const sampleSkus = ["VEG-001", "VEG-002", "FRT-001", "HRB-001", "VEG-003", "FRT-002"];
const weight = /^(\d+(?:\.\d+)?)\s*(kg|g)(?:\s|$)/i;

function unitFactor(label, unit, defaultLabel) {
  if (label === unit || (label === "each" && unit === "piece")) return 1;
  const pack = label.match(weight);
  if (unit === "kg" && pack) return Number(pack[1]) / (pack[2] === "g" ? 1000 : 1);
  if (label === defaultLabel && !pack) return 1;
  const count = label.match(/^(?:crate|tray|box) of (\d+)$/i);
  if (count && ["piece", "bunch"].includes(unit)) return Number(count[1]);
  return undefined;
}

await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
try {
  const org = await Organization.findOne({ name: "Harvest Farmers Market" });
  if (!org || await Product.countDocuments({
    organization: org._id, sku: { $in: sampleSkus },
  }) !== sampleSkus.length) {
    throw new Error("Expected the dedicated seeded Harvest demo organization.");
  }
  const operations = rows.map((row, position) => {
    const defaultLabel = row.options.find(option => option.default)?.label || row.unit;
    const useWeightBase = weight.test(defaultLabel) && row.options.some(option => option.label === "kg");
    const unit = useWeightBase ? "kg" : row.unit === "each" ? "piece" : row.unit;
    const labels = [defaultLabel, ...row.options.filter(option => !option.default).map(option => option.label)];
    const options = labels.map(label => ({ label, factor: unitFactor(label, unit, defaultLabel) }));
    const sku = "REF-" + createHash("sha256").update(row.category + "/" + row.name).digest("hex").slice(0, 12).toUpperCase();
    return {
      updateOne: {
        filter: { organization: org._id, sku },
        update: {
          $set: { referenceCatalogue: { position, options } },
          $setOnInsert: {
            name: row.name, category: row.category, unit, currency: org.currency,
            price: 500, stock: 0,
          },
        },
        upsert: true,
      },
    };
  });
  if (operations.length !== 116 || new Set(operations.map(op => op.updateOne.filter.sku)).size !== 116) {
    throw new Error("Expected 116 distinct reference products.");
  }
  await mongoose.connection.transaction(async session => {
    await Product.bulkWrite(operations, { session });
    await Product.updateMany(
      { organization: org._id, sku: { $in: sampleSkus } },
      { $set: { portalVisible: false } },
      { session },
    );
  });
  console.log("Imported 116 reference products into the local demo. New products use sample prices.");
} finally {
  await mongoose.disconnect();
}
