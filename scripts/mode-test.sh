# 仅对临时测试栈操作，网络中无真实发信凭据。缺失挑战在本地直接拒绝。
[[ "$COMPOSE_PROJECT_NAME" =~ ^ioatest[0-9a-f]{12}$ ]]
export IOA_MAIL_MODE=smtp IOA_INVITE_EMAILS=check@example.test
export IOA_TURNSTILE_SITE_KEY=isolated IOA_TURNSTILE_SECRET=isolated
mode_status(){
  visit "$base/api/v1/registration" | jq -e ".mode==\"$1\" and .open==$2 and .paused==$3 and .siteKey==\"isolated\"" >/dev/null
}
mode_refused(){
  curl --max-time 6 -sS -H 'Host: ioa.saop.cc' -H 'Origin: https://ioa.saop.cc' -H 'Content-Type: application/json' --data '{"email":"outsider@example.test"}' "$base/api/v1/register/send" | jq -e ".error==\"$1\"" >/dev/null
}
pg -c "insert into ioa_launch_policy(id,paused) values('site',true) on conflict(id) do update set paused=true"
export IOA_REGISTRATION=public
compose up -d --wait --no-deps api
mode_status public false true
mode_refused registration_paused
pg -c "update ioa_launch_policy set paused=false where id='site'"
mode_status public true false
mode_refused challenge_required
export IOA_REGISTRATION=invite
compose up -d --wait --no-deps api
mode_status invite false false
mode_refused invite_required
echo 'PASS isolated public paused, resume with challenge required, rollback to invite'
# 缺少令牌必须在本地拒绝。分权后的 API 也应能写入一次匿名失败，且不回显内部诊断。
check_login_denial(){
  local endpoint="$1" body="$2" step="$3" provider="$4" status rid
  status=$(curl --max-time 6 -sS -H 'Host: ioa.saop.cc' -H 'Origin: https://ioa.saop.cc' \
    -H 'Content-Type: application/json' -H 'X-Request-Id: untrusted-client' --data "$body" \
    -D "$private/headers" -o "$private/denial" -w '%{http_code}' "$base/api/$endpoint")
  test "$status" = 403
  jq -e '.=={"error":"challenge_required"}' "$private/denial" >/dev/null
  rid=$(awk 'tolower($1)=="x-request-id:" {print $2}' "$private/headers" | tr -d '\r')
  [[ $rid =~ ^[a-f0-9-]{36}$ ]]
  test "$(pg -c "select count(*),count(*) filter(where actor is null and action='identity.login.failed'
    and result='denied' and target::jsonb=jsonb_strip_nulls(jsonb_build_object('step','$step',
    'provider',nullif('$provider',''),'status',403,'reason','challenge_missing')))
    from ioa_audit where request_id='$rid'")" = '1|1'
}
check_login_denial v1/social/start '{"provider":"github","challenge":""}' start github
check_login_denial auth/sign-in/email '{"email":"nobody@example.test","password":"dummy"}' password ''
echo 'PASS anonymous login rejection, request ID, privacy and restricted audit insert'
# 在一次性生产配置栈创建模拟管理员。还原到另一个无网络容器，验证完整脚本。
pg -c "update \"user\" set two_factor_enabled=true where id='upgrade-owner';
insert into ioa_operator(user_id) values('upgrade-owner')"
(
  export HOME="$private/drill"
  export COMPOSE_FILE="$out/compose.production.yaml:$PWD/deploy/compose.rehearsal.yaml"
  export COMPOSE_ENV_FILES="$out/images.env"
  root="$HOME/.local/state/ioa-vault/v1"
  mkdir -p "$HOME/ioa/secrets" "$root" "$HOME/.local/lib/ioa"
  cp ops/continuity/rotate.py "$HOME/.local/lib/ioa/"
  export IOA_BACKUP_KEY_FILE="$HOME/ioa/secrets/backup.key" IOA_RECOVERY_FILE="$HOME/ioa/secrets/production.env"
  openssl rand -hex 32 >"$IOA_BACKUP_KEY_FILE"
  echo IOA_REGISTRATION=invite >"$IOA_RECOVERY_FILE"
  backup=$(bash scripts/database.sh backup "$root")
  echo "${backup##*/}" >"$root/.verified"
  cp "$root/.verified" "$root/.latest"
  bash ops/continuity/restore-drill.sh
)
