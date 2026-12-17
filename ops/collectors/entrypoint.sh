#!/usr/bin/env bash
set -euo pipefail

if [[ -r /run/secrets/mihomo.yaml ]]; then
  config_dir=/etc/mihomo
  config_file=$config_dir/config.yaml
  controller=$config_dir/startup.sock
  install -m 600 /run/secrets/mihomo.yaml "$config_file"
  rm -f -- "$controller"
  mihomo -d "$config_dir" -f "$config_file" -ext-ctl-unix "$controller" &
  proxy_pid=$!
  if [[ -n ${MIHOMO_SELECT_GROUP:-} ]]; then
    python /app/select_proxy.py "$controller" "$MIHOMO_SELECT_GROUP"
  else
    sleep 2
  fi
  kill -0 "$proxy_pid"

  export PROXY_ENABLED=true PROXY_SERVER=127.0.0.1:7890
  export http_proxy="http://$PROXY_SERVER" https_proxy="http://$PROXY_SERVER"
  export HTTP_PROXY=$http_proxy HTTPS_PROXY=$https_proxy
  export no_proxy=localhost,127.0.0.1 NO_PROXY=localhost,127.0.0.1
else
  export PROXY_ENABLED=false
  unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
  export no_proxy='*' NO_PROXY='*'
fi

exec "$@"
