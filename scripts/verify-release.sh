#!/usr/bin/env bash
# 从可信发布记录传入清单摘要，不能把待验证目录本身当成信任来源。
set -euo pipefail
export LC_ALL=C
dir="${1:?release directory}"
pin="${2:?trusted manifest SHA-256}"
[[ "$pin" =~ ^[0-9a-f]{64}$ && -d "$dir" && ! -L "$dir" ]]
cd "$dir"
version=${PWD##*/}
[[ "$version" =~ ^[a-z0-9][a-z0-9.-]{5,63}$ ]]
[[ -f SHA256SUMS && ! -L SHA256SUMS && -s SHA256SUMS ]]
printf '%s  SHA256SUMS\n' "$pin" | sha256sum --check --strict --status
files=(Caddyfile.prod bootstrap-operator.sql compose.production.yaml database.sh images.env images.tar.gz init.sh permissions.sql)
if [[ "${3:-}" != legacy-p3 ]]; then
  files+=(release.info)
  if [[ -e staff-role.sql ]];then files+=(staff-role.sql);fi
fi
# 固定清单的路径集合，校验前不执行归档里的任何脚本，也不解析为环境变量。
diff -u <(printf '%s\n' SHA256SUMS "${files[@]}" | sort) <(find . -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)
for file in "${files[@]}"; do [[ -s "$file" && -f "$file" && ! -L "$file" ]]; done
diff -u <(printf './%s\n' "${files[@]}" | sort) <(cut -c67- SHA256SUMS | sort)
sha256sum --strict --check SHA256SUMS
[[ $(wc -l <images.env) == 2 ]]
grep -qxE 'IOA_API_IMAGE=sha256:[0-9a-f]{64}' images.env
grep -qxE 'IOA_WEB_IMAGE=sha256:[0-9a-f]{64}' images.env
if [[ -f release.info ]]; then
  grep -Fxq "version=$version" release.info
  for key in source lock migrations;do grep -qxE "$key=[0-9a-f]{64}" release.info;done
fi
# 仅允许本次版本的两个应用标签。
timeout 150 tar -xOzf images.tar.gz manifest.json | jq -e --arg v "$version" \
  'length==2 and ([.[].RepoTags[]]|sort)==["ioa-api:"+$v,"ioa-web:"+$v]' >/dev/null
echo "PASS verified release $version $pin"
