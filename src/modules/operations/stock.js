import { Batch } from "../../models/operations.js";
import { assert } from "../../utils/errors.js";
export const roundQuantity = (v) => Math.round(v * 1000) / 1000;
export async function consumeBatches(tenant, product, quantity, session, capture = []) {
  const batches = await Batch.find({
    organization: tenant,
    product: product._id,
    remaining: { $gt: 0 },
  })
    .sort({ receivedAt: 1, _id: 1 })
    .session(session);
  const tracked = roundQuantity(batches.reduce((s, b) => s + b.remaining, 0));
  const untracked = Math.max(
    0,
    roundQuantity(product.stock + quantity - tracked),
  );
  let needed = quantity,
    cost = 0;
  for (const batch of batches) {
    if (
      batch.bestBefore &&
      batch.bestBefore < new Date(new Date().toISOString().slice(0, 10))
    )
      continue;
    const take = Math.min(needed, batch.remaining);
    if (!take) break;
    batch.remaining = roundQuantity(batch.remaining - take);
    capture.push({product:product._id,batch:batch._id,quantity:take});
    await batch.save({ session });
    cost += Math.round(take * batch.cost);
    needed = roundQuantity(needed - take);
  }
  assert(
    needed <= untracked,
    409,
    "Available unexpired batch stock is insufficient",
  );
  cost += Math.round(needed * product.cost);
  if(needed)capture.push({product:product._id,quantity:needed});
  return cost;
}
