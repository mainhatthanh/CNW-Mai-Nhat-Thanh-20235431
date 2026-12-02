const express = require("express");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Role = require("../models/Role");
const { authenticate, requirePermission } = require("../middleware/auth");
const { loadUser, loadRole } = require("../middleware/load");
const { missingPermissions, isLastSuperAdmin, removesLastSuperAdmin } = require("../utils/rbac");
const {
  fail, detail, notAllowedFields, isObjectId, parsePaging, parseSort, escapeRegex, pageMeta, userView, roleSummary,
} = require("../utils/http");

const router = express.Router();
router.use(authenticate); // mọi endpoint dưới đây đều cần đăng nhập

const EMAIL_RE = /^\S+@\S+\.\S+$/;
const PHONE_RE = /^\+[1-9]\d{7,14}$/;
const PASSWORD_RE = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const sameId = (a, b) => String(a) === String(b);
const normalizePhone = (v) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim());

// Kiểm tra email, fullName, phone. required = true khi tạo mới (thiếu là lỗi),
// false khi PATCH (chỉ kiểm tra trường có gửi lên)
function checkProfileFields(body, details, required) {
  if (required || "email" in body) {
    if (typeof body.email !== "string" || !body.email.trim())
      details.push(detail("email", "REQUIRED", "Email không được để trống."));
    else if (!EMAIL_RE.test(body.email.trim()))
      details.push(detail("email", "INVALID_VALUE", "Email không đúng định dạng."));
  }
  if (required || "fullName" in body) {
    const name = typeof body.fullName === "string" ? body.fullName.trim() : "";
    if (!name) details.push(detail("fullName", "REQUIRED", "Họ tên không được để trống."));
    else if (name.length < 2 || name.length > 100)
      details.push(detail("fullName", "INVALID_VALUE", "Họ tên phải có 2–100 ký tự."));
  }
  if ("phone" in body && normalizePhone(body.phone) !== null) {
    if (typeof body.phone !== "string" || !PHONE_RE.test(body.phone.trim()))
      details.push(detail("phone", "INVALID_VALUE", "Số điện thoại theo định dạng E.164, ví dụ +84912345678."));
  }
}

// U1. GET /users – tìm kiếm, lọc, sắp xếp, phân trang
router.get("/", requirePermission("users:read"), async (req, res) => {
  const q = req.query;
  const details = [];
  const { page, limit } = parsePaging(q, details);
  const sort = parseSort(q.sort || "-createdAt", ["fullName", "email", "createdAt", "lastLoginAt"], details);
  if (q.status !== undefined && !["active", "locked"].includes(q.status))
    details.push(detail("status", "INVALID_VALUE", "status phải là active hoặc locked."));
  if (q.roleId !== undefined && !isObjectId(q.roleId))
    details.push(detail("roleId", "INVALID_VALUE", "roleId phải là ObjectId hợp lệ."));
  if (q.q !== undefined && (typeof q.q !== "string" || q.q.trim().length < 2))
    details.push(detail("q", "TOO_SHORT", "Từ khóa tìm kiếm phải có ít nhất 2 ký tự."));
  if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

  const filter = { status: q.status || { $ne: "deleted" } }; // không bao giờ trả người dùng đã xóa
  if (q.roleId) filter.roles = q.roleId; // mảng roles chứa phần tử roleId
  if (q.q) {
    const re = { $regex: escapeRegex(q.q.trim()), $options: "i" };
    filter.$or = [{ fullName: re }, { email: re }];
  }

  // find và countDocuments chạy song song; thêm _id vào sort để thứ tự ổn định giữa các trang
  const [items, totalItems] = await Promise.all([
    User.find(filter).sort({ ...sort, _id: 1 }).skip((page - 1) * limit).limit(limit).populate("roles"),
    User.countDocuments(filter),
  ]);
  res.json({ data: items.map(userView), meta: pageMeta(page, limit, totalItems) });
});

