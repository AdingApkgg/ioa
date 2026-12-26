#!/usr/bin/env bash
# 使用生产镜像和分权账户，数据与发信都隔离在本次 Compose 栈中。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
unset IOA_API_IMAGE IOA_WEB_IMAGE
# 不让运行验收的 shell 将外部登录凭据带入生产镜像演练。
unset IOA_{GITHUB,GOOGLE,DISCORD,TELEGRAM}_CLIENT_{ID,SECRET}
previous_loaded=0
verified=0
version="rehearsal-$(openssl rand -hex 6)"
export IOA_NETWORK=10.252.88
export IOA_PORT="${IOA_REHEARSAL_PORT:-28180}"
export COMPOSE_PROJECT_NAME="ioatest$(openssl rand -hex 6)"
private=$(mktemp -d /dev/shm/ioa-cert-XXXXXXXX)
export TEST_CERT_DIR="$private/mock"
mkdir -m 755 "$TEST_CERT_DIR"
export TEST_HTTPS_SCRIPT="$PWD/tests/https-mail-fixture.ts"
unset IOA_HTTP_RECEIVERS IOA_HTTP_PROVIDERS AHASEND_ACCOUNT_ID BREVO_WEBHOOK_SECRET RESEND_WEBHOOK_SECRET SMTP2GO_WEBHOOK_TOKEN MAILTRAP_WEBHOOK_SECRET MAILJET_WEBHOOK_SECRET AHASEND_WEBHOOK_SECRET
unset BREVO_API_KEY RESEND_API_KEY SMTP2GO_API_KEY MAILTRAP_API_TOKEN MAILJET_API_KEY MAILJET_SECRET_KEY AHASEND_API_KEY
unset BREVO_MAIL_HOURLY_LIMIT RESEND_MAIL_HOURLY_LIMIT SMTP2GO_MAIL_HOURLY_LIMIT MAILTRAP_MAIL_HOURLY_LIMIT MAILJET_MAIL_HOURLY_LIMIT AHASEND_MAIL_HOURLY_LIMIT
export TEST_SCRIPT="$PWD/tests/smtp-fixture.ts"
export IOA_ROOT="$TEST_CERT_DIR/unused"
unset IOA_SMTP_PROVIDERS BREVO_SMTP_USER BREVO_SMTP_PASSWORD MAILJET_SMTP_USER MAILJET_SMTP_PASSWORD RESEND_SMTP_PASSWORD SMTP2GO_SMTP_USER SMTP2GO_SMTP_PASSWORD
export SMTP_HOST=smtp-fixture SMTP_PORT=465 SMTP_USER=fixture SMTP_PASSWORD=local-only SMTP_FROM=noreply@example.test
export IOA_LINK_ISSUER="" IOA_LINK_CLIENT_ID="" IOA_LINK_CLIENT_SECRET="" IOA_WEBHOOK_ENDPOINTS="" IOA_WEBHOOK_KEY=""
export IOA_REGISTRATION=invite IOA_INVITE_EMAILS=check@example.test
for name in PG_PASSWORD MIGRATE_PASSWORD API_PASSWORD WORKER_PASSWORD IOA_MAIL_KEY BETTER_AUTH_SECRET; do
  export "$name=$(openssl rand -hex 32)"
