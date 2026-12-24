#!/bin/bash
# 只在构建机编译。依赖由 go.mod、go.sum 和官方校验服务固定，Docker 组装时关闭网络。
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/dist"
mkdir -p "$out"
cd deploy/edge
export GOTOOLCHAIN=local CGO_ENABLED=0 GOMAXPROCS=3
test "$(go version)" = 'go version go1.27.5 linux/amd64'
target=github.com/caddyserver/caddy/v2/cmd/caddy
timeout -k 10 800 go list -mod=readonly -deps "$target" >/dev/null
timeout -k 10 90 go mod verify
export GOPROXY=off
build(){ timeout -k 15 510 go build -p 3 -trimpath -mod=readonly -buildvcs=false -ldflags='-s -w' -o "$out/$1" "$2"; }
build caddy "$target"
build edge-health ./health.go
"$out/caddy" version
