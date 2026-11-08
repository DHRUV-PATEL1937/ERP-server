import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { Organization, User } from "../src/models/index.js";
const { BOOTSTRAP_EMAIL, BOOTSTRAP_PASSWORD, ORGANIZATION_NAME, MONGODB_URI } =
  process.env;
if (
  !BOOTSTRAP_EMAIL ||
  !BOOTSTRAP_PASSWORD ||
  BOOTSTRAP_PASSWORD.length < 12 ||
  !ORGANIZATION_NAME
)
  throw new Error(
    "Set BOOTSTRAP_EMAIL, BOOTSTRAP_PASSWORD (12+ characters), ORGANIZATION_NAME",
  );
await mongoose.connect(MONGODB_URI);
const session = await mongoose.startSession();
try {
  await session.withTransaction(async () => {
    if (
      await User.exists({ email: BOOTSTRAP_EMAIL.toLowerCase() }).session(
        session,
      )
    )
      throw new Error("Account already exists; no changes made");
    const [org] = await Organization.create([{ name: ORGANIZATION_NAME }], {
      session,
    });
    await User.create(
      [
        {
          organization: org._id,
          name: "Administrator",
          email: BOOTSTRAP_EMAIL.toLowerCase(),
          passwordHash: await bcrypt.hash(BOOTSTRAP_PASSWORD, 12),
          role: "admin",
        },
      ],
      { session },
    );
  });
  console.log(
    "Organization and administrator created. Remove bootstrap credentials from the environment.",
  );
} finally {
  await session.endSession();
  await mongoose.disconnect();
}
