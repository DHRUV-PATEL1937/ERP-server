import { z } from "zod";
export const id = z.string().regex(/^[a-f\d]{24}$/i, "Select a valid record");
export const name = z.string().trim().min(1).max(200);
export const notes = z.string().max(5000).default("");
export const date = z.string().datetime();
export const amount = z.number().int().min(0).max(100000000);
export const quantity = z
  .number()
  .positive()
  .max(1000000)
  .refine(
    (v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 0.00001,
    "Use at most three decimal places",
  );
export const schemas = {
  categories: z.object({ name, description: notes, sortOrder:z.number().int().min(0).max(100000).default(0) }).strict(),
  "supplier-offers": z
    .object({
      product: id,
      supplier: id,
      desk:id.optional(),
      effectiveFrom:date.optional(),
      packLabel:z.string().max(100).default(""),
      price: amount,
      packQuantity: quantity.default(1),
      minimumQuantity: quantity.default(1),
      preferred: z.boolean().default(false),
      notes,
    })
    .strict(),
  "buying-windows": z.object({ name, start: date, end: date, notes }).strict(),
  harvest: z
    .object({
      name,
      product: id,
      date,
      bestBefore: date.optional(),
      quantity,
      cost: amount.default(0),
      origin: z.string().max(200).default(""),
      notes,
    })
    .strict(),
  pricing: z
    .object({
      product: id,
      customer: id.optional(),
      start: date,
      end: date,
      price: amount,
    })
    .strict(),
  "recurring-orders": z
    .object({
      name,
      customer: id,
      lines: z
        .array(z.object({ product: id, quantity }).strict())
        .min(1)
        .max(100),
      frequency: z.enum(["daily", "weekly", "fortnightly", "monthly"]),
      nextDate: date,
      endDate: date.optional(),
      notes,
    })
    .strict(),
  employees: z
    .object({
      name,
      email: z.union([z.string().email(), z.literal("")]).default(""),
      jobTitle: z.string().max(100).default(""),
    })
    .strict(),
  "pay-rates": z
    .object({
      employee: id,
      start: date,
      end: date.optional(),
      hourlyRate: amount,
    })
    .strict(),
  timesheets: z
    .object({
      employee: id,
      start: date,
      end: date,
      breakMinutes: z.number().int().min(0).max(1440).default(0),
      notes,
    })
    .strict(),
  articles: z
    .object({ name, category: name, body: z.string().trim().min(1).max(50000) })
    .strict(),
};
