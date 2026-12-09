# Tài liệu Bàn giao Dự án — Prompt2App Enterprise Studio & D2AI Lab Frontend

> **Mục tiêu:** Hướng dẫn thành viên mới nắm nhanh vị trí mã nguồn, kiến trúc cô lập Staging, bộ template giao diện/animation, và các lệnh vận hành an toàn trên server `192.168.30.28`.

---

## 1. Tổng quan kiến trúc & địa chỉ chạy thực tế

| Thành phần | Địa chỉ / Mạng | Vai trò |
| :--- | :--- | :--- |
| **Prompt2App Studio** | `http://192.168.30.28:3200` (host network, port `3200`) | Giao diện Admin & Customer để dựng sandbox, chat AI chỉnh UI, xem diff, rollback & xuất `.patch` |
| **Live Preview Sandboxes** | `http://192.168.30.28:4100` – `4199` | Container Next.js `dev` tách biệt cho từng phiên tùy biến (`p2a-sess-*`) |
| **D2AI Staging Backend & DB** | Mạng Docker nội bộ `d2ai-p2a-staging_default` (không mở port ra ngoài) | Bản sao cô lập của backend (`d2ai-rms-backend`) + PostgreSQL đã khử sạch token/job ngoài |
| **Production NCKH (`d2ai.ript.vn`)** | Mạng Docker `d2ai-rms_default` | Hệ thống chạy thật — **tách biệt 100%**, không bao giờ bị sandbox chạm vào |

### Cơ chế LLM & Tài khoản
- **LLM chính:** Google Gemini (`DEFAULT_PROVIDER=gemini`, `GEMINI_MODEL=gemini-3.5-flash-lite`).
- **LLM dự phòng tự động 2 chiều (`Gemini ↔ OpenRouter`):** OpenRouter (`OPENAI_BASE_URL=https://openrouter.ai/api/v1`, `OPENAI_MODEL=openai/gpt-4o-mini`). Khi một bên lỗi hoặc hết quota (`429`/`402`), hệ thống tự chuyển sang bên còn lại, đặt cooldown `5 phút` và ghi sự kiện `PROVIDER_FAILOVER` vào Audit Log.
- **Tài khoản đăng nhập Studio & Staging:** lưu riêng trong `.env.local` (`STUDIO_AUTH_USERS`) và tài khoản test trong DB staging (`admin@staging.d2ai.vn`, xem/tạo lại bằng `sync-from-prod.sh`).

---

## 2. Bản đồ thư mục & quyền hệ thống

| Thư mục | Nhánh / Remote Git | Nội dung chính |
| :--- | :--- | :--- |
| `/home/ai_team/dung/prompt2app-studio` | `main` · `https://github.com/LocTD2608/Prompt2App.git` | Mã nguồn Prompt2App Studio, `docker-compose.yml`, `.env.local` |
| `/home/ai_team/dung/prompt2app-studio/d2ai-staging` | Thư mục local (chưa commit) | `compose.yml`, `.env.staging`, `sync-from-prod.sh` cho stack Staging |
| `/home/ai_team/dung/nckh/frontend` | `010-monthly-kpi-report` · `git@gitlab.com:dungdungptit/d2ai-lab.git` | Base Code Frontend D2AI Lab (được mount `:ro` vào Studio tại `/opt/enterprise-app`) |
| `/home/ai_team/dung/prompt2app-sandboxes` | Runtime data | Mã nguồn clone của từng phiên, `sessions.json`, `audit.jsonl`, và file `.patch` xuất bàn giao |

### Lưu ý quyền Linux cho thành viên mới
1. User Linux của thành viên mới phải nằm trong group `ai_team` và `docker` (`id` để kiểm tra).
2. Các tệp chứa bí mật `/home/ai_team/dung/prompt2app-studio/.env.local` và `/home/ai_team/dung/prompt2app-studio/d2ai-staging/.env.staging` đang đặt quyền `chmod 600` (thuộc user `ubuntu`) — không commit lên Git và không chia sẻ key ra chat/log.

---

## 3. Các thay đổi local hiện có (chưa commit/push)

Nếu clone mới từ GitHub/GitLab mà chưa commit các thay đổi dưới đây, hệ thống sẽ thiếu các bản vá chạy trên server này:

