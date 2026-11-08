import { PricingRule } from "../../models/operations.js";
export async function sellingPrice(tenant, product, customer, date, session) {
  const query = {
    organization: tenant,
    product: product._id,
    archived: false,
    start: { $lte: date },
    end: { $gte: date },
    $or: [{ customer }, { customer: { $exists: false } }],
  };
  const rules = await PricingRule.find(query).session(session);
  return (
    rules.find((r) => String(r.customer) === String(customer))?.price ??
    rules.find((r) => !r.customer)?.price ??
    product.price
  );
}
