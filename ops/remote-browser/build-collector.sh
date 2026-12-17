#!/usr/bin/env bash
set -euo pipefail

# Stage just the runtime and browser assets, never the private Go configuration.
here=$(cd "$(dirname "$0")" && pwd)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
install -m 755 "$here/start.sh" "$stage/start.sh"
install -m 755 "$(node -p 'process.execPath')" "$stage/node"
cp "$here/Dockerfile.collector" "$stage/Dockerfile"
cp "$here/profile.mjs" "$here/../../mobile/plugins/phone-search/search-results.js" "$stage/"
npm install --prefix "$stage" --ignore-scripts --no-audit --no-fund playwright-core@1.62.1
docker build -t "${1:-goods-hunter-profile:local}" "$stage"
