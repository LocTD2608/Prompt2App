# Prompt2App Enterprise Studio

Hệ thống AI Agent tùy biến trên **codebase doanh nghiệp có sẵn** chạy cô lập trong **Docker Sandbox**, phân quyền cứng 2 lớp bằng **PolicyGuard** (`prompt2app.policy.json`), vận hành chuẩn **AG-UI 1.0** (Plan Mode `interrupt -> resume`, `TOOL_CALL_*`, `STATE_DELTA`), tự động tạo **Git Checkpoints** và xuất bàn giao nhánh Git / `.patch` / Pull Request.

## Chạy & kiểm thử nhanh tại Local (Windows / macOS / Linux)

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev
```

Mở `http://localhost:3000`:
- Bật **Docker Desktop** (Windows/macOS) hoặc `dockerd` (Linux).
- Dự án mẫu `sample-base-app/` (`enterprise-portal-base`) được nạp tự động để bạn kiểm thử ngay cả luồng tùy biến vùng `[Mở]` lẫn cơ chế chặn cứng vùng `[Khóa]`.

## Triển khai lên Server Doanh nghiệp (Linux qua SSH)

```bash
git clone <URL_REPO_STUDIO> /opt/prompt2app-studio
cd /opt/prompt2app-studio
pnpm install
cp .env.example .env.local
# Cập nhật BASE_REPO_PATH, POLICY_FILE_PATH, LLM endpoint trong .env.local
pnpm build
pnpm start --port 3000
```

Truy cập từ máy cá nhân qua SSH Port Forwarding:

```bash
ssh -L 3000:localhost:3000 -L 4100:localhost:4100 -L 4101:localhost:4101 user@server-doanh-nghiep
```
