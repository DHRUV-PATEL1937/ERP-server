import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { User, Organization } from "../../models/index.js";
import { authenticate } from "../../middleware/auth.js";
import { assert } from "../../utils/errors.js";
const router = Router();
router.post(
  "/login",
  rateLimit({ windowMs: 900000, limit: 15 }),
  async (req, res) => {
    const { email, password } = z
      .object({
        email: z.string().email(),
        password: z.string().min(1).max(200),
      })
      .parse(req.body);
    const user = await User.findOne({
      email: email.toLowerCase(),
      active: true,
    }).select("+passwordHash");
    assert(
      user && (await bcrypt.compare(password, user.passwordHash)),
      401,
      "Email or password is incorrect",
    );
    const token = jwt.sign(
      { sub: String(user._id), version: user.sessionVersion },
      process.env.JWT_SECRET,
      { expiresIn: "30m", algorithm: "HS256" },
    );
    res.json({
      data: {
        token,
        user: { name: user.name, role: user.role, email: user.email },
        organization: await Organization.findById(user.organization),
      },
    });
  },
);
router.get("/me", authenticate, async (req, res) =>
  res.json({
    data: {
      user: { name: req.user.name, role: req.user.role, email: req.user.email },
      organization: await Organization.findById(req.tenant),
    },
  }),
);
router.post("/logout", authenticate, async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { sessionVersion: 1 } });
  res.json({ data: { ok: true } });
});
export default router;
