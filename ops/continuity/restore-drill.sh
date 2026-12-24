#!/bin/bash
# 仅恢复最近已获离机回执的密文。没有宿主机数据挂载、网络、应用进程或发信服务。
set -Eeuo pipefail
umask 077
cd "$HOME/ioa"
exec 9>deploy.lock
flock -w 30 9
root="$HOME/.local/state/ioa-vault/v1"
name=$(cat "$root/.verified")
[[ "$name" == "$(cat "$root/.latest")" ]]
python3 "$HOME/.local/lib/ioa/rotate.py" verify "$name"
image=$(timeout 8 docker inspect -f '{{.Image}}' "$(timeout 8 docker compose ps -q postgres)")
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]]
export GNUPGHOME
GNUPGHOME=$(mktemp -d)
cid=
finish(){
  local rc=$?
  trap - EXIT
  if [[ "$cid" =~ ^[a-f0-9]{64}$ ]];then
    timeout 25 docker stop -t 6 "$cid" >/dev/null || rc=95
  fi
  gpgconf --kill gpg-agent >/dev/null 2>&1 || :
  rm -rf -- "$GNUPGHOME"
  exit "$rc"
}
trap finish EXIT
decrypt(){ timeout 300 gpg --batch --no-symkey-cache --pinentry-mode loopback --passphrase-file secrets/backup.key -d "$root/$name/$1.gpg"; }
decrypt secrets | cmp - secrets/production.env
pguid=$(timeout 20 docker compose exec -T postgres id -u postgres)
[[ "$pguid" =~ ^[1-9][0-9]{0,7}$ ]]
cid=$(timeout -k 10 120 docker run --user postgres -d --rm --network none --pull never --log-driver none --memory 768m --cpus 1 --pids-limit 96 --security-opt no-new-privileges:true --tmpfs /var/lib/postgresql:size=512m,mode=0700,uid="$pguid" --tmpfs /var/run/postgresql:mode=0700,uid="$pguid" --tmpfs /tmp --read-only -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_USER=ioa -e POSTGRES_DB=recovery "$image" postgres -c listen_addresses='' -c log_statement=none)
[[ $cid =~ ^[0-9a-f]{64}$ ]]
test "$(timeout 6 docker inspect --format '{{.HostConfig.NetworkMode}}' "$cid")" = none
for n in {1..30}; do
  test "$(timeout 6 docker inspect --format '{{.State.Running}}' "$cid")" = true
  if timeout 4 docker exec "$cid" sh -ec 'test "$(cat /proc/1/comm)" = postgres && pg_isready -q -U ioa -d recovery';then break;fi
  sleep 1
done
# 恢复错误可能包含业务行内容，保留退出码，禁止将原文写入作业日志。
decrypt db | timeout 300 docker exec -i "$cid" pg_restore --single-transaction --no-owner --no-acl --exit-on-error -U ioa -d recovery 2>/dev/null
result=$(timeout 10 docker exec -i "$cid" psql -XAtq -v ON_ERROR_STOP=1 -U ioa -d recovery <<'SQL'
SELECT EXISTS (SELECT FROM ioa_operator o JOIN "user" u ON o.user_id=u.id
 WHERE u.email_verified AND u.two_factor_enabled)
 AND EXISTS (SELECT FROM jwks)
 AND NOT EXISTS (SELECT FROM "session" s LEFT JOIN "user" u ON u.id=s.user_id WHERE u.id IS NULL)
 AND NOT EXISTS (SELECT FROM ioa_outbox WHERE state='sent' AND envelope IS NOT NULL);
SQL
)
test "$result" = t
echo "PASS isolated restore $name, credentials match, verified admin MFA, JWKS, sessions and outbox"
