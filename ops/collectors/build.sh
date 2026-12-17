#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
source_dir=$(cd "${1:-$here/../../../bypass-cloudflare}" && pwd)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT

# Stage only the runtime files. The companion checkout can also hold private settings.
cp -- "$source_dir"/{requirements.txt,bypass_cloudflare.py,search_page.py,select_proxy.py,yahoo_fleamarket.py,xianyu.py} "$stage/"
cp -- "$source_dir"/{google-chrome-stable_current_amd64.deb,mihomo-linux-amd64-v1.19.21.deb,geoip.metadb} "$stage/"
mkdir "$stage/code"
cp -- "$source_dir"/code/{index.py,yahoo_fleamarket_index.py,xianyu_index.py} "$stage/code/"
cp -- "$here"/{Dockerfile,entrypoint.sh,page_server.py} "$stage/"

docker build --platform linux/amd64 -t goods-hunter-collector:local "$stage"
