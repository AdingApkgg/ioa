#!/usr/bin/env bash
# 仅在一次性验收环境执行，故障注入不接触现役服务。
set -euo pipefail
umask 077
[[ ${COMPOSE_PROJECT_NAME:-} =~ ^ioap0[a-f0-9]{10}$ && "$COMPOSE_FILE" == "$PWD/deploy/compose.p0.yaml" && "${IOA_P2:-}" == 1 ]] || exit 2
compose(){ timeout 70 docker compose "$@"; }
scratch=$(mktemp -d /dev/shm/ioa-XXXXXXXX)
cleanup(){
  if [[ -n "${paused:-}" ]]; then compose unpause "$paused"; fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
public(){ curl -fsS --max-time 5 "$IOA_ORIGIN$1"; }
internal(){ compose exec -T api bun -e 'const r=await fetch("http://127.0.0.1:3000"+process.argv[1],{signal:AbortSignal.timeout(4000)});console.log(r.status)' "$1"; }
for path in /health/live /health/ready /metrics; do
  test "$(curl --max-time 5 -s -o /dev/null -w "%{http_code}" "$IOA_ORIGIN$path")" = 404
  test "$(internal "$path")" = 200
done
compose exec -T api bun -e 'const m=await (await fetch("http://127.0.0.1:3000/metrics")).text(); if(!m.includes("ioa_request_ms_bucket")||!m.includes("ioa_valkey_bytes")||m.includes("@")||m.includes("token="))process.exit(1)'
echo 'PASS public metrics blocked, private health and histogram'
paused=web
compose pause web
if public /api/auth/jwks >/dev/null 2>&1; then exit 1; fi
test "$(internal /health/ready)" = 200
compose unpause web
paused=""
public /api/auth/jwks >/dev/null
echo 'PASS isolated Caddy interruption and recovery with healthy upstream'
for service in valkey postgres; do
  paused=$service
  compose pause "$service"
  test "$(internal /health/ready)" = 503
  test "$(internal /health/live)" = 200
  if [[ "$service" == valkey ]]; then
    test "$(curl --max-time 5 -sS -o /dev/null -w '%{http_code}' -H "Origin: $IOA_ORIGIN" -H 'Content-Type: application/json' -d '{}' "$IOA_ORIGIN/api/auth/sign-in/email")" = 503
  fi
  compose unpause "$service"
  paused=""
  test "$(internal /health/ready)" = 200
  echo "PASS $service unavailable and recovered"
done
# 停止写入后，对比完整表内容的摘要。恢复库使用独立名称，随临时 PG 一并退出。
compose stop -t 6 worker
fingerprint(){
  for table in user session account verification ioa_challenge jwks oauth_consent oauth_refresh_token ioa_audit ioa_outbox ioa_mail_attempt ioa_mail_feedback ioa_mail_suppression ioa_hold device_code ioa_external_link ioa_collaborator ioa_transfer ioa_subscription ioa_delivery; do
    compose exec -T postgres psql -U ioa -d "$1" -XAt -v ON_ERROR_STOP=1 -c "select count(*),md5(string_agg(to_jsonb(t)::text, ',' order by to_jsonb(t)::text)) from \"$table\" t"
  done | sha256sum
}
export IOA_BACKUP_KEY_FILE="$scratch/key"
openssl rand -hex 32 > "$IOA_BACKUP_KEY_FILE"
export IOA_RECOVERY_FILE="$scratch/recovery"
printf 'IOA_MAIL_KEY=%s\nBETTER_AUTH_SECRET=%s\n' "$IOA_MAIL_KEY" "$BETTER_AUTH_SECRET" >"$IOA_RECOVERY_FILE"
before=$(fingerprint ioa)
backup=$(bash scripts/database.sh backup "$scratch")
test -s "$backup/secrets.gpg"
restored=$(bash scripts/database.sh restore "$backup")
# 对比隔离环境的恢复材料。解密内容只走管道。
mkdir -m 700 "$scratch/gnupg"
timeout 12 gpg --homedir "$scratch/gnupg" --batch --no-symkey-cache --pinentry-mode loopback --passphrase-file "$IOA_BACKUP_KEY_FILE" --decrypt "$backup/secrets.gpg" | cmp - "$IOA_RECOVERY_FILE"
GNUPGHOME="$scratch/gnupg" gpgconf --kill gpg-agent
test "$before" = "$(fingerprint "$restored")"
jwks=$(public /api/auth/jwks | sha256sum)
export DATABASE_URL="postgres://ioa:${PG_PASSWORD}@postgres:5432/$restored"
restored_keys=$(compose run --rm -T --no-deps -e DATABASE_URL api sh -ec '
  bun server.js >/dev/null &
  pid=$!
  trap "kill $pid" EXIT
  bun -e '\''for(let i=0;i<30;i++){try{const r=await fetch("http://127.0.0.1:3000/api/auth/jwks");if(r.ok){await Bun.write(Bun.stdout,await r.text());break}}catch{}await Bun.sleep(250)}'\''
' | sha256sum)
unset DATABASE_URL
test "$jwks" = "$restored_keys"
echo 'PASS encrypted dump, isolated restore, session, grant, revocation, audit, queue, JWKS and restored API'
# 模拟新版本启动失败。使用已验收的镜像 ID 重建 API，保留 PG、Valkey 和 Caddy。
image=$(timeout 6 docker inspect --format '{{.Image}}' "$(compose ps -q api)")
printf 'services:\n  api:\n    command: ["bun","-e","process.exit(42)"]\n' >"$scratch/broken.yml"
if compose -f "$COMPOSE_FILE" -f "$scratch/broken.yml" up -d --no-deps --wait --wait-timeout 12 api; then exit 1; fi
test "$(timeout 6 docker inspect --format '{{.State.ExitCode}}' "$(compose ps -aq api)")" = 42
printf 'services:\n  api:\n    image: "%s"\n    pull_policy: never\n' "$image" >"$scratch/rollback.yml"
compose -f "$COMPOSE_FILE" -f "$scratch/rollback.yml" up -d --no-build --no-deps --wait api
test "$image" = "$(timeout 6 docker inspect --format '{{.Image}}' "$(compose ps -q api)")"
test "$jwks" = "$(public /api/auth/jwks | sha256sum)"
test "$before" = "$(fingerprint ioa)"
echo 'PASS failed candidate startup, pinned application rollback, persistent data and JWKS'
