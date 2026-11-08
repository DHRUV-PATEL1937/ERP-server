import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { User, Activity } from "../src/models/index.js";
const { RESET_EMAIL, RESET_PASSWORD, MONGODB_URI } = process.env;
if (!RESET_EMAIL || !RESET_PASSWORD || RESET_PASSWORD.length < 12)
  throw new Error(
    "Set RESET_EMAIL and RESET_PASSWORD (at least 12 characters) in a trusted operator environment",
  );
await mongoose.connect(MONGODB_URI);
try {
  const user = await User.findOne({ email: RESET_EMAIL.toLowerCase() });
  if (!user) throw new Error("Account not found");
  user.passwordHash = await bcrypt.hash(RESET_PASSWORD, 12);
  user.sessionVersion += 1;
  await user.save();
  await Activity.create({
    organization: user.organization,
    actor: "System operator",
    message: `Password reset and sessions revoked for ${user.name}`,
  });
  console.log(
    "Password updated and sessions revoked. Remove RESET_PASSWORD from the environment.",
  );
} finally {
  await mongoose.disconnect();
}
