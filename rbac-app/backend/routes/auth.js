const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { authenticate } = require("../middleware/auth");
const { fail, detail, notAllowedFields, userView } = require("../utils/http");

const router = express.Router();
const ACCESS_TTL = Number(process.env.ACCESS_TOKEN_TTL || 3600);
const PASSWORD_RE = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

// ---- Mở rộng: giới hạn số lần đăng nhập sai (429) ----
// Lưu trong bộ nhớ theo cặp (IP, email): sai 5 lần trong 15 phút -> khóa tạm đến hết cửa sổ
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map(); // key -> { count, firstAt }

function tooManyAttempts(key) {
  const entry = failedLogins.get(key);
  if (!entry) return 0;
  const left = entry.firstAt + WINDOW_MS - Date.now();
  if (left <= 0) {
    failedLogins.delete(key);
    return 0;
  }
  return entry.count >= MAX_FAILS ? Math.ceil(left / 1000) : 0;
}

function recordFailure(key) {
  const entry = failedLogins.get(key);
  if (!entry || entry.firstAt + WINDOW_MS < Date.now()) failedLogins.set(key, { count: 1, firstAt: Date.now() });
  else entry.count += 1;
}

// A1. POST /auth/tokens – đăng nhập
router.post("/auth/tokens", async (req, res) => {
  const { grantType, email, password } = req.body || {};
  const details = [];
  if (grantType !== "password") details.push(detail("grantType", "UNSUPPORTED", "grantType phải là 'password'."));
  if (!email || typeof email !== "string") details.push(detail("email", "REQUIRED", "Thiếu email."));
  if (!password || typeof password !== "string") details.push(detail("password", "REQUIRED", "Thiếu mật khẩu."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const normalizedEmail = email.trim().toLowerCase();
  const key = `${req.ip}|${normalizedEmail}`;
  const retryAfter = tooManyAttempts(key);
  if (retryAfter) {
    res.set("Retry-After", String(retryAfter));
    return fail(res, 429, "TOO_MANY_ATTEMPTS", `Đăng nhập sai quá ${MAX_FAILS} lần. Thử lại sau ${Math.ceil(retryAfter / 60)} phút.`);
  }

  // Tài khoản đã xóa mềm coi như không tồn tại (BR-08)
  const user = await User.findOne({ email: normalizedEmail, status: { $ne: "deleted" } }).select("+passwordHash");
  const ok = user && (await bcrypt.compare(password, user.passwordHash));
  if (!ok) {
    recordFailure(key);
    // Sai email hay sai mật khẩu đều trả CÙNG một thông điệp (không lộ email nào đã đăng ký)
    return fail(res, 401, "INVALID_CREDENTIALS", "Email hoặc mật khẩu không đúng.");
  }
  failedLogins.delete(key);
  if (user.status === "locked") return fail(res, 403, "ACCOUNT_LOCKED", "Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.");

  user.lastLoginAt = new Date();
  await user.save();

  // Payload chỉ chứa sub (id người dùng), KHÔNG nhúng quyền vào token (BR-07)
  const accessToken = jwt.sign({ sub: String(user._id) }, process.env.JWT_SECRET, { expiresIn: ACCESS_TTL });
  res.set("Cache-Control", "no-store");
  res.json({ tokenType: "Bearer", accessToken, expiresIn: ACCESS_TTL });
});

// M1. GET /me – hồ sơ + quyền hiệu lực (đã sắp xếp)
const meView = (req) => ({ ...userView(req.user), permissions: [...req.permissions].sort() });

router.get("/me", authenticate, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(meView(req));
});

// Mở rộng: PATCH /me – tự sửa họ tên, số điện thoại (không được tự đổi email, status, roles)
router.patch("/me", authenticate, async (req, res) => {
  const body = req.body || {};
  const details = notAllowedFields(body, ["fullName", "phone"]);
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);
  if ("fullName" in body) req.user.fullName = body.fullName;
  if ("phone" in body) req.user.phone = body.phone === "" ? null : body.phone;
  await req.user.save();
  res.json(meView(req));
});

// Mở rộng: PUT /me/password – đổi mật khẩu của chính mình
router.put("/me/password", authenticate, async (req, res) => {
  const body = req.body || {};
  const details = notAllowedFields(body, ["currentPassword", "newPassword"]);
  if (typeof body.currentPassword !== "string" || !body.currentPassword)
    details.push(detail("currentPassword", "REQUIRED", "Thiếu mật khẩu hiện tại."));
  if (typeof body.newPassword !== "string" || !PASSWORD_RE.test(body.newPassword))
    details.push(detail("newPassword", "WEAK_PASSWORD", "Mật khẩu tối thiểu 8 ký tự, có chữ hoa, chữ số và ký tự đặc biệt."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const user = await User.findById(req.user._id).select("+passwordHash");
  if (!(await bcrypt.compare(body.currentPassword, user.passwordHash)))
    return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.",
      [detail("currentPassword", "INVALID_VALUE", "Mật khẩu hiện tại không đúng.")]);
  user.passwordHash = await bcrypt.hash(body.newPassword, 10);
  await user.save();
  res.status(204).end();
});

module.exports = router;
