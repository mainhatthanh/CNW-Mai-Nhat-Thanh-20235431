require("dotenv").config();
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const Permission = require("./models/Permission");
const Role = require("./models/Role");
const User = require("./models/User");

const PERMISSIONS = [
  ["users:read", "Xem danh sách và chi tiết người dùng"],
  ["users:create", "Tạo người dùng"],
  ["users:update", "Sửa thông tin, khóa/mở khóa người dùng"],
  ["users:delete", "Xóa người dùng"],
  ["roles:read", "Xem vai trò và quyền của vai trò"],
  ["roles:create", "Tạo vai trò"],
  ["roles:update", "Sửa vai trò, thay bộ quyền của vai trò"],
  ["roles:delete", "Xóa vai trò"],
  ["roles:assign", "Gán / gỡ vai trò cho người dùng"],
  ["permissions:read", "Xem danh mục quyền"],
].map(([code, description]) => ({ code, resource: code.split(":")[0], action: code.split(":")[1], description }));

// Ma trận quyền ở mục II.1.5 của đề
const ROLES = [
  { code: "super-admin", name: "Quản trị viên tối cao", isSystem: true,
    description: "Toàn quyền hệ thống", permissions: PERMISSIONS.map((p) => p.code) },
  { code: "user-manager", name: "Quản lý người dùng", isSystem: true,
    description: "Quản lý tài khoản và gán vai trò",
    permissions: ["users:read", "users:create", "users:update", "roles:read", "roles:assign", "permissions:read"] },
  { code: "auditor", name: "Kiểm toán viên", isSystem: true,
    description: "Chỉ xem người dùng, vai trò, quyền",
    permissions: ["users:read", "roles:read", "permissions:read"] },
  { code: "member", name: "Thành viên", isSystem: true, description: "Người dùng thông thường", permissions: [] },
  // Vai trò tự tạo (không phải hệ thống)
  { code: "tro-giang", name: "Trợ giảng", isSystem: false,
    description: "Hỗ trợ xem danh sách người dùng", permissions: ["users:read", "roles:read"] },
];

// Dữ liệu tối thiểu (mục III.1.11). Bản thân ở vị trí đầu tiên.
// TODO(Thành): thay các dòng "(tên tạm)" bằng họ tên + email THẬT của thành viên nhóm BTL và các bạn ngồi xung quanh.
const USERS = [
  { email: "20235431@sis.hust.edu.vn", fullName: "Mai Nhật Thành", phone: "+84900000001", password: "Admin@2026", roles: ["super-admin"] },

  // Thành viên nhóm BTL
  { email: "nhom.tv1@sis.hust.edu.vn", fullName: "Thành viên nhóm 1 (tên tạm)", password: "Nhom@2026", roles: ["user-manager"] },
  { email: "nhom.tv2@sis.hust.edu.vn", fullName: "Thành viên nhóm 2 (tên tạm)", password: "Nhom@2026", roles: ["auditor"] },
  { email: "nhom.tv3@sis.hust.edu.vn", fullName: "Thành viên nhóm 3 (tên tạm)", password: "Nhom@2026", roles: ["auditor", "tro-giang"] },

  // Các bạn ngồi xung quanh
  { email: "bancanh1@sis.hust.edu.vn", fullName: "Bạn ngồi cạnh 1 (tên tạm)", password: "Member@2026", roles: ["member"] },
  { email: "bancanh2@sis.hust.edu.vn", fullName: "Bạn ngồi cạnh 2 (tên tạm)", password: "Member@2026", roles: ["member"] },
  { email: "bancanh3@sis.hust.edu.vn", fullName: "Bạn ngồi cạnh 3 (tên tạm)", password: "Member@2026", roles: ["member", "tro-giang"] },
  { email: "an.nguyen@sis.hust.edu.vn", fullName: "Nguyễn Văn An", phone: "+84912345678", password: "Member@2026", roles: ["member"] },

  // Tài khoản riêng cho giảng viên kiểm tra bản online (không dùng mật khẩu cá nhân)
  { email: "gv.admin@thanhmn.xyz", fullName: "GV kiểm tra – Super admin", password: "GvAdmin@2026", roles: ["super-admin"] },
  { email: "gv.manager@thanhmn.xyz", fullName: "GV kiểm tra – User manager", password: "GvManager@2026", roles: ["user-manager"] },
  { email: "gv.auditor@thanhmn.xyz", fullName: "GV kiểm tra – Auditor", password: "GvAuditor@2026", roles: ["auditor"] },
  { email: "gv.member@thanhmn.xyz", fullName: "GV kiểm tra – Member", password: "GvMember@2026", roles: ["member"] },
];

async function seed() {
  await mongoose.connect(process.env.MONGODB_URI);
  await Promise.all([Permission.deleteMany({}), Role.deleteMany({}), User.deleteMany({})]);
  await Promise.all([Permission.init(), Role.init(), User.init()]); // tạo unique index

  await Permission.insertMany(PERMISSIONS);
  const roles = await Role.insertMany(ROLES);
  const roleId = Object.fromEntries(roles.map((r) => [r.code, r._id]));

  // Tạo tuần tự theo thứ tự NGƯỢC: danh sách mặc định sắp xếp -createdAt (mới nhất trước),
  // nên người tạo sau cùng (bản thân) hiển thị ở vị trí đầu tiên
  for (const u of [...USERS].reverse()) {
    await User.create({
      email: u.email,
      fullName: u.fullName,
      phone: u.phone ?? null,
      passwordHash: await bcrypt.hash(u.password, 10),
      roles: u.roles.map((code) => roleId[code]),
    });
  }
  console.log(`Đã tạo ${PERMISSIONS.length} quyền, ${roles.length} vai trò, ${USERS.length} người dùng.`);
  await mongoose.disconnect();
}

seed().catch(async (err) => {
  console.error("Seed lỗi:", err.message);
  await mongoose.disconnect();
  process.exit(1);
});
