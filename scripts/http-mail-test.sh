#!/usr/bin/env bash
# 仅由 release-test.sh 加载，不能连接真实邮件网关。
[[ "$COMPOSE_PROJECT_NAME" =~ ^ioatest[0-9a-f]{12}$ && "$IOA_ROOT" == "$TEST_CERT_DIR/unused" ]]
[[ "$base" == "http://127.0.0.1:$IOA_PORT" && "$SMTP_FROM" == noreply@example.test ]]
test "$(compose config --format json |jq -r '[.services.worker.networks|keys[]] == ["delivery","storage"] and .networks.delivery.internal and .networks.storage.internal and (.services["https-fixture"].networks.delivery.aliases|length)==6')" = true
# 回拨本次演练在 SMTP 阶段填入的模拟用量。两个协议实际共用通道预算。
pg -c "update ioa_mail_attempt set created_at=now()-interval '31 days 1 hour',blocked_until=null where transport is distinct from 'http'"
export IOA_MAIL_MODE=http IOA_HTTP_PROVIDERS=brevo,resend,smtp2go,mailtrap,mailjet,ahasend
export IOA_INVITE_EMAILS=first@example.test,throttle@example.test,smtp2go@example.test,mailtrap@example.test,mailjet@example.test,ahasend@example.test,ambiguous@example.test,ranked@example.test
export AHASEND_ACCOUNT_ID=11111111-1111-4111-8111-111111111111 SMTP2GO_MAIL_HOURLY_LIMIT=1
for name in BREVO_API_KEY RESEND_API_KEY SMTP2GO_API_KEY MAILTRAP_API_TOKEN MAILJET_API_KEY MAILJET_SECRET_KEY AHASEND_API_KEY;do
  export "$name=fixture-$name"
done
for name in BREVO_WEBHOOK_SECRET MAILJET_WEBHOOK_SECRET SMTP2GO_WEBHOOK_TOKEN;do
  export "$name=$(openssl rand -hex 24)"
done
export MAILTRAP_WEBHOOK_SECRET="$(openssl rand -hex 16)"
export RESEND_WEBHOOK_SECRET="whsec_$(openssl rand -base64 32)"
export AHASEND_WEBHOOK_SECRET="aha-whsec-$(openssl rand -hex 24)"
compose up -d --no-deps --wait https-fixture api worker
compose exec -T api sh -ec 'test -z "${BREVO_API_KEY:-}${RESEND_API_KEY:-}${SMTP2GO_API_KEY:-}${MAILTRAP_API_TOKEN:-}${MAILJET_API_KEY:-}${MAILJET_SECRET_KEY:-}${AHASEND_API_KEY:-}"'
compose exec -T worker sh -ec 'test -z "${BREVO_WEBHOOK_SECRET:-}${RESEND_WEBHOOK_SECRET:-}${MAILJET_WEBHOOK_SECRET:-}${MAILTRAP_WEBHOOK_SECRET:-}${SMTP2GO_WEBHOOK_TOKEN:-}${AHASEND_WEBHOOK_SECRET:-}"'
test "$(pg -c "select not has_table_privilege('ioa_api','ioa_mail_suppression','DELETE,UPDATE') and not has_table_privilege('ioa_worker','ioa_mail_feedback','INSERT,UPDATE')")" = t
echo 'PASS six HTTPS host aliases isolated, split credentials and feedback privileges'
http_send(){
  local address=$1 state=$2 expected=$3 latest observed id before
  before=$(pg -c "select count(*) from ioa_outbox where kind='verify'")
  curl --max-time 8 -fsS -H 'Host: ioa.saop.cc' -H 'CF-Connecting-IP: 192.0.2.8' -H 'Origin: https://ioa.saop.cc' -H 'Content-Type: application/json' \
    --data "{\"email\":\"$address@example.test\"}" "$base/api/v1/register/send" | jq -e '.sent' >/dev/null
  for n in {1..18};do
    latest=$(pg -c "select id,state from ioa_outbox where kind='verify' and envelope is null order by created_at asc limit 1 offset $before" | head -1)
    if [[ -n "$latest" ]];then break;fi
    sleep 1
  done
  id=${latest%|*}
  observed=$(pg -c "select string_agg(route||':'||outcome,',' order by created_at) from ioa_mail_attempt where job_id='$id' and transport='http'")
  if [[ "${latest##*|}" != "$state" || "$observed" != "$expected" ]]; then
    echo "HTTP delivery mismatch $address ${latest##*|} $observed, expected $state $expected" >&2
    pg -c "select route,outcome,count(*) from ioa_mail_attempt where transport='http' group by 1,2"
    pg -c "select state,count(*) from ioa_outbox group by 1"
    return 1
  fi
}
callback(){
  local status
  status=$(timeout 12 bun tests/mail-events-fixture.ts "$1" "$2" "$3@example.test" "${4:-normal}")
  if [[ "$status" != "${5:-200}" ]];then echo "callback $1 $2 ${4:-normal}: $status" >&2;return 1;fi
}
http_send first sent brevo:sent
http_send throttle sent brevo:unavailable,resend:sent
test "$(pg -c "select count(*) from ioa_mail_attempt where route='brevo' and blocked_until>now()+interval '90 seconds'")" = 1
pg -c "update ioa_mail_attempt set blocked_until=now()+interval '10 minutes' where route='resend' and transport='http'"
compose up -d --no-deps --force-recreate --wait worker
http_send smtp2go sent smtp2go:sent
for provider in mailtrap mailjet ahasend;do
  http_send "$provider" sent "$provider:sent"
  pg -c "update ioa_mail_attempt set blocked_until=now()+interval '10 minutes' where route='$provider' and transport='http'"
