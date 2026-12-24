#!/bin/bash
# 只读取 docker load 之后按 ID 校验过的两个本地镜像。
set -euo pipefail
dir=${1:?release directory}
scanner=${IOA_TRIVY_BIN:-$(command -v trivy)}
printf '%s  %s\n' ced1c210b96d6c27142c6d08b2abcd5a818cc3248c9d98deb23e8f93ed39ac37 "$scanner" | sha256sum --check --strict --status
for service in API WEB;do
  image=$(sed -n "s/^IOA_${service}_IMAGE=//p" "$dir/images.env")
  [[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]]
  timeout -k 10 980 "$scanner" image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --no-progress --timeout 15m --image-src docker "$image"
  echo "PASS $service image scan"
done