done
out="$PWD/.p2/$version"
compose(){ timeout -k 10 160 docker compose -p "$COMPOSE_PROJECT_NAME" --env-file "$out/images.env" -f "$out/compose.production.yaml" -f "$PWD/deploy/compose.rehearsal.yaml" "$@"; }
check_tags(){
  local dir="$1" service id
  for service in api web; do
    id=$(timeout 6 docker image inspect --format '{{.Id}}' "ioa-$service:${dir##*/}")
    grep -Fxq "IOA_${service^^}_IMAGE=$id" "$dir/images.env" || return 1
  done
}
release_tags(){
  local dir="$1" service ref id
  for service in api web;do
    ref="ioa-$service:${dir##*/}"
    if id=$(timeout 6 docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null); then
      grep -Fxq "IOA_${service^^}_IMAGE=$id" "$dir/images.env" || return 1
      timeout 20 docker image rm "$ref" >/dev/null || return 1
    fi
  done
}
finish(){
  rc=$?
  trap - EXIT
  if (( verified )); then
    if (( rc ));then compose ps -a || true;fi
    compose down --timeout 8 || rc=95
  fi
  if (( previous_loaded )); then release_tags "$old" || rc=95;fi
  if [[ -f "$out/images.env" ]]; then release_tags "$out" || rc=95;fi
  rm -rf -- "$private"
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
bash scripts/release-build.sh "$version"
if [[ ${IOA_PACKAGE:-0} == 1 ]];then
  pin=$(sha256sum "$out/SHA256SUMS" | cut -d ' ' -f1)
  bash scripts/verify-release.sh "$out" "$pin"
  if bash scripts/verify-release.sh "$out" "$(printf '%064d' 0)" >/dev/null 2>&1; then exit 1;fi
  # 移除本次构建的临时标签，从待交付归档重新导入，并用清单中的不可变镜像 ID 启动。
  check_tags "$out"
  release_tags "$out"
  timeout 150 docker image load -i "$out/images.tar.gz"
  check_tags "$out"
  if [[ ${IOA_SCAN_IMAGES:-0} == 1 ]];then bash scripts/scan-images.sh "$out";fi
  echo 'PASS invalid pin refused, imported release matches both image IDs'
else
  [[ ${1:-} != p4 ]]
  (cd "$out" && sha256sum -c SHA256SUMS)
fi
verified=1
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=smtp-fixture -addext 'subjectAltName=DNS:smtp-fixture,DNS:smtp-relay.brevo.com,DNS:in-v3.mailjet.com,DNS:smtp.resend.com,DNS:mail.smtp2go.com,DNS:api.brevo.com,DNS:api.mailjet.com,DNS:api.resend.com,DNS:api.smtp2go.com,DNS:send.api.mailtrap.io,DNS:api.ahasend.com' -keyout "$TEST_CERT_DIR/test.key" -out "$TEST_CERT_DIR/test.crt" 2>/dev/null
# 宿主机父目录仍为 0700，临时证书只挂载到测试栈。
chmod 644 "$TEST_CERT_DIR"/test.{key,crt}
compose config --quiet
compose config --format json | jq -e '
  [.services | to_entries[] | .key as $role | (.value.environment // {}) | to_entries[]
    | select(.key | test("^IOA_(GITHUB|GOOGLE|DISCORD|TELEGRAM)_CLIENT_(ID|SECRET)$"))
    | {role: $role, blank: (.value == "")}]
  | length == 8 and all(.role == "api" and .blank)
' >/dev/null
echo 'PASS only API receives the four optional login credential pairs, disabled in rehearsal'
compose up -d --wait postgres valkey smtp-fixture
pg(){ compose exec -T postgres psql -U ioa -d ioa -AtX -v ON_ERROR_STOP=1 "$@"; }
if [[ ${1:-} == p4 ]]; then
  source scripts/previous-release.sh
fi
compose run --no-deps --rm -T migrate
pg < "$out/permissions.sql"
pg <<'SQL'
BEGIN;
SET LOCAL ROLE ioa_api;
INSERT INTO "user"(id,name,email,created_at,updated_at)
  VALUES ('address-test','Test','initial@example.test',now(),now());
INSERT INTO ioa_email_address(email,user_id) VALUES ('secondary@example.test','address-test');
UPDATE ioa_email_address SET recovery=true,notifications=true WHERE email='secondary@example.test';
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM ioa_email_address WHERE recovery AND notifications AND user_id='address-test')
    THEN RAISE EXCEPTION 'secondary route'; END IF;
  DELETE FROM ioa_email_address WHERE is_primary AND user_id='address-test';
  IF FOUND THEN RAISE EXCEPTION 'direct primary deletion'; END IF;
  BEGIN
    UPDATE "user" SET email='Secondary@example.test' WHERE id='address-test';
    RAISE EXCEPTION 'duplicate email accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
INSERT INTO ioa_hold(user_id,kind,reason) VALUES ('address-test','closing','test');
SET LOCAL ROLE ioa_worker;
UPDATE "user" SET email='address-test@deleted.invalid' WHERE id='address-test';
UPDATE ioa_hold SET kind='erased' WHERE user_id='address-test';
RESET ROLE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM ioa_email_address WHERE user_id='address-test')
    THEN RAISE EXCEPTION 'addresses not erased'; END IF;
END $$;
ROLLBACK;
SQL
echo "PASS email catalog, production roles, primary collision, routes and erasure"
if [[ ${1:-} == p4 ]]; then
  test "$(pg -c "select credential_version from ioa_revision where id='upgrade-revision' and digest='upgrade-digest'")" = 0
  # 此行仅为回退兼容性样本。实际授权须使用 staff-role.sql。
  pg -c "insert into ioa_staff_role(user_id,role) values('upgrade-reader','auditor')"
  pg -c "insert into ioa_quota(app_id,user_id,environment,version,per_minute) values('upgrade-app','upgrade-owner','test',1,18);
    insert into ioa_report(id,user_id,revision_id,category) values('upgrade-report','upgrade-reader','upgrade-revision','spam');"
  pg <<'SQL'