### Tại `/home/ai_team/dung/prompt2app-studio`
- `docker-compose.yml`: chạy cổng `3200` (`network_mode: host`), mount `/home/ai_team/dung/nckh/frontend:/opt/enterprise-app:ro` và `/home/ai_team/dung/prompt2app-sandboxes:/opt/prompt2app-sandboxes`.
- `src/hooks/useEnterpriseAgent.ts`: thêm `safeRandomId()` thay `crypto.randomUUID()` để gửi prompt & rollback hoạt động ổn định qua HTTP IP LAN (`http://192.168.30.28:3200`).
- `src/lib/agent/providers.ts`, `src/lib/agent/orchestrator.ts`, `src/lib/types.ts`: hỗ trợ tự động failover 2 chiều `Gemini ↔ OpenRouter` kèm cooldown 5 phút và `AuditAction` `"PROVIDER_FAILOVER"`.
- `src/lib/agent/__tests__/provider-failover.test.ts`: 3 unit test kiểm chứng failover 2 chiều và fallback về Mock.
- `d2ai-staging/`: toàn bộ cấu hình stack backend/DB Staging + script `sync-from-prod.sh`.

### Tại `/home/ai_team/dung/nckh/frontend`
- `prompt2app.policy.json`: khai báo vùng **Mở** (`src/themes/**`, `src/app/globals.css`, `src/app/[(]public[)]/**`, `src/components/ui/**`, `src/components/home/**`), vùng **Khóa** (`src/themes/theme-runtime.tsx`, `src/middleware.ts`, `src/lib/**`, `src/app/[(]auth[)]/**`, `src/app/[(]app[)]/**`, `src/app/[(]mini[)]/**`, `src/app/kiosk/**`, `package.json`, ...), `buildCheckCommand` chạy `tsc --noEmit --incremental false` + `eslint`.
- `Dockerfile.p2a`: image cache sẵn `node_modules` (`node:22-alpine`) để khởi tạo sandbox mới trong vài giây.
- `next.config.ts`: thêm `"192.168.30.28"` vào `allowedDevOrigins` để `/_next/*` và HMR hoạt động qua IP LAN.
- `src/themes/theme-config.ts`, `src/themes/presets.css`, `src/themes/theme-runtime.tsx`: bộ template Theme, Motion Graphics & Hover toàn app.
- `src/app/globals.css`, `src/app/layout.tsx`, `src/app/providers.tsx`, `src/components/app-shell.tsx`, `src/app/(public)/layout.tsx`: gắn `data-theme`/`data-motion`/`data-hover`, `PageTransition` khi đổi route, và `suppressHydrationWarning` trên `<body>`.

---

## 4. Bộ Template Theme, Motion & Hover sẵn có (`src/themes/`)

Cơ chế phân quyền giúp AI sửa nhanh mà không làm hỏng hệ thống:
- **Được sửa (`EDITABLE`):** `src/themes/theme-config.ts` và `src/themes/presets.css`.
- **Khóa cứng (`LOCKED`):** `src/themes/theme-runtime.tsx` (cầu nối đồng bộ `<html>` dataset & `PageTransition`).
- **Mặc định an toàn cho Production:** `theme: "default"`, `motion: "none"`, `hover: "subtle"` (không thay đổi giao diện gốc khi chưa bật preset).

| Nhóm | Các mẫu sẵn có | Phạm vi tác động |
| :--- | :--- | :--- |
| **`theme` (6 mẫu)** | `default`, `neon-cyber`, `royal-blue`, `emerald-glass`, `sunset-warm`, `minimal-mono` | Đổi bảng màu `:root`, nền gradient & style card cho cả trang công khai và sau đăng nhập |
| **`motion` (6 mẫu)** | `none`, `slide-window`, `fade-scale`, `spring-pop`, `cyber-glitch`, `smooth-float` | Animation khi chuyển trang/menu (`page-transition`), đổi tab (`tabs-content`), hiện thẻ (`card`), mở hộp thoại (`dialog-content`) |
| **`hover` (4 mẫu)** | `subtle`, `neon-glow`, `lift-shadow`, `magnetic-press` | Hiệu ứng hover & shadow cho `button`, `card`, `nav-item`, `tabs-trigger` |

---

## 5. Các lệnh vận hành thường dùng

### 5.1. Kiểm tra trạng thái container & healthcheck
```bash
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}" | grep -E "NAMES|prompt2app|d2ai-p2a-staging|p2a-sess"
curl -sS http://127.0.0.1:3200/api/health
docker exec d2ai-p2a-staging-api-1 curl -fsS http://localhost:8000/api/health
```

