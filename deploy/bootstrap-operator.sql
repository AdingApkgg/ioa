-- 仅供首次离线初始化。传入已验证并完成 TOTP 绑定的 email。
\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE ioa_operator IN EXCLUSIVE MODE;
SELECT u.id AS uid FROM "user" u
  JOIN two_factor t ON t.user_id=u.id AND t.verified
  WHERE u.email=lower(:'email') AND u.email_verified AND u.two_factor_enabled
  AND NOT EXISTS(SELECT FROM ioa_hold WHERE user_id=u.id)
  AND NOT EXISTS(SELECT FROM ioa_staff_role WHERE user_id=u.id)
  AND NOT EXISTS(SELECT FROM ioa_operator)
  FOR UPDATE OF u
\gset
INSERT INTO ioa_operator(user_id) VALUES (:'uid');
INSERT INTO ioa_audit(id,target,action,result,request_id)
 VALUES (gen_random_uuid()::text,:'uid','operator.bootstrap','ok',gen_random_uuid()::text);
COMMIT;