update "user" set email='changed-owner@example.test',email_verified=true,image='https://ioa.saop.cc/avatars/orbit.svg'
where id='upgrade-owner';
SQL
  test "$(pg -c "select icon from ioa_revision where id='upgrade-revision'")" = blocks
  pg -c "update ioa_revision set icon='compass', status='replaced' where id='upgrade-revision';
    update ioa_app set paused=true,archived_at=now() where id='upgrade-app';"
  echo "PASS P8 historical default icon and archive fixture"
  # 使用与生产相同的 API 角色。保留旧计数，在暂停、换版、回退后验证可见性。
  pg <<'SQL'
insert into oauth_client(id,client_id,redirect_uris) values('upgrade-stats','upgrade-stats','{}');
insert into ioa_app(id,user_id,name) values('stats-app','upgrade-owner','Stats');
insert into ioa_revision(id,app_id,environment,kind,callback,homepage,privacy,purpose,scopes,digest,status,client_id)
values ('stats-version','stats-app','production','machine','','https://example.test','https://example.test/privacy',
 '隔离计数',array['app:read'],'stats-digest','active','upgrade-stats');
set role ioa_api;
insert into ioa_usage_hourly(client_id,hour,action,status,calls)
select client_id,hour,action,status,1 from ioa_usage_hourly where client_id='upgrade-stats'
on conflict(client_id,hour,action,status) do update set calls=ioa_usage_hourly.calls+1;
SQL
  # 复用 P8 查询的连接条件。旧后端按当前负责人查，数据库也应隐藏已失效客户端。
  usage_as_api(){
    pg -q -c "set role ioa_api; select coalesce(sum(u.calls),0) from ioa_usage_hourly u
      join ioa_revision r on r.client_id=u.client_id join ioa_app a on a.id=r.app_id
      where a.user_id='$1' and u.client_id='upgrade-stats'"
  }
  test "$(usage_as_api upgrade-owner)" = 18
  pg -c "update ioa_app set paused=true where id='stats-app'"
  test "$(usage_as_api upgrade-owner)" = 0
  pg -c "update ioa_app set paused=false where id='stats-app'"
  test "$(usage_as_api upgrade-owner)" = 18
  pg -c "update ioa_revision set status='replaced' where id='stats-version';
         update ioa_app set user_id='upgrade-reader' where id='stats-app';"
  test "$(usage_as_api upgrade-reader)" = 0
  echo "PASS P9 production API role increments historical counters, pause hides, resume restores, retired client hidden"
  echo "PASS upgraded historical draft with credential version 0"
fi
test "$(pg -c "select not has_table_privilege('ioa_api','ioa_staff_role','INSERT,UPDATE,DELETE') and not has_table_privilege('ioa_api','ioa_service_pulse','UPDATE') and not has_table_privilege('ioa_worker','ioa_staff_role','SELECT') and has_table_privilege('ioa_worker','ioa_service_pulse','UPDATE')")" = t
test "$(pg -c "select has_table_privilege('ioa_api','ioa_operator','INSERT') or has_schema_privilege('ioa_api','public','CREATE') or has_table_privilege('ioa_worker','jwks','SELECT')")" = f
# 首发关闭邮件时不得写测试收件文件或接收注册，随后再验正式 SMTP 模式。
export IOA_MAIL_MODE=disabled IOA_INVITE_EMAILS=""
compose up -d --wait api worker caddy
base="http://127.0.0.1:$IOA_PORT"
curl -fsS --max-time 6 -H 'Host: ioa.saop.cc' "$base/" | grep -Fq '<title>iOA</title>'
curl -fsS --max-time 6 -H 'Host: ioa.saop.cc' "$base/api/v1/registration" | jq -e '
  [.open, .mailAvailable, .github, .google, .discord, .telegram] | all(. == false)
' >/dev/null
for endpoint in register/send register/confirm recover/request;do
  test "$(curl -sS --max-time 6 -o /dev/null -w '%{http_code}' -H 'Host: ioa.saop.cc' -H 'Origin: https://ioa.saop.cc' -H 'Content-Type: application/json' --data '{"email":"closed@example.test"}' "$base/api/v1/$endpoint")" = 403