### 5.2. Rebuild / khởi động lại Studio (sau khi sửa code hoặc `.env.local`)
```bash
cd /home/ai_team/dung/prompt2app-studio
docker compose up -d --build
```
*(Nếu chỉ sửa `.env.local` mà không sửa code, dùng `docker compose up -d --force-recreate enterprise-studio`.)*

### 5.3. Chạy `typecheck` và `unit tests` của Studio
```bash
docker exec \
  -e STUDIO_AUTH_ENABLED=false \
  -e PREVIEW_BIND_HOST=127.0.0.1 \
  -e SANDBOX_MEMORY_LIMIT=1536m \
  -e SANDBOX_CPU_LIMIT=1.5 \
  -e SANDBOX_PIDS_LIMIT=256 \
  -e SANDBOX_ROOT=/tmp/p2a-test-sandboxes \
  -e SANDBOX_HOST_ROOT= \
  -e DOCKER_NETWORK= \
  -e HIDE_SAMPLE_PROJECT=false \
  -e PREVIEW_PUBLIC_URL_TEMPLATE= \
  -e DEFAULT_PROVIDER=auto \
  -e GEMINI_API_KEY= \
  -e OPENAI_API_KEY= \
  -e OPENAI_BASE_URL= \
  prompt2app-studio-enterprise-studio-1 sh -lc 'pnpm typecheck && pnpm test && rm -rf /tmp/p2a-test-sandboxes'
```

### 5.4. Làm mới dữ liệu Staging từ Production
```bash
bash /home/ai_team/dung/prompt2app-studio/d2ai-staging/sync-from-prod.sh
```
*(Script chỉ đọc từ `d2ai-rms-db-1` và `d2ai-rms_storage:ro`, tự xóa token/job nền bên Staging và in ra mật khẩu tạm nếu tạo mới `admin@staging.d2ai.vn`.)*

### 5.5. Thêm tài khoản đăng nhập Studio cho thành viên mới
1. Mở `/home/ai_team/dung/prompt2app-studio/.env.local`.
2. Thêm `,ten_user:mat_khau_manh` vào cuối dòng `STUDIO_AUTH_USERS=...`.
3. Chạy: `cd /home/ai_team/dung/prompt2app-studio && docker compose up -d --force-recreate enterprise-studio`.

---

## 6. Lưu ý an toàn & xử lý sự cố hay gặp

1. **Giữ tách mạng Staging (`d2ai-p2a-staging_default`):** Không đặt `DOCKER_NETWORK=d2ai-rms_default` trong `.env.local` nếu gửi Link Khách ra ngoài để tránh ghi nhầm vào DB hoặc bắn thông báo Telegram/Plane của production.
2. **Không giảm RAM sandbox dưới `4096m`:** Next.js dev (~3.600 modules) + `tsc` chạy song song vượt quá `2048m` sẽ bị `OOMKilled` (exit `137`) khiến Preview báo `refused to connect`. Giữ `SANDBOX_MEMORY_LIMIT=4096m` và `SANDBOX_PIDS_LIMIT=512`.
3. **Không đưa `NODE_ENV` vào `envPassthroughAllowlist`:** Container Studio chạy `NODE_ENV=production`; nếu truyền vào sandbox sẽ làm `next dev` tìm `.next/required-server-files.json` và lỗi HTTP `500`.
4. **Không chạy `next build` trực tiếp trong `buildCheckCommand` của sandbox:** `next build` ghi đè thư mục `.next` đang chạy của `next dev`. Chỉ dùng `npx tsc --noEmit --incremental false && npx eslint ...`.
5. **Lỗi hydration `bis_skin_checked="1"` trên Preview:** Do extension trình duyệt (như **Urban VPN Proxy**) tiêm thuộc tính vào DOM trước khi React hydrate. Mở cửa sổ ẩn danh (`Ctrl+Shift+N`) hoặc tắt extension cho `192.168.30.28`.
6. **Chú ý ký tự ngoặc đơn `(public)` trong `picomatch`:** Trong `prompt2app.policy.json`, mọi thư mục Next.js route group phải viết escape dạng `[(]public[)]/**`, `[(]auth[)]/**`, `[(]app[)]/**`.
