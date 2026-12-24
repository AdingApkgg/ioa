#!/usr/bin/env bash
# 仅供 P4 临时栈调用。备份和解密材料均在内存盘上，探针凭据走标准输入。
set -euo pipefail
umask 077
[[ ${IOA_P4:-} == 1 && ${COMPOSE_PROJECT_NAME:-} =~ ^ioap0[a-f0-9]{10}$ ]]
[[ ${COMPOSE_FILE:-} == "$PWD/deploy/compose.p0.yaml:$PWD/deploy/compose.p3.yaml" ]]
IFS= read -r proof
scratch=$(mktemp -d /dev/shm/ioa-recover-XXXXXXXX)
target="ioarestore$(openssl rand -hex 6)"
export IOA_TEST_IMAGE="$COMPOSE_PROJECT_NAME-api"
compose(){ timeout -k 8 125 docker compose "$@"; }
cold(){ compose -p "$target" -f "$PWD/deploy/compose.recovery.yaml" "$@"; }
finish(){
  rc=$?
  trap - EXIT
  cold down --timeout 6 || rc=95
  if [[ -d "$scratch/gnupg" ]]; then GNUPGHOME="$scratch/gnupg" gpgconf --kill gpg-agent || true; fi
  rm -rf -- "$scratch"
  compose start worker || rc=95
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
compose stop -t 6 worker
# 每一张业务表逐行排序后计算摘要。演练数据必须覆盖 P3 六类状态。
fingerprint(){
  local db="$1" runner="$2"
  "$runner" exec -T postgres psql -U ioa -d "$db" -XAt -v ON_ERROR_STOP=1 <<'SQL' | sha256sum
select format('select %L, to_jsonb(t)::text from %I t order by 2', tablename, tablename)
from pg_tables where schemaname='public' order by tablename
\gexec
SQL
}
tables=(device_code ioa_collaborator ioa_transfer ioa_subscription ioa_delivery ioa_external_link)
if [[ ${IOA_P5:-} == 1 ]];then
  tables+=(ioa_staff_role ioa_service_pulse)
  test "$(compose exec -T postgres psql -U ioa -d ioa -XAt -c 'select count(*) from ioa_revision where credential_version>0')" -gt 0
fi
if [[ ${IOA_P6:-} == 1 ]];then tables+=(ioa_quota ioa_report);fi
for table in "${tables[@]}"; do
  count=$(compose exec -T postgres psql -U ioa -d ioa -XAt -v ON_ERROR_STOP=1 -c "select count(*) from $table")
  (( count > 0 ))
  echo "Recovery sample $table $count"
done
before=$(fingerprint ioa compose)
export IOA_BACKUP_KEY_FILE="$scratch/key" IOA_RECOVERY_FILE="$scratch/recovery"
openssl rand -hex 32 >"$IOA_BACKUP_KEY_FILE"
for name in BETTER_AUTH_SECRET IOA_MAIL_KEY IOA_LINK_CLIENT_SECRET IOA_WEBHOOK_KEY; do
  printf '%s=%s\n' "$name" "${!name}"
done >"$IOA_RECOVERY_FILE"
backup=$(bash scripts/database.sh backup "$scratch")
(
  export COMPOSE_PROJECT_NAME="$target" COMPOSE_FILE="$PWD/deploy/compose.recovery.yaml"
  export PG_PASSWORD="$(openssl rand -hex 24)"
  mkdir -m 700 "$scratch/gnupg"
  timeout 12 gpg --homedir "$scratch/gnupg" --batch --no-symkey-cache --pinentry-mode loopback \
    --passphrase-file "$IOA_BACKUP_KEY_FILE" --decrypt "$backup/secrets.gpg" >"$scratch/decoded"
  cmp "$scratch/decoded" "$IOA_RECOVERY_FILE"
  while IFS= read -r setting; do
    [[ "$setting" =~ ^(BETTER_AUTH_SECRET|IOA_MAIL_KEY|IOA_LINK_CLIENT_SECRET|IOA_WEBHOOK_KEY)=[a-f0-9]{64}$ ]]
    export "$setting"
  done <"$scratch/decoded"
  cold up -d --wait postgres valkey
  cp -R "$backup" "$scratch/corrupt"
  printf 'bad' >>"$scratch/corrupt/db.gpg"
  if bash scripts/database.sh restore "$scratch/corrupt" > /dev/null 2>&1; then exit 1; fi
  test "$(cold exec -T postgres psql -U ioa -d ioa -XAt -c "select count(*) from pg_database where datname like 'ioa_restore_%'")" = 0
  db=$(bash scripts/database.sh restore "$backup")
  [[ "$db" =~ ^ioa_restore_[a-f0-9]{16}$ ]]
  test "$before" = "$(fingerprint "$db" cold)"
  export DATABASE_URL="postgres://ioa:$PG_PASSWORD@postgres:5432/$db"
  printf '%s\n' "$proof" | cold run -T --rm --no-deps -e DATABASE_URL probe
)
echo 'PASS encrypted recovery on fresh Postgres and Valkey, corrupt backup rejected, public table rows matched'
