# 由 release-test.sh 在隔离的生产配置栈中加载。保留数据库、缓存和 SMTP 测试端。
[[ "$COMPOSE_PROJECT_NAME" =~ ^ioatest[0-9a-f]{12}$ && "$out" == "$PWD/.p2/$version" ]]
[[ "$IOA_ROOT" == "$private/mock/unused" && "$IOA_NETWORK" == 10.252.88 ]]
old="${IOA_PREVIOUS_DIR:?}"
old_version=${old##*/}
[[ "$old" == /* && "$old_version" != "$version" ]]
format=()
if [[ ! -e "$old/release.info" ]]; then format=(legacy-p3); fi
bash scripts/verify-release.sh "$old" "${IOA_PREVIOUS_SHA256:?}" "${format[@]}"
# 已存在的标签即使内容相同也不接管。
for name in api web; do
  tag="ioa-$name:$old_version"
  test -z "$(timeout 6 docker image ls -q "$tag")"
done
previous_loaded=1
timeout 150 docker image load -i "$old/images.tar.gz"
check_tags "$old"
previous(){ timeout 90 docker compose -p "$COMPOSE_PROJECT_NAME" --env-file "$old/images.env" -f "$old/compose.production.yaml" -f "$PWD/deploy/compose.rehearsal.yaml" "$@"; }

# 在同一套临时存储上先运行上版迁移，写入无登录凭据的历史草稿，再交由候选版迁移。
previous run --no-deps --rm -T migrate
pg <<'SQL'
insert into "user"(id,name,email,created_at,updated_at) values
  ('upgrade-owner','Fixture','upgrade-owner@example.test',now(),now()),
  ('upgrade-reader','Fixture','upgrade-reader@example.test',now(),now());
insert into ioa_usage_hourly(client_id,hour,action,status,calls)
  values('upgrade-stats',date_trunc('hour',now()),'app',200,17);
insert into ioa_app(id,user_id,name) values('upgrade-app','upgrade-owner','Upgrade');
insert into ioa_revision(id,app_id,environment,kind,callback,homepage,privacy,purpose,scopes,digest)
  values('upgrade-revision','upgrade-app','test','machine','','https://example.test','https://example.test/privacy','演练',array['app:read'],'upgrade-digest');
SQL
echo "PASS previous migrations and isolated draft from $old_version"
