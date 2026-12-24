# 在 release-test.sh 已校验上版并载入两套镜像后执行。
[[ "$COMPOSE_PROJECT_NAME" =~ ^ioatest[0-9a-f]{12}$ && "$previous_loaded" == 1 ]]
snapshot(){
  compose ps -q postgres valkey smtp-fixture | sort
  pg -c "select id,kind,state,retry_route from ioa_outbox order by id"
  # 额度样本也会标为 sent，逐条核对尝试记录，实际发出的封数只从队列统计。
  pg -c "select id,route,outcome,blocked_until,created_at from ioa_mail_attempt order by id" | sha256sum
  pg -c "select paused,archived_at,icon from ioa_app a join ioa_revision r on r.app_id=a.id where r.id='upgrade-revision'"
  pg -c "select digest,credential_version from ioa_revision where id='upgrade-revision'"
  pg -c 'select id,email,email_verified,image from "user" order by id'
  pg -c "select role from ioa_staff_role where user_id='upgrade-reader'"
  pg -c "select per_minute,version from ioa_quota where app_id='upgrade-app'"
  pg -c "select category,status from ioa_report where id='upgrade-report'"
  test "$(pg -c "select count(*) from ioa_operator where user_id='upgrade-reader'")" = 0 || return 1
  visit "$base/api/auth/jwks" | sha256sum
}
verify_running(){
  local dir="$1" service key actual
  for service in api worker caddy; do
    key=API
    if [[ "$service" == caddy ]]; then key=WEB;fi
    actual=$(timeout 6 docker inspect -f '{{.Image}}' "$(compose ps -q "$service")")
    grep -Fxq "IOA_${key}_IMAGE=$actual" "$dir/images.env"
  done
  # 仅后端变化时两版首页可以完全相同。逐版核对镜像 ID 和实际提供的文件。
  test "$(visit "$base/" | sha256sum)" = "$(compose exec -T caddy cat /srv/index.html | sha256sum)"
  test "$state" = "$(snapshot)"
  test "$(usage_as_api upgrade-reader)" = 0
  test "$(pg -c "select calls from ioa_usage_hourly where client_id='upgrade-stats'")" = 18
  visit "$base/api/auth/.well-known/openid-configuration" | jq -e '.issuer=="https://ioa.saop.cc/api/auth"' >/dev/null
  test "$(curl -sS --max-time 6 -o /dev/null -w '%{http_code}' -H 'Host: ioa.saop.cc' "$base/api/v1/team")" = 401
  visit "$base/device" -o /dev/null
}
state=$(snapshot)
grep -Fxq 'upgrade-owner|changed-owner@example.test|t|https://ioa.saop.cc/avatars/orbit.svg' <<<"$state"
html=$(visit "$base/" | sha256sum)
verify_running "$out"
printf 'services:\n  api:\n    restart: "no"\n    command: ["bun","-e","process.exit(42)"]\n' > "$private/failure.yml"
if compose -f "$private/failure.yml" up -d --no-deps --wait --wait-timeout 15 api; then exit 1; fi
test "$(timeout 6 docker inspect -f '{{.State.ExitCode}}' "$(compose ps -aq api)")" = 42
switch=(up -d --no-build --no-deps --force-recreate --wait --wait-timeout 60 api worker caddy)
previous "${switch[@]}"
verify_running "$old"
# 模拟旧后台对暂停应用的恢复写入。归档约束应拒绝，并核对具体约束名。
if pg -c "update ioa_app set paused=false where id='upgrade-app'" > "$private/resume.log" 2>&1;then exit 1;fi
grep -q 'ioa_archive_paused' "$private/resume.log"
test "$state" = "$(snapshot)"
echo "PASS archived app cannot resume on previous release; icon and archive timestamp preserved"
test "$(pg -c "select count(*) from ioa_outbox where kind='verify' and state='sent' and envelope is null")" = 4
echo "PASS failed startup exit 42, rolled back to $old_version including worker and Caddy"
compose "${switch[@]}"
verify_running "$out"
test "$html" = "$(visit "$base/" | sha256sum)"
visit "$base/avatars/orbit.svg" | grep -q '<title>星轨</title>'
echo "PASS changed email, verified flag, user ID and avatar reference persisted across rollback"
echo "PASS P9 legacy usage query excluded transferred history through rollback and redeploy"
echo "PASS redeployed $version with persistent service IDs, SMTP receipt, issuer and JWKS"
