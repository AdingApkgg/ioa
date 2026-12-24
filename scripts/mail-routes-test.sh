#!/usr/bin/env bash
# 仅供 release-test.sh source。worker 只能访问隔离内网与测试证书。
[[ "$COMPOSE_PROJECT_NAME" =~ ^ioatest[0-9a-f]{12}$ && "$IOA_ROOT" == "$TEST_CERT_DIR/unused" ]]
test "$(compose config --format json |jq -r '[.services.worker.networks|keys[]] == ["delivery","storage"] and .networks.delivery.internal and .networks.storage.internal')" = true
test "$(pg -c "select has_table_privilege('ioa_api','ioa_mail_attempt','UPDATE') or not has_table_privilege('ioa_worker','ioa_mail_attempt','INSERT')")" = f
export IOA_SMTP_PROVIDERS=brevo,mailjet,resend,smtp2go
export BREVO_SMTP_USER=brevo MAILJET_SMTP_USER=mailjet SMTP2GO_SMTP_USER=smtp2go
export BREVO_SMTP_PASSWORD=local-only MAILJET_SMTP_PASSWORD=local-only RESEND_SMTP_PASSWORD=local-only SMTP2GO_SMTP_PASSWORD=local-only
compose up -d --no-deps --wait worker
compose exec -T api sh -ec 'test -z "${BREVO_SMTP_PASSWORD:-}${MAILJET_SMTP_PASSWORD:-}${RESEND_SMTP_PASSWORD:-}${SMTP2GO_SMTP_PASSWORD:-}"'
send_check(){
  local address=$1 state=$2 count=$3 observed=0
  visit -X POST -H 'Origin: https://ioa.saop.cc' -H 'Content-Type: application/json' \
    --data "{\"email\":\"$address@example.test\"}" "$base/api/v1/register/send" -o /dev/null
  for n in {1..15};do
    observed=$(pg -c "select count(*) from ioa_outbox where kind='verify' and state='$state' and envelope is null")
    if [[ "$observed" == "$count" ]];then return 0;fi
    sleep 1
  done
  pg -c "select route,outcome,count(*) from ioa_mail_attempt group by 1,2 limit 12"
  pg -c "select state,count(*) from ioa_outbox group by 1"
  echo "mail check failed $address $state $observed/$count" >&2;return 1
}
send_check backup sent 2
test "$(pg -c "select count(*) from ioa_mail_attempt where route='brevo' and outcome='unavailable' and blocked_until is not null")" = 1
test "$(pg -c "select count(*) from ioa_mail_attempt where route='mailjet' and outcome='sent'")" = 1
echo "PASS isolated TLS SMTP primary down, Mailjet fallback, API has no SMTP credentials"

# 在测试库填充历史占用量。重启后必须跳过处于冷却期、日限和月限的通道。
pg <<'SQL'
update ioa_mail_attempt set blocked_until=now()+interval '5 minutes' where route='brevo';
insert into ioa_mail_attempt(id,route,outcome) select 'day'||i,'mailjet','sent' from generate_series(1,179) i;
SQL
compose up -d --no-deps --wait --force-recreate worker
send_check quota sent 3
test "$(pg -c "select count(*) from ioa_mail_attempt where route='resend' and outcome='sent'")" = 1
pg -c "insert into ioa_mail_attempt(id,route,outcome,created_at) select 'month'||i,'resend','sent',now()-interval '5 days' from generate_series(1,2699) i"
send_check last sent 4
test "$(pg -c "select count(*) from ioa_mail_attempt where route='smtp2go' and outcome='sent'")" = 1
echo "PASS persisted cooldown and rolling day/month caps after restart, Resend idempotency and SMTP2GO fallback"

send_check reject rejected 1
send_check lost uncertain 1
test "$(pg -c "select count(*) from ioa_mail_attempt where route='smtp2go'")" = 3
test "$(pg -c "select count(*) from ioa_mail_attempt where route='brevo'")" = 1
test "$(pg -c "select count(*) from ioa_mail_attempt where route='mailjet'")" = 180
test "$(pg -c "select count(*) from ioa_mail_attempt where route='resend'")" = 2700
test "$(pg -c "select count(*) from ioa_outbox where state in ('pending','sending','failed')")" = 0
echo "PASS recipient rejection and lost post-DATA acknowledgement not retried"