done
test "$(pg -c 'select count(*) from ioa_outbox')" = 0
echo "PASS iOA branding and disabled delivery reject signup and recovery without queue writes"
export IOA_MAIL_MODE=smtp IOA_INVITE_EMAILS=check@example.test,backup@example.test,quota@example.test,last@example.test,reject@example.test,lost@example.test
compose up -d --wait api worker caddy
compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile
compose exec -T api sh -ec 'test ! -e /srv/seed.js && test ! -e /srv/peer.js && test -z "${SMTP_PASSWORD:-}"'
compose exec -T api sh -ec 'grep -Fxq "auto = \"disable\"" /srv/bunfig.toml'
compose exec -T worker sh -ec 'test -z "${BETTER_AUTH_SECRET:-}"'
base="http://127.0.0.1:$IOA_PORT"
visit(){ curl -fsS --max-time 6 -H 'Host: ioa.saop.cc' -H 'CF-Connecting-IP: 192.0.2.1' "$@"; }
test "$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' "$base/")" = 404
visit "$base/api/auth/.well-known/openid-configuration" | bun -e 'if((await Bun.stdin.json()).issuer!=="https://ioa.saop.cc/api/auth")process.exit(1)'
visit "$base/api/auth/jwks" | bun -e 'if(!(await Bun.stdin.json()).keys.length)process.exit(1)'
for portrait in dawn tide pine orbit; do
  visit "$base/avatars/$portrait.svg" | grep -q '<svg '
done
echo 'PASS four packaged avatar SVGs served by Caddy'
visit -I "$base/login" | tr -d '\r' | grep -iq "script-src https://ioa.saop.cc/assets/ https://ioa.saop.cc/cdn-cgi/ 'unsafe-inline' https://challenges.cloudflare.com;"
echo 'PASS origin limits external script paths and permits Turnstile'
visit "$base/icon.svg" | grep -q '<title>iOA</title>'
visit "$base/developer/usage" | grep -q 'icon.svg'
test "$(curl --max-time 6 -s -o /dev/null -w '%{http_code}' -H 'Host: ioa.saop.cc' "$base/api/v1/developer/usage")" = 401
echo 'PASS P9 production SPA route, icon and unauthenticated usage refused'
visit "$base/open/v1/openapi.json" | jq -e '.servers[0].url=="https://ioa.saop.cc" and (.paths|length)==5' >/dev/null
test "$(pg -c "select count(*) from ioa_service_pulse where name='worker' and seen_at>now()-interval '60 seconds'")" = 1
visit "$base/api/v1/catalog" | jq -e '(.user|length)==5 and (.machine|length)==2 and .quotaDefaults.test==30' >/dev/null
test "$(pg -c "select not has_table_privilege('ioa_worker','ioa_report','SELECT') and not has_table_privilege('ioa_worker','ioa_quota','SELECT') and not has_table_privilege('ioa_api','ioa_report','DELETE') and has_table_privilege('ioa_api','ioa_quota','UPDATE')")" = t
echo "PASS public scope catalog and restricted report and quota permissions"
echo "PASS production contract, restricted role table and worker heartbeat"
visit "$base/security" -o /dev/null
visit "$base/device" -o /dev/null
test "$(curl --max-time 6 -s -o /dev/null -w '%{http_code}' -H 'Host: ioa.saop.cc' "$base/api/v1/team")" = 401
test "$(pg -c "select has_table_privilege('ioa_worker','ioa_delivery','UPDATE') and not has_table_privilege('ioa_worker','oauth_client','SELECT') and not has_table_privilege('ioa_worker','ioa_subscription','UPDATE')")" = t
echo 'PASS production Caddy host, HTTPS issuer, JWKS, separate roles, seed excluded'
visit -X POST -H 'Origin: https://ioa.saop.cc' -H 'Content-Type: application/json' --data '{"email":"check@example.test"}' "$base/api/v1/register/send" -o /dev/null
for n in {1..12}; do
  result=$(pg -c "select state from ioa_outbox where kind='verify' and envelope is null")
  if [[ $result == sent ]]; then break;fi
  sleep 1
done
test "$result" = sent
echo 'PASS local TLS SMTP authenticated delivery via production worker'
source scripts/mail-routes-test.sh
if [[ ${1:-} == p4 ]]; then
  source scripts/rollback-test.sh
fi
source scripts/http-mail-test.sh
if [[ ${1:-} == p4 ]];then
  source scripts/mode-test.sh
fi
