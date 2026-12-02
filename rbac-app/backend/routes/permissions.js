const express = require("express");
const Permission = require("../models/Permission");
const { authenticate, requirePermission } = require("../middleware/auth");
const { permissionView } = require("../utils/http");

const router = express.Router();

// P1. GET /permissions?resource=users – danh mục quyền (chỉ đọc)
// Express tự gắn ETag cho response và trả 304 Not Modified khi client gửi If-None-Match khớp
router.get("/", authenticate, requirePermission("permissions:read"), async (req, res) => {
  const filter = req.query.resource ? { resource: String(req.query.resource) } : {};
  const items = await Permission.find(filter).sort({ resource: 1, code: 1 });
  res.json({ data: items.map(permissionView), meta: { totalItems: items.length } });
});

module.exports = router;
