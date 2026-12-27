#!/usr/bin/env bash
# 由已通过回归的隔离源码目录构建。不会启动任何生产服务或连接 Arch。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
version="${1:?provide a unique release id}"
[[ "$version" =~ ^[a-z0-9][a-z0-9.-]{5,63}$ ]] || exit 2
export LC_ALL=C
out="$PWD/.p2/$version"
digest(){ sha256sum | cut -d ' ' -f1; }
source_hash(){
  find apps packages scripts deploy examples tests -type d \( -name node_modules -o -name .react-router -o -name build -o -name dist \) -prune -o \
    -type f ! -name '.env*' ! -name '*.log' -print0 |
    { cat; printf '%s\0' package.json bun.lock tsconfig.json .dockerignore; } |
    sort -z | xargs -0 sha256sum | digest
}
source_before=$(source_hash)
mkdir -p .p2
mkdir "$out"
VITE_IOA_PRODUCTION=1 VITE_DEMO_ORIGIN="" timeout 100 bun run build
if grep -rqlE '127\.0\.0\.1:28671|本地测试环境' apps/web/build/client/ dist/login.html;then
  echo 'unexpected demo configuration in production output' >&2; exit 1
fi
bash scripts/build-edge.sh
for service in api web; do
  ref="ioa-$service:$version"
  if timeout 5 docker image inspect "$ref" >/dev/null 2>&1;then echo 'release tag already exists' >&2; exit 1;fi
  timeout -k 12 300 docker build --network none --pull=false -t "$ref" -f "deploy/$service.production.Dockerfile" .
  printf 'IOA_%s_IMAGE=%s\n' "${service^^}" "$(timeout 5 docker image inspect --format '{{.Id}}' "$ref")" >>"$out/images.env"
done
cp deploy/{compose.production.yaml,init.sh,permissions.sql,bootstrap-operator.sql,staff-role.sql,Caddyfile.prod} scripts/database.sh "$out/"
chmod 644 "$out/init.sh"
if [[ "${IOA_PACKAGE:-0}" == 1 ]]; then
  timeout 300 docker image save "ioa-api:$version" "ioa-web:$version" | gzip -1 >"$out/images.tar.gz"
fi
[[ $(source_hash) == "$source_before" ]] || { echo "source changed during build" >&2;exit 1; }
{
  echo "version=$version"
  echo "source=$source_before"
  echo "bun=$(bun --version)"
  echo "lock=$(digest < bun.lock)"
  echo "migrations=$(find packages/db/migrations -type f -print0 | sort -z | xargs -0 sha256sum | digest)"
} > "$out/release.info"
(cd "$out" && sha256sum ./* > ../"checksums-$version" && mv ../"checksums-$version" SHA256SUMS)
echo "PASS release images and manifest $version $(digest < "$out/SHA256SUMS")"
