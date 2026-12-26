-- 仅在本人明确授权后由运维离线执行。使用 psql -X -v source_email=… -v primary_email=… -f 本文件。
-- 先暂停身份写入并排空在途请求。只并入已验证的地址，不迁移凭据、开发者资格或登录状态。
-- 任一 \gset 未取得唯一一行时立即退出，连接关闭后整笔事务回滚。
\set ON_ERROR_STOP on
\set VERBOSITY terse
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL search_path = pg_catalog, public, pg_temp;
-- 若执行角色会被 RLS 过滤，则报错，不能据此认定没有关联记录。
SET LOCAL row_security = off;

LOCK TABLE ioa_operator, ioa_staff_role IN SHARE ROW EXCLUSIVE MODE;
SELECT id AS source_uid FROM "user" WHERE email=:'source_email' FOR UPDATE
\gset
SELECT id AS primary_uid FROM "user" WHERE email=:'primary_email' AND id<>:'source_uid' FOR UPDATE
\gset
LOCK TABLE ioa_hold, ioa_developer, ioa_email_address, "session", ioa_staff_session,
  account, passkey, two_factor, verification, device_code, ioa_challenge, ioa_event
  IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE ioa_app, ioa_collaborator, ioa_tester, ioa_transfer, ioa_external_link,
  ioa_report, ioa_quota, oauth_consent, oauth_client, oauth_access_token, oauth_refresh_token
  IN SHARE MODE;

-- 两个独立、已验证且未冻结的账号，各有一个主邮箱、有效的 TOTP 和已登记的通行密钥。
SELECT true AS identities_ok
WHERE (SELECT count(*) FROM "user" u
       JOIN ioa_email_address e ON e.user_id=u.id AND e.email=u.email AND e.is_primary
       WHERE u.id IN (:'source_uid',:'primary_uid') AND u.email_verified AND u.two_factor_enabled
         AND EXISTS (SELECT FROM two_factor t WHERE t.user_id=u.id AND t.verified
                     AND (t.locked_until IS NULL OR t.locked_until<now()))
         AND EXISTS (SELECT FROM passkey p WHERE p.user_id=u.id AND p.credential_id<>'' AND p.public_key<>''))=2
  AND NOT EXISTS (SELECT FROM ioa_hold WHERE user_id IN (:'source_uid',:'primary_uid'))
  AND NOT EXISTS (SELECT FROM ioa_email_address WHERE user_id IN (:'source_uid',:'primary_uid') AND NOT is_primary)
  AND (SELECT count(*) FROM account WHERE user_id=:'source_uid')=1
  AND EXISTS (SELECT FROM account WHERE user_id=:'source_uid' AND provider_id='credential' AND password<>'')
\gset

-- 交接时的两条事件由同一事务写入。主账号仍是唯一管理员，保留原有待审申请。
SELECT u.ctid AS primary_version, d.ctid AS application_version, o.ctid AS operator_version,
       (SELECT count(*) FROM "session" WHERE user_id=u.id) AS primary_sessions,
       gen_random_uuid()::text AS trace, gen_random_uuid()::text || '@deleted.invalid' AS tombstone
FROM "user" u JOIN ioa_operator o ON o.user_id=u.id
JOIN ioa_developer d ON d.user_id=u.id AND d.status='pending'
WHERE u.id=:'primary_uid' AND (SELECT count(*) FROM ioa_operator)=1
  AND NOT EXISTS (SELECT FROM ioa_staff_role WHERE user_id IN (:'source_uid',:'primary_uid'))
  AND EXISTS (SELECT FROM ioa_developer WHERE user_id=:'source_uid' AND status='approved')
  AND (SELECT count(*) FROM ioa_event old_role JOIN ioa_event new_role USING (created_at)
       WHERE old_role.user_id=:'source_uid' AND old_role.target=old_role.user_id AND old_role.action='staff.admin.none'
         AND new_role.user_id=:'primary_uid' AND new_role.target=new_role.user_id AND new_role.action='staff.none.admin')=1
\gset

-- 即使授权已过期，也不自动处理有应用、协作关系、授权记录或其他业务归属的账号。
SELECT true AS ownership_ok
WHERE NOT EXISTS (SELECT FROM ioa_app WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_collaborator WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_tester WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_transfer WHERE user_id=:'source_uid' OR previous_owner=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_external_link WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_report WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_quota WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM oauth_client WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM oauth_consent WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM oauth_access_token WHERE user_id=:'source_uid'
                  OR session_id IN (SELECT id FROM "session" WHERE user_id=:'source_uid'))
  AND NOT EXISTS (SELECT FROM oauth_refresh_token WHERE user_id=:'source_uid'
                  OR session_id IN (SELECT id FROM "session" WHERE user_id=:'source_uid'))
  AND NOT EXISTS (SELECT FROM ioa_staff_session v JOIN "session" s ON s.id=v.session_id
                  WHERE s.user_id=:'source_uid' AND v.user_id<>s.user_id)
