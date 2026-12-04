import { z } from "zod";
const text = z.string().trim().min(1).max(200);
const money = z.number().int().min(0).max(100000000);
export const product = z
  .object({
    name: text,
    sku: text,
    category: z.string().max(100).default("Vegetables"),
    unit: z.string().regex(/^[a-z][a-z0-9-]{0,29}$/).default("kg"),
    familyName: z.string().trim().max(200).optional(),
    grade: z.string().trim().max(100).optional(),
    price: money,
    cost: money.default(0),
    taxRate: z.union([z.literal(0), z.literal(10)]).default(0),
    reorderLevel: z.number().min(0).max(1000000).default(10),
  })
  .strict();
export const contact = z
  .object({
    name: text,
    email: z.union([z.string().email(), z.literal("")]).default(""),
    phone: z.string().max(40).default(""),
    address: z.string().max(1000).default(""),
    abn: z.string().max(40).default(""),
    notes: z.string().max(2000).default(""),
    customerType: z.enum(["retailer", "wholesaler"]).optional(),
  })
  .strict();
export const document = z
  .object({
    contact: z.string().regex(/^[a-f\d]{24}$/i),
    supplierDesk: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    lines: z
      .array(
        z
          .object({
            product: z.string().regex(/^[a-f\d]{24}$/i),
            quantity: z
              .number()
              .positive()
              .max(1000000)
              .refine(
                (v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 0.00001,
                "Use at most three decimal places",
              ),
            price: money.optional(),
            salesUnit: z.string().max(30).optional(),
            manualPrice: money.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    date: z.string().datetime().optional(),
    dueDate: z.string().datetime().optional(),
    deliveryDate: z.string().datetime().optional(),
    clientNotes:z.string().max(2000).optional(),
    notes: z.string().max(2000).default(""),
  })
  .strict();
export const expense = z
  .object({
    name: text,
    amount: money.refine((x) => x > 0),
    date: z.string().datetime(),
    category: text,
    notes: z.string().max(2000).default(""),
  })
  .strict();
export const validate = (schema) => (req, res, next) => {
  try {
    req.body = schema.parse(req.body);
    next();
  } catch (e) {
    next(e);
  }
};
