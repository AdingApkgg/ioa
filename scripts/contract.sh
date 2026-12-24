#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist/sdk/package
spec=dist/sdk/package/openapi.json
bun -e 'import {openApi} from "./packages/sdk/contract";console.log(JSON.stringify(openApi("https://ioa.saop.cc"),null,2))' >"$spec"
timeout 40 bunx --bun openapi-typescript "$spec" -o dist/sdk/package/openapi.d.ts
if [[ ${1:-} == generate ]];then
  cp dist/sdk/package/openapi.d.ts packages/sdk/openapi.d.ts
else
  cmp packages/sdk/openapi.d.ts dist/sdk/package/openapi.d.ts || { echo '请运行 bun run generate:contract 并检查差异' >&2; exit 1; }
fi