\gset

-- 与 changeKey、注册验证码及 revokeIdentity 的键格式一致。主账号的会话和身份验证状态不变。
SELECT 'ioa:change:'||encode(sha256(convert_to(:'source_uid','UTF8')),'hex') AS change_key,
       'ioa:mail:'||encode(sha256(convert_to(:'source_email','UTF8')),'hex') AS source_key,
       'ioa:mail:'||encode(sha256(convert_to(:'primary_email','UTF8')),'hex') AS primary_key
\gset
DELETE FROM verification WHERE value=:'source_uid'
  AND (identifier LIKE 'reset-password:%' OR identifier LIKE '2fa-%');
DELETE FROM ioa_challenge WHERE address IN (:'change_key',:'source_key',:'primary_key');
DELETE FROM device_code WHERE user_id=:'source_uid';
DELETE FROM "session" WHERE user_id=:'source_uid';
DELETE FROM account WHERE user_id=:'source_uid';
DELETE FROM passkey WHERE user_id=:'source_uid';
DELETE FROM two_factor WHERE user_id=:'source_uid';
DELETE FROM ioa_developer WHERE user_id=:'source_uid' AND status='approved';

-- 沿用 worker 的注销顺序，保留原用户 ID 与历史事件。更新 kind 时触发器清除占位地址。
INSERT INTO ioa_hold(user_id,kind,reason) VALUES (:'source_uid','closing','本人授权合并已验证邮箱');
UPDATE "user" SET name='已注销', email=:'tombstone', email_verified=false, image=NULL,
  two_factor_enabled=false, updated_at=now() WHERE id=:'source_uid';
UPDATE ioa_hold SET kind='erased' WHERE user_id=:'source_uid' AND kind='closing';
INSERT INTO ioa_email_address(email,user_id,is_primary,recovery,notifications)
  VALUES (:'source_email',:'primary_uid',false,false,false);
INSERT INTO ioa_audit(id,target,action,result,request_id)
  VALUES (gen_random_uuid()::text,:'source_uid','account.merge','ok',:'trace');
INSERT INTO ioa_event(id,user_id,target,action,reason)
  VALUES (:'trace',:'source_uid',:'primary_uid','account.merge','本人授权将原邮箱并为备用登录地址，注销原账号，保留主账号的权限与待审申请');

-- 仅在本事务持锁期间比较行版本。主账号、管理员记录和开发者申请均不得改写。
SELECT true AS merged
FROM "user" u JOIN ioa_operator o ON o.user_id=u.id JOIN ioa_developer d ON d.user_id=u.id
WHERE u.id=:'primary_uid' AND u.email=:'primary_email' AND u.ctid=:'primary_version'
  AND o.ctid=:'operator_version' AND d.ctid=:'application_version' AND d.status='pending'
  AND (SELECT count(*) FROM "session" WHERE user_id=u.id)=:'primary_sessions'
  AND (SELECT count(*) FROM ioa_email_address WHERE user_id=u.id)=2
  AND EXISTS (SELECT FROM ioa_email_address WHERE user_id=u.id AND email=u.email AND is_primary)
  AND EXISTS (SELECT FROM ioa_email_address WHERE user_id=u.id AND email=:'source_email'
              AND NOT is_primary AND NOT recovery AND NOT notifications)
  AND EXISTS (SELECT FROM "user" WHERE id=:'source_uid' AND email=:'tombstone'
              AND NOT email_verified AND NOT two_factor_enabled AND image IS NULL AND name='已注销')
  AND EXISTS (SELECT FROM ioa_hold WHERE user_id=:'source_uid' AND kind='erased' AND erase_at IS NULL)
  AND NOT EXISTS (SELECT FROM ioa_email_address WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_developer WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM "session" WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_staff_session WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM account WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM passkey WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM two_factor WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM device_code WHERE user_id=:'source_uid')
  AND NOT EXISTS (SELECT FROM verification WHERE value=:'source_uid')
  AND NOT EXISTS (SELECT FROM ioa_challenge WHERE address IN (:'change_key',:'source_key',:'primary_key'))
  AND EXISTS (SELECT FROM ioa_audit a JOIN ioa_event e ON e.id=a.request_id
              WHERE a.request_id=:'trace' AND a.action='account.merge' AND a.result='ok'
                AND e.action=a.action AND e.user_id=a.target AND a.target=:'source_uid' AND e.target=u.id)
\gset
COMMIT;
\echo PASS account.merge :trace