// U2. POST /users – tạo người dùng
router.post("/", requirePermission("users:create"), async (req, res) => {
  const body = req.body || {};
  // 1. Allow-list + validation
  const details = notAllowedFields(body, ["email", "fullName", "phone", "password", "roleIds"]);
  checkProfileFields(body, details, true);
  if (!body.password) details.push(detail("password", "REQUIRED", "Mật khẩu không được để trống."));
  else if (typeof body.password !== "string" || !PASSWORD_RE.test(body.password))
    details.push(detail("password", "WEAK_PASSWORD", "Mật khẩu tối thiểu 8 ký tự, có chữ hoa, chữ số và ký tự đặc biệt."));
  if (body.roleIds !== undefined && (!Array.isArray(body.roleIds) || !body.roleIds.every(isObjectId)))
    details.push(detail("roleIds", "INVALID_VALUE", "roleIds phải là mảng ObjectId hợp lệ."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  // 2. Vai trò: có roleIds -> cần roles:assign, mọi role phải tồn tại, không vượt quyền người gọi
  let roles = [];
  const roleIds = [...new Set(body.roleIds || [])];
  if (roleIds.length) {
    if (!req.permissions.has("roles:assign"))
      return fail(res, 403, "FORBIDDEN", "Gán vai trò khi tạo người dùng cần quyền roles:assign.");
    roles = await Role.find({ _id: { $in: roleIds } });
    if (roles.length !== roleIds.length) return fail(res, 400, "ROLE_NOT_FOUND", "Có vai trò không tồn tại trong roleIds.");
    const missing = missingPermissions(roles.flatMap((r) => r.permissions), req.permissions);
    if (missing.length)
      return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gán vai trò có quyền bạn không có: ${missing.join(", ")}.`);
  } else {
    roles = await Role.find({ code: "member" }); // mặc định
  }

  // 3. Email trùng -> 409 (kiểm tra trước để trả lỗi rõ ràng; unique index là lưới an toàn)
  const email = body.email.trim().toLowerCase();
  if (await User.exists({ email })) return fail(res, 409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.");

  // 4. Tạo – lỗi validation của schema được error handler chuyển thành 400
  const user = await User.create({
    email,
    fullName: body.fullName,
    phone: normalizePhone(body.phone),
    passwordHash: await bcrypt.hash(body.password, 10),
    roles: roles.map((r) => r._id),
  });
  await user.populate("roles");
  res.status(201).location(`${req.baseUrl}/${user._id}`).json(userView(user));
});

// U3. GET /users/:userId – chi tiết
router.get("/:userId", requirePermission("users:read"), loadUser, (req, res) => res.json(userView(req.target)));

// U4. PATCH /users/:userId – cập nhật một phần, khóa/mở khóa
router.patch("/:userId", requirePermission("users:update"), loadUser, async (req, res) => {
  const body = req.body || {};
  const user = req.target;
  const details = notAllowedFields(body, ["fullName", "phone", "email", "status"]);
  checkProfileFields(body, details, false);
  if ("status" in body && !["active", "locked"].includes(body.status))
    details.push(detail("status", "INVALID_VALUE", "status chỉ nhận active hoặc locked."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  if (body.status === "locked") {
    if (sameId(user._id, req.user._id))
      return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự khóa tài khoản của mình.");
    if (await isLastSuperAdmin(user))
      return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể khóa super-admin đang hoạt động cuối cùng.");
  }

  if ("email" in body) {
    body.email = body.email.trim().toLowerCase();
    if (body.email !== user.email && (await User.exists({ email: body.email, _id: { $ne: user._id } })))
      return fail(res, 409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.");
  }
  if ("phone" in body) body.phone = normalizePhone(body.phone);

  // Chỉ gán những trường có trong body; trường không gửi giữ nguyên
  for (const k of ["fullName", "phone", "email", "status"]) if (k in body) user[k] = body[k];
  await user.save(); // save() chạy lại validator của schema
  res.json(userView(user));
});

// U5. DELETE /users/:userId – xóa mềm
router.delete("/:userId", requirePermission("users:delete"), loadUser, async (req, res) => {
  const user = req.target;
  if (sameId(user._id, req.user._id))
    return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự xóa tài khoản của mình.");
  if (await isLastSuperAdmin(user))
    return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể xóa super-admin đang hoạt động cuối cùng.");
  user.status = "deleted";
  await user.save();
  res.status(204).end();
});

// UR1. GET /users/:userId/roles
router.get("/:userId/roles", requirePermission("users:read"), loadUser, (req, res) => {
  const data = req.target.roles.filter((r) => r && r.code).map(roleSummary);
  res.json({ data, meta: { totalItems: data.length } });
});

// Mở rộng: GET /users/:userId/permissions – quyền hiệu lực và nguồn gốc (từ vai trò nào)
router.get("/:userId/permissions", requirePermission("users:read"), loadUser, (req, res) => {
  const sources = {};
  for (const role of req.target.roles.filter((r) => r && r.code))
    for (const p of role.permissions) (sources[p] ||= []).push(role.code);
  const data = Object.keys(sources).sort().map((code) => ({ code, sources: sources[code] }));
  res.json({ data, meta: { totalItems: data.length } });
});

// UR2. PUT /users/:userId/roles/:roleId — gán vai trò (idempotent)
router.put("/:userId/roles/:roleId", requirePermission("roles:assign"), loadUser, loadRole, async (req, res) => {
  const missing = missingPermissions(req.role.permissions, req.permissions);
  if (missing.length)
    return fail(res, 403, "PRIVILEGE_ESCALATION",
      `Không thể gán vai trò '${req.role.code}' vì bạn không có quyền: ${missing.join(", ")}.`);
  await User.updateOne({ _id: req.target._id }, { $addToSet: { roles: req.role._id } }); // không tạo bản trùng
  res.status(204).end();
});

// UR3. DELETE /users/:userId/roles/:roleId — gỡ vai trò (idempotent)
router.delete("/:userId/roles/:roleId", requirePermission("roles:assign"), loadUser, loadRole, async (req, res) => {
  if (sameId(req.target._id, req.user._id))
    return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự gỡ vai trò của chính mình.");
  const missing = missingPermissions(req.role.permissions, req.permissions);
  if (missing.length)
    return fail(res, 403, "PRIVILEGE_ESCALATION",
      `Không thể gỡ vai trò '${req.role.code}' vì bạn không có quyền: ${missing.join(", ")}.`);
  if (await removesLastSuperAdmin(req.target, req.role._id))
    return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể gỡ vai trò của super-admin đang hoạt động cuối cùng.");
  await User.updateOne({ _id: req.target._id }, { $pull: { roles: req.role._id } });
  res.status(204).end();
});

module.exports = router;
