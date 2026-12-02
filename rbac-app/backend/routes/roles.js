const express = require("express");
const Role = require("../models/Role");
const User = require("../models/User");
const Permission = require("../models/Permission");
const { authenticate, requirePermission } = require("../middleware/auth");
const { loadRole } = require("../middleware/load");
const { missingPermissions } = require("../utils/rbac");
const {
  fail, detail, notAllowedFields, parsePaging, parseSort, escapeRegex, pageMeta, roleView, permissionView, userView,
} = require("../utils/http");

const router = express.Router();
router.use(authenticate);

const CODE_RE = /^[a-z][a-z0-9-]{2,49}$/;

// Số người dùng (chưa bị xóa) đang mang role
const countUsers = (roleId) => User.countDocuments({ roles: roleId, status: { $ne: "deleted" } });

// Kiểm tra mảng mã quyền: đúng kiểu và tồn tại trong danh mục
async function checkPermissionList(perms) {
  if (!Array.isArray(perms) || !perms.every((p) => typeof p === "string"))
    return { status: 400, code: "VALIDATION_ERROR", message: "Dữ liệu đầu vào không hợp lệ.",
      details: [detail("permissions", "INVALID_TYPE", "permissions phải là mảng mã quyền.")] };
  const known = new Set((await Permission.find({ code: { $in: perms } })).map((p) => p.code));
  const unknown = perms.filter((p) => !known.has(p));
  if (unknown.length)
    return { status: 400, code: "PERMISSION_NOT_FOUND", message: "Có quyền không tồn tại trong danh mục.",
      details: unknown.map((p) => detail("permissions", "NOT_FOUND", `Quyền '${p}' không tồn tại.`)) };
  return null;
}

// Kiểm tra name, description (dùng cho POST và PATCH)
function checkRoleFields(body, details, required) {
  if (required || "name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) details.push(detail("name", "REQUIRED", "Tên vai trò không được để trống."));
    else if (name.length < 2 || name.length > 100)
      details.push(detail("name", "INVALID_VALUE", "Tên vai trò phải có 2–100 ký tự."));
  }
  if ("description" in body && body.description !== null && typeof body.description !== "string")
    details.push(detail("description", "INVALID_TYPE", "description phải là chuỗi."));
}

// R1. GET /roles – q, page, limit, sort (name | code | createdAt, mặc định name)
router.get("/", requirePermission("roles:read"), async (req, res) => {
  const q = req.query;
  const details = [];
  const { page, limit } = parsePaging(q, details);
  const sort = parseSort(q.sort || "name", ["name", "code", "createdAt"], details);
  if (q.q !== undefined && (typeof q.q !== "string" || q.q.trim().length < 2))
    details.push(detail("q", "TOO_SHORT", "Từ khóa tìm kiếm phải có ít nhất 2 ký tự."));
  if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

  const filter = {};
  if (q.q) {
    const re = { $regex: escapeRegex(q.q.trim()), $options: "i" };
    filter.$or = [{ name: re }, { code: re }];
  }
  const [items, totalItems] = await Promise.all([
    Role.find(filter).sort({ ...sort, _id: 1 }).skip((page - 1) * limit).limit(limit),
    Role.countDocuments(filter),
  ]);
  const counts = await Promise.all(items.map((r) => countUsers(r._id)));
  res.json({ data: items.map((r, i) => roleView(r, counts[i])), meta: pageMeta(page, limit, totalItems) });
});

