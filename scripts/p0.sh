#!/usr/bin/env bash
# 只在拥有 Docker 的隔离构建机上运行，生产发布不调用该脚本。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
unset IOA_P5 IOA_P6 IOA_P7 IOA_P8 IOA_P9
suite=${1:-p0}
if [[ "$suite" == social ]]; then set -- p3; fi
if [[ ${1:-} == p9 ]];then
  export IOA_P9=1
  mkdir -p .p9
  set -- p8
fi
if [[ ${1:-} == p8 ]];then
  export IOA_P8=1
  mkdir -p .p8
  set -- p6
fi
if [[ ${1:-} == p7 ]]; then
  export IOA_P7=1
  mkdir -p .p7
  set -- p2
fi
if [[ ${1:-} == p6 ]];then
  export IOA_P6=1
  mkdir -p .p6
  set -- p5
fi
if [[ ${1:-} == p5 ]]; then
  export IOA_P5=1
  mkdir -p .p5
  set -- p4
fi
export IOA_PORT="${IOA_PORT:-28670}"
export IOA_ORIGIN="http://localhost:$IOA_PORT"
export DEMO_ORIGIN="http://127.0.0.1:${DEMO_PORT:-28671}"
export VITE_DEMO_ORIGIN="$DEMO_ORIGIN"
export COMPOSE_PROJECT_NAME="ioap0$(openssl rand -hex 5)"
export COMPOSE_FILE="$PWD/deploy/compose.p0.yaml"
export BETTER_AUTH_TELEMETRY=0 DO_NOT_TRACK=1
export NO_PROXY="localhost,127.0.0.1,${NO_PROXY:-}"
export no_proxy="localhost,127.0.0.1,${no_proxy:-}"
export IOA_BENCH=0
export IOA_REGISTRATION=invite
if [[ "${1:-p0}" == p3 || "${1:-p0}" == p4 ]]; then
  export COMPOSE_FILE="$COMPOSE_FILE:$PWD/deploy/compose.p3.yaml"
  export IOA_PEER_PORT="${IOA_PEER_PORT:-28672}"
  export IOA_LINK_ISSUER="http://127.0.0.1:$IOA_PEER_PORT"
  export IOA_LINK_CLIENT_SECRET="$(openssl rand -hex 32)"
  export IOA_WEBHOOK_KEY="$(openssl rand -hex 32)"
  mkdir -p .p3
  if [[ "$1" == p4 ]]; then
    export IOA_P4=1
    mkdir -p .p4
  fi
fi
if [[ "${1:-p0}" == bench || "${1:-p0}" == ramp ]]; then export IOA_BENCH=1;fi
if [[ "${1:-p0}" == p1 || "${1:-p0}" == p2 ]]; then
  export IOA_INVITE_EMAILS=builder@example.com
  mkdir -p .p1
else
  export IOA_INVITE_EMAILS=""
fi
mkdir -p .p0
exec 9>.p0/lock
flock -n 9 || { echo 'P0 already running'; exit 1; }
timeout 90 bun install --frozen-lockfile --ignore-scripts
timeout 45 bun run lint
timeout -k 10 110 bun run check
timeout 35 bun run test:unit
timeout 35 bun run test:server
timeout 90 bun run build

