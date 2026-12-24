#!/usr/bin/env bash
# 完整验收缺少真实社区构建或上版归档时立即报错，避免跳过后被误报为通过。
set -euo pipefail
cd "$(dirname "$0")/.."
: "${IOA_COMMUNITY_DIR:?set isolated AstroDX build directory}"
: "${IOA_PREVIOUS_DIR:?set previous release directory}"
: "${IOA_PREVIOUS_SHA256:?set trusted digest of previous SHA256SUMS}"
test -s "$IOA_COMMUNITY_DIR/apps/community/build/server/index.js"
test ! -e "$IOA_COMMUNITY_DIR/.env"
test ! -e "$IOA_COMMUNITY_DIR/apps/community/.env"
format=()
if [[ ! -e "$IOA_PREVIOUS_DIR/release.info" ]]; then format=(legacy-p3);fi
bash scripts/verify-release.sh "$IOA_PREVIOUS_DIR" "$IOA_PREVIOUS_SHA256" "${format[@]}"
if [[ ${1:-} == p7 || ${1:-} == p8 || ${1:-} == p9 || ${1:-} == p10 ]]; then bun run test:p7; else bun run p2; fi
case "${1:-p4}" in
  p10) python3 -B tests/continuity.py; bun run test:p9 ;;
  p9) bun run test:p9 ;;
  p8) bun run test:p8 ;;
  p6|p7) bun run test:p6 ;;
  p5) bun run test:p5 ;;
  p4) bun run test:p4 ;;
  *) exit 2 ;;
esac
if [[ ${1:-} == p10 ]]; then export IOA_SCAN_IMAGES=1;fi
IOA_PACKAGE=1 bash scripts/release-test.sh p4
stage=${1:-p4}
echo "PASS ${stage^^} full acceptance"