// R2. POST /roles – tạo vai trò
router.post("/", requirePermission("roles:create"), async (req, res) => {
  const body = req.body || {};
  const details = notAllowedFields(body, ["code", "name", "description", "permissions"]);
  if (typeof body.code !== "string" || !body.code.trim()) details.push(detail("code", "REQUIRED", "Mã vai trò không được để trống."));
  else if (!CODE_RE.test(body.code.trim()))
    details.push(detail("code", "INVALID_VALUE", "Mã vai trò: chữ thường, số, gạch nối; 3–50 ký tự; bắt đầu bằng chữ."));
  checkRoleFields(body, details, true);
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const perms = body.permissions ?? [];
  const permError = await checkPermissionList(perms);
  if (permError) return fail(res, permError.status, permError.code, permError.message, permError.details);

  // Chống leo thang: chỉ được cấp cho vai trò những quyền mình đang có (BR-02)
  const missing = missingPermissions(perms, req.permissions);
  if (missing.length)
    return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể cấp quyền bạn không có: ${missing.join(", ")}.`);

  const code = body.code.trim();
  if (await Role.exists({ code })) return fail(res, 409, "ROLE_CODE_EXISTS", "Mã vai trò đã tồn tại.");

  const role = await Role.create({ code, name: body.name, description: body.description ?? null, permissions: [...new Set(perms)] });
  res.status(201).location(`${req.baseUrl}/${role._id}`).json(roleView(role, 0));
});

// R3. GET /roles/:roleId
router.get("/:roleId", requirePermission("roles:read"), loadRole, async (req, res) => {
  res.json(roleView(req.role, await countUsers(req.role._id)));
});

// R4. PATCH /roles/:roleId – chỉ name, description
router.patch("/:roleId", requirePermission("roles:update"), loadRole, async (req, res) => {
  const body = req.body || {};
  const details = notAllowedFields(body, ["name", "description"]);
  checkRoleFields(body, details, false);
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const role = req.role;
  if ("name" in body) role.name = body.name;
  if ("description" in body) role.description = body.description;
  await role.save();
  res.json(roleView(role, await countUsers(role._id)));
});

// R5. DELETE /roles/:roleId
router.delete("/:roleId", requirePermission("roles:delete"), loadRole, async (req, res) => {
  const role = req.role;
  if (role.isSystem) return fail(res, 409, "SYSTEM_ROLE_PROTECTED", "Không thể xóa vai trò hệ thống.");
  const inUse = await countUsers(role._id);
  if (inUse > 0)
    return fail(res, 409, "ROLE_IN_USE", `Vai trò đang được gán cho ${inUse} người dùng, hãy gỡ vai trò trước khi xóa.`);
  await User.updateMany({ roles: role._id }, { $pull: { roles: role._id } }); // dọn tham chiếu ở user đã xóa mềm
  await role.deleteOne();
  res.status(204).end();
});

// RP1. GET /roles/:roleId/permissions
router.get("/:roleId/permissions", requirePermission("roles:read"), loadRole, async (req, res) => {
  const items = await Permission.find({ code: { $in: req.role.permissions } }).sort({ resource: 1, code: 1 });
  res.json({ data: items.map(permissionView), meta: { totalItems: items.length } });
});

// RP2. PUT /roles/:roleId/permissions – thay toàn bộ bộ quyền
router.put("/:roleId/permissions", requirePermission("roles:update"), loadRole, async (req, res) => {
  const body = req.body || {};
  const details = notAllowedFields(body, ["permissions"]);
  if (!("permissions" in body)) details.push(detail("permissions", "REQUIRED", "Thiếu permissions."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const permError = await checkPermissionList(body.permissions);
  if (permError) return fail(res, permError.status, permError.code, permError.message, permError.details);

  const role = req.role;
  if (role.isSystem) return fail(res, 409, "SYSTEM_ROLE_PROTECTED", "Không thể thay đổi bộ quyền của vai trò hệ thống.");

  // Chống leo thang trên phần THAY ĐỔI: quyền thêm vào và quyền bị bớt đi đều phải là quyền mình có
  const next = [...new Set(body.permissions)];
  const added = next.filter((p) => !role.permissions.includes(p));
  const removed = role.permissions.filter((p) => !next.includes(p));
  const missing = missingPermissions([...added, ...removed], req.permissions);
  if (missing.length)
    return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể thêm/bớt quyền bạn không có: ${missing.join(", ")}.`);

  role.permissions = next;
  await role.save();
  res.json(roleView(role, await countUsers(role._id)));
});

// Mở rộng: GET /roles/:roleId/users – người dùng đang mang vai trò (cần thêm users:read)
router.get("/:roleId/users", requirePermission("roles:read", "users:read"), loadRole, async (req, res) => {
  const details = [];
  const { page, limit } = parsePaging(req.query, details);
  if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);
  const filter = { roles: req.role._id, status: { $ne: "deleted" } };
  const [items, totalItems] = await Promise.all([
    User.find(filter).sort({ fullName: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).populate("roles"),
    User.countDocuments(filter),
  ]);
  res.json({ data: items.map(userView), meta: pageMeta(page, limit, totalItems) });
});

module.exports = router;