export IOA_MAIL_KEY="$(openssl rand -hex 32)"
export PG_PASSWORD="$(openssl rand -hex 20)"
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export WEB_OWNER_PASSWORD="$(openssl rand -hex 24)"
export REVIEW_PASSWORD="$(openssl rand -hex 16)"
export DEMO_PASSWORD="$(openssl rand -hex 16)"
compose(){ timeout -k 15 300 docker compose "$@"; }
finish(){
  rc=$?
  trap - EXIT
  if [[ -n "${client_pid:-}" ]]; then
    kill "$client_pid" 2>/dev/null || true
    wait "$client_pid" 2>/dev/null || true
  fi
  if (( rc )); then
    compose ps -a || true
    compose logs --tail=12 api worker | grep -E 'iOA ready|worker iteration failed|platform unavailable' || true
  fi
  compose down --timeout 8 --rmi local || rc=95
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
echo "Isolated project $COMPOSE_PROJECT_NAME"
compose config --quiet
compose build api web
compose run --rm -T --no-deps api sh -ec 'grep -Fxq "auto = \"disable\"" /srv/bunfig.toml'
compose up -d --wait postgres valkey
compose run --rm -T --no-deps api bun migrate.js
compose run --rm -T --no-deps api bun migrate.js
seed="$(compose run --rm -T --no-deps -e DEMO_PASSWORD -e REVIEW_PASSWORD -e WEB_OWNER_PASSWORD -e IOA_P5 -e IOA_FIXTURES=p0-only api bun seed.js)"
printf '%s\n' "$seed" | grep '^PASS '
CLIENT_ID="$(printf '%s\n' "$seed" | sed -n 's/^CLIENT_ID=//p')"
test -n "$CLIENT_ID"
export CLIENT_ID
compose up -d --wait api web worker
compose exec -T web caddy validate --config /etc/caddy/Caddyfile
compose exec -T api bun -e 'if ((await Bun.file("/proc/1/comm").text()).trim() !== "bun") process.exit(1);console.log("api PID 1: bun",Bun.version)'
if [[ "${1:-p0}" == p3 || "${1:-p0}" == p4 ]]; then
  if [[ "$suite" == social ]]; then
    compose up -d --wait peer
    timeout -k 15 260 bun tests/social-login.ts
    exit 0
  fi
  timeout 45 bun run build:sdk
  sdk_test=$(mktemp -d "$PWD/.p3/client-XXXXXXXX")
  mkdir -p "$sdk_test/node_modules/@ioa/sdk"
  (cd dist/sdk && sha256sum -c SHA256SUMS && tar -xf "$(cut -d ' ' -f3 SHA256SUMS)" --strip-components=1 -C "$sdk_test/node_modules/@ioa/sdk")
  echo 'export * from "@ioa/sdk";' >"$sdk_test/load.mjs"
  export IOA_SDK_ENTRY="$sdk_test/load.mjs"
  compose up -d --wait peer
  if [[ ${IOA_P5:-} == 1 ]];then
    rsync -c examples/sdk-usage.ts "$sdk_test/usage.ts"
    timeout 50 bunx --bun tsc --ignoreConfig --strict --noEmit --skipLibCheck --types bun --target es2023 --module esnext --moduleResolution bundler "$sdk_test/usage.ts"
  fi
  timeout -k 45 670 bun tests/p3.ts
  if [[ "$1" == p4 ]]; then echo "P4 isolated recovery and diagnostics passed"; fi
  echo 'P3 isolated acceptance passed'
  exit 0
fi
if [[ "$IOA_BENCH" == 1 ]]; then
  OTHER_ID="$(printf '%s\n' "$seed" | sed -n 's/^OTHER_ID=//p')"
  export OTHER_ID
  if [[ "$1" == ramp ]]; then
    for scale in 1 2 3; do
      LOAD_SECONDS=60 LOAD_SCALE=$scale timeout 120 bun tests/load.ts
    done
  else
    LOAD_SCALE=1 timeout 2050 bun tests/load.ts
  fi
  exit 0
fi
env -u IOA_MAIL_KEY -u PG_PASSWORD -u BETTER_AUTH_SECRET -u DEMO_PASSWORD -u REVIEW_PASSWORD -u WEB_OWNER_PASSWORD bun dist/client.js &
client_pid=$!
timeout 130 bun run test:e2e
compose exec -T valkey valkey-cli --scan --pattern 'ioa:rate:*' | awk 'END {print "Valkey counters:",NR; exit(NR<3)}'
echo 'P0 acceptance passed'
if [[ "${1:-p0}" == p1 || "${1:-p0}" == p2 ]]; then
  kill "$client_pid"
  wait "$client_pid" || true
  client_pid=""
  if [[ "$1" == p2 ]]; then
    mkdir -p .p2
    export IOA_P2=1
  fi
  timeout 460 bun run test:p1
  echo 'P1 acceptance passed'
  if [[ "$1" == p2 ]]; then
    bash scripts/ops-test.sh
    echo 'P2 isolated acceptance passed'
  fi
fi
