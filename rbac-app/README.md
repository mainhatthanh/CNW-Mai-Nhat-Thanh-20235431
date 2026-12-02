# Bài tập Fullstack – Quản lý người dùng và phân quyền RBAC

IT4409 – Mai Nhật Thành – 20235431

```
rbac-app/
├── backend/    Express 5 + Mongoose 9 (REST API /api/v1)
├── frontend/   index.html (React 18 CDN + Axios)
└── postman/    RBAC-T01-T24.postman_collection.json
```

## Chạy ở máy

```bash
cd backend
npm install
cp .env.example .env      # điền MONGODB_URI, JWT_SECRET
node seed.js              # XÓA dữ liệu cũ rồi tạo quyền, vai trò, người dùng mẫu
npm start                 # http://localhost:3001
```

Frontend: mở `frontend/index.html` bằng VS Code Live Server (`http://127.0.0.1:5500`), không mở bằng `file://`.
Khi chạy trên `localhost`/`127.0.0.1`, Frontend gọi `http://localhost:3001/api/v1`; trên bản online gọi Backend trên Render.

## Kiểm thử

Import `postman/RBAC-T01-T24.postman_collection.json` vào Postman, chạy bằng Collection Runner.
Đổi biến `baseUrl` sang `https://<backend>/api/v1` để chạy trên bản online. Có thể chạy bằng newman:

```bash
newman run postman/RBAC-T01-T24.postman_collection.json --env-var baseUrl=http://localhost:3001/api/v1
```

## Triển khai

- Backend: Render Web Service, Root Directory `rbac-app/backend`, Build `npm install`, Start `node server.js`,
  Health Check Path `/healthz`. Biến môi trường: `MONGODB_URI`, `JWT_SECRET`, `ACCESS_TOKEN_TTL`, `CORS_ORIGINS`.
- Frontend: Vercel (cùng repo), https://www.thanhmn.xyz/rbac-app/frontend/
- CSDL: MongoDB Atlas, database `it4409_rbac`.
