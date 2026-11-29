#!/usr/bin/env bash
# Rebuild + restart BE (api+worker) and FE containers after local code changes.
set -euo pipefail

BE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
FE_DIR="$(cd "$BE_DIR/../core-backup-worker-FE" && pwd)"

# Cursor/agent sandboxes may inject a broken DOCKER_HOST; prefer the host socket.
if [[ -S /var/run/docker.sock ]]; then
  export DOCKER_HOST=unix:///var/run/docker.sock
fi

echo "==> BE build/up ($BE_DIR)"
cd "$BE_DIR"
docker compose --env-file .env build
docker compose --env-file .env up -d --remove-orphans --force-recreate
docker compose --env-file .env ps

echo "==> Wait for API"
ATTEMPT=0
until curl -fsS "http://127.0.0.1:3000/" >/dev/null; do
  ATTEMPT=$((ATTEMPT + 1))
  if [ "$ATTEMPT" -ge 40 ]; then
    echo "API did not answer on / within ~80s" >&2
    docker compose --env-file .env logs --tail 40 backup-api >&2 || true
    exit 1
  fi
  sleep 2
done
echo "API liveness OK"

echo "==> FE build/up ($FE_DIR)"
cd "$FE_DIR"
FE_COMPOSE=docker-compose.yaml
[[ -f docker-compose.yml ]] && FE_COMPOSE=docker-compose.yml
docker compose --env-file .env -f "$FE_COMPOSE" build
docker compose --env-file .env -f "$FE_COMPOSE" up -d --remove-orphans --force-recreate
docker compose --env-file .env -f "$FE_COMPOSE" ps

echo "==> Demo disk check (usedPercent should be ~40)"
curl -fsS "http://127.0.0.1:3000/api/v1/public/backup/overview" \
  | python3 -c '
import json,sys
d=json.load(sys.stdin)
disk=(d.get("data") or d).get("disk") or {}
print("usedPercent=", disk.get("usedPercent"))
print("usedBytes=", disk.get("usedBytes"))
print("folders=")
for f in disk.get("folders") or []:
  print(" ", f.get("id"), f.get("bytes"))
'

echo "Done. FE http://127.0.0.1:3001/  wallboard /dashboard"
