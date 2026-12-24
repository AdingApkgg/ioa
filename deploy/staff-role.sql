-- 仅管理员离线执行。传入 email、expected、role、reason，none 表示没有有限角色。
-- 仅此三类角色可调整。全权管理员沿用受控的首次初始化入口。
\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE ioa_staff_role IN SHARE ROW EXCLUSIVE MODE;
-- 角色检查与开发者申请、团队邀请共用用户行锁，等候后使用新的语句快照。
SELECT id AS locked_uid FROM "user" WHERE email=lower(:'email') FOR UPDATE
\gset
SELECT u.id AS uid
FROM "user" u
WHERE u.id=:'locked_uid'
  AND NOT EXISTS (SELECT FROM ioa_operator WHERE user_id=u.id)
  AND coalesce((SELECT role FROM ioa_staff_role WHERE user_id=u.id),'none')=:'expected'
  AND :'role' IN ('none','reviewer','ops','auditor') AND :'role'<>:'expected'
  AND length(trim(:'reason')) BETWEEN 1 AND 150
  AND (:'role'='none' OR (
    u.email_verified AND u.two_factor_enabled AND EXISTS (SELECT FROM two_factor WHERE user_id=u.id AND verified)
    AND NOT EXISTS (SELECT FROM ioa_hold WHERE user_id=u.id)
    AND NOT EXISTS (SELECT FROM ioa_developer WHERE user_id=u.id)
    AND NOT EXISTS (SELECT FROM ioa_app WHERE user_id=u.id)
    AND NOT EXISTS (SELECT FROM ioa_collaborator WHERE user_id=u.id)
  ))
FOR UPDATE OF u
\gset
DELETE FROM ioa_staff_role WHERE user_id=:'uid';
INSERT INTO ioa_staff_role(user_id,role) SELECT :'uid',:'role' WHERE :'role'<>'none';
DELETE FROM session WHERE user_id=:'uid';
INSERT INTO ioa_audit(id,target,action,result,request_id)
  VALUES (gen_random_uuid()::text,:'uid','staff.'||:'expected'||'.'||:'role','ok',gen_random_uuid()::text);
INSERT INTO ioa_event(id,user_id,target,action,reason)
  VALUES (gen_random_uuid()::text,:'uid',:'uid','staff.'||:'expected'||'.'||:'role',:'reason');
COMMIT;
