#!/usr/bin/env bash
set -euo pipefail
mkdir -p dist
for entry in tests/peer.ts apps/api/server.ts apps/api/worker.ts packages/db/migrate.ts tests/seed.ts examples/oidc-client/client.ts; do
  bun build "$entry" --target=bun --outfile="dist/$(basename "$entry" .ts).js"
done
