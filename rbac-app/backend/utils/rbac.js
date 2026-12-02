const Role = require("../models/Role");
const User = require("../models/User");

// Những quyền trong danh sách mà người gọi KHÔNG có (dùng chống leo thang đặc quyền - BR-02)
const missingPermissions = (codes, myPermissions) => [...new Set(codes)].filter((c) => !myPermissions.has(c));

// user có phải super-admin active cuối cùng không (BR-04)
async function isLastSuperAdmin(user) {
  const sa = await Role.findOne({ code: "super-admin" });
  if (!sa || user.status !== "active" || !user.roles.some((r) => String(r._id || r) === String(sa._id))) return false;
  const others = await User.countDocuments({ _id: { $ne: user._id }, status: "active", roles: sa._id });
  return others === 0;
}

// Gỡ vai trò roleId khỏi user có làm hệ thống mất super-admin active cuối cùng không
async function removesLastSuperAdmin(user, roleId) {
  const sa = await Role.findOne({ code: "super-admin" });
  if (!sa || String(sa._id) !== String(roleId)) return false;
  return isLastSuperAdmin(user);
}

module.exports = { missingPermissions, isLastSuperAdmin, removesLastSuperAdmin };
