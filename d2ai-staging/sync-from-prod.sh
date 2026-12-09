#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "[1/5] Stopping staging api briefly to avoid DB lock during restore..."
docker compose --env-file .env.staging stop api >/dev/null 2>&1 || true

echo "[2/5] Cloning production PostgreSQL (read-only pg_dump) -> d2ai-p2a-staging-db-1..."
docker exec d2ai-rms-db-1 sh -lc 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --no-privileges' \
  | docker exec -i d2ai-p2a-staging-db-1 psql -U rms -d rms -v ON_ERROR_STOP=1 >/dev/null

echo "[3/5] Sanitizing external integrations, tokens & queued jobs in staging DB..."
docker exec -i d2ai-p2a-staging-db-1 psql -U rms -d rms -v ON_ERROR_STOP=1 <<'SQL'
TRUNCATE
  google_calendar_connections,
  telegram_links,
  refresh_tokens,
  password_reset_tokens,
  kiosk_nonces,
  procrastinate_jobs,
  procrastinate_events,
  procrastinate_workers,
  procrastinate_periodic_defers
RESTART IDENTITY CASCADE;

UPDATE pm_projects SET telegram_chat_id = NULL, telegram_bot = NULL;
UPDATE pm_bot_settings SET stt_report_enabled = FALSE, plane_sync_disabled = TRUE;
UPDATE plane_connection SET auto_create_plane = FALSE;
SQL

echo "[4/5] Copying production storage (:ro) -> d2ai-p2a-staging_storage..."
docker run --rm \
  -v d2ai-rms_storage:/src:ro \
  -v d2ai-p2a-staging_storage:/dst \
  alpine sh -lc 'rm -rf /dst/* && cp -a /src/. /dst/ 2>/dev/null || true'

echo "[5/5] Starting staging api and ensuring admin@staging.d2ai.vn..."
docker compose --env-file .env.staging up -d api >/dev/null
for i in $(seq 1 30); do
  if docker exec d2ai-p2a-staging-api-1 curl -fsS http://localhost:8000/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec d2ai-p2a-staging-api-1 python -m app.seeds create-admin --email admin@staging.d2ai.vn --role admin
