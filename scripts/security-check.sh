#!/usr/bin/env bash
# 只在无业务密钥的 Linux x86_64 验收目录运行。二进制通过固定发布摘要校验。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $(uname -sm) == 'Linux x86_64' ]]
bin=$(mktemp -d)
trap 'rm -rf -- "$bin"' EXIT
fetch_tool(){
  local slug=$1 version=$2 artifact=$3 sha=$4 name=${1##*/}
  curl -q --fail --show-error --silent --location --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 180 \
    "https://github.com/$slug/releases/download/v$version/$artifact.tar.gz" -o "$bin/$name.tgz"
  printf '%s  %s\n' "$sha" "$bin/$name.tgz" | sha256sum --check --strict --status
  tar -xzf "$bin/$name.tgz" -C "$bin" "$name"
}
fetch_tool gitleaks/gitleaks 8.30.1 gitleaks_8.30.1_linux_x64 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
if [[ -d .git ]];then
  "$bin/gitleaks" git --redact=100 --no-banner .
else
  "$bin/gitleaks" dir --redact=100 --no-banner --max-target-megabytes=2 .
fi
fetch_tool aquasecurity/trivy 0.77.0 trivy_0.77.0_Linux-64bit c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
flags=(--scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --no-progress --timeout 6m)
"$bin/trivy" fs "${flags[@]}" --skip-dirs node_modules .
if [[ $# == 2 ]];then
  bash scripts/verify-release.sh "$1" "$2"
  # 同一镜像归档有两个标签，按清单中声明的镜像 ID 分别扫描。
  for service in API WEB;do
    image=$(sed -n "s/^IOA_${service}_IMAGE=//p" "$1/images.env")
    [[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]]
    "$bin/trivy" image "${flags[@]}" --image-src docker "$image"
  done
else
  [[ $# == 0 ]]
fi