done
test "$(pg -c "select count(distinct route) from ioa_mail_attempt where transport='http' and outcome='sent' and length(receipt)=64 and length(recipient)=64")" = 6
echo 'PASS six API requests, HTTP 429 Retry-After, hourly limit and worker restart'
for provider in brevo resend smtp2go mailtrap mailjet ahasend;do
  address=$provider
  case "$provider" in brevo) address=first;;resend) address=throttle;;esac
  callback "$provider" bounce "$address" invalid 401
  callback "$provider" bounce "$address" stale 401
  callback "$provider" bounce "$address" wrongid
  callback "$provider" deferred "$address"
  callback "$provider" delivered "$address"
  callback "$provider" delivered "$address"
  callback "$provider" deferred "$address"
done
test "$(pg -c "select count(*) from ioa_mail_feedback where kind='delivered' and length(recipient)=64 and length(receipt)=64")" = 6
test "$(pg -c "select count(*) from ioa_mail_feedback")" = 6
test "$(pg -c "select count(*) from ioa_mail_suppression")" = 0
echo 'PASS six webhook formats, wrong auth, stale, unmatched, deferred, delivered, replay and out-of-order'
callback resend bounce throttle
callback resend delivered throttle
callback ahasend complaint ahasend
callback ahasend complaint ahasend
test "$(pg -c "select string_agg(reason,',' order by reason) from ioa_mail_suppression")" = bounce,complaint
test "$(pg -c "select count(*) from ioa_mail_feedback where route='resend' and kind='bounce'")" = 1
pg -c "update ioa_mail_attempt set blocked_until=null where transport='http'"
# 压缩两个演练地址的注册冷却时间，不改生产限流逻辑。
for address in throttle ahasend;do
  digest=$(printf '%s@example.test' "$address"|sha256sum|cut -d' ' -f1)
  compose exec -T valkey valkey-cli expire "ioa:mail:$digest:cooldown" 1 >/dev/null
done
sleep 2
http_send throttle suppressed ''
http_send ahasend suppressed ''
echo 'PASS hard bounce and address complaint suppress new tasks across routes without outbound attempts'
pg -c "insert into ioa_mail_attempt(id,route,outcome,recipient,receipt,transport,domain_group,created_at) select 'slow'||i,'brevo','sent','r'||i,'m'||i,'http','other',now()-interval '10 minutes' from generate_series(1,6) i"
http_send ranked sent resend:sent
http_send ambiguous uncertain resend:uncertain
metrics=$(compose exec -T api bun -e 'const r=await fetch("http://127.0.0.1:3000/metrics");if(!r.ok)process.exit(1);console.log(await r.text())')
grep -Eq '^ioa_mail_quality_score\{provider="brevo",mailbox="other",transport="http"\} [0-9]+' <<<"$metrics"
grep -Fq 'ioa_mail_quality_24h{provider="resend",mailbox="other",transport="http",result="bounced"} 1' <<<"$metrics"
grep -Fq 'ioa_mail_address_feedback_24h{provider="ahasend",result="complaint"} 1' <<<"$metrics"
if grep -q '@example.test' <<<"$metrics";then exit 1;fi
echo 'PASS quality-based rerouting, no duplicate after HTTP 502, aggregate metrics'
export IOA_MAIL_MODE=smtp IOA_HTTP_RECEIVERS=resend IOA_INVITE_EMAILS=replace@example.test,ranked@example.test
compose up -d --no-deps --wait api worker
callback resend complaint ranked
test "$(pg -c "select count(*) from ioa_mail_suppression")" = 3
callback brevo delivered first normal 404
echo 'PASS SMTP switch preserves configured late HTTP callbacks'
# 已投诉的 HTTP 收件人也不能通过 SMTP 重发。
digest=$(printf '%s' ranked@example.test|sha256sum|cut -d' ' -f1)
compose exec -T valkey valkey-cli expire "ioa:mail:$digest:cooldown" 1 >/dev/null
sleep 2
http_send ranked suppressed ''
compose stop worker
digest=$(printf '%s' replace@example.test|sha256sum|cut -d' ' -f1)
for n in 1 2; do
  curl --max-time 8 -fsS -H 'Host: ioa.saop.cc' -H 'CF-Connecting-IP: 192.0.2.9' -H 'Origin: https://ioa.saop.cc' -H 'Content-Type: application/json' \
    --data '{"email":"replace@example.test"}' "$base/api/v1/register/send" | jq -e '.sent' >/dev/null
  if [[ "$n" == 1 ]];then
    prior=$(pg -c "select mail_id from ioa_challenge where address='ioa:mail:$digest'")
    compose exec -T valkey valkey-cli expire "ioa:mail:$digest:cooldown" 1 >/dev/null
    sleep 2
  fi
done
test "$(pg -c "select count(*) from ioa_outbox where id='$prior' and state='expired' and envelope is null")" = 1
latest=$(pg -c "select mail_id from ioa_challenge where address='ioa:mail:$digest'")
test "$(pg -c "select count(*) from ioa_outbox where id='$latest' and state='pending'")" = 1
# 模拟旧版本生成的待发挑战，迁移后按原摘要核对。
pg -c "update ioa_challenge set mail_id=null where address='ioa:mail:$digest'"
unset IOA_SMTP_PROVIDERS
compose up -d --no-deps --wait worker
for n in {1..14};do
  if [[ "$(pg -c "select state from ioa_outbox where id='$latest'")" == sent ]];then break;fi
  sleep 1
done
test "$(pg -c "select count(*) from ioa_mail_attempt where job_id in ('$prior','$latest') and route='smtp' and outcome='sent'")" = 1
echo 'PASS cross-transport suppression, replacement of pending codes and pre-migration challenge compatibility'
