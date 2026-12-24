#!/usr/bin/env bash
# 只打包公开客户端代码，验收也从归档中加载客户端。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
bash scripts/contract.sh
out=dist/sdk
mkdir -p "$out/package"
bun build packages/sdk/index.ts --target=bun --format=esm --external=jose --outfile="$out/package/index.js"
bunx --bun tsc --ignoreConfig --declaration --emitDeclarationOnly --outDir "$out/package" --strict --skipLibCheck --types bun --target es2023 --module esnext --moduleResolution bundler packages/sdk/index.ts
cp packages/sdk/{package.json,README.md} "$out/package/"
version=$(bun -e 'console.log((await Bun.file("packages/sdk/package.json").json()).version)')
(
  cd "$out"
  name="ioa-sdk-$version.tgz"
  tar --sort=name --mtime=@0 --owner=0 --group=0 --mode=u+rw,go+r -czf "$name" package/{README.md,package.json,index.js,index.d.ts,openapi.d.ts,openapi.json}
  sha256sum "$name" >SHA256SUMS
  sha256sum -c SHA256SUMS
)
