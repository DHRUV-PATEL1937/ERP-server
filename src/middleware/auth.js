import jwt from "jsonwebtoken";
import { User } from "../models/index.js";
import { assert } from "../utils/errors.js";
export const authenticate = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer /, "");
    assert(token, 401, "Please sign in");
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET, {
        algorithms: ["HS256"],
      });
    } catch {
      assert(false, 401, "Session expired. Please sign in again.");
    }
    const user = await User.findById(payload.sub);
    assert(
      user?.active && user.sessionVersion === payload.version,
      401,
      "Session is no longer valid",
    );
    req.user = user;
    req.tenant = user.organization;
    next();
  } catch (e) {
    next(e);
  }
};
export const writeAccess = (req, res, next) => {
  try {
    assert(
      ["admin", "manager"].includes(req.user.role),
      403,
      "Your role is read only",
    );
    next();
  } catch (e) {
    next(e);
  }
};
