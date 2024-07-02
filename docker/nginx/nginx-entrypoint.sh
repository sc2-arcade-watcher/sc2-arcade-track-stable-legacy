#!/usr/bin/env bash

set -eu

rm -rf /etc/nginx/conf.d/default.conf

NGINX_VARS=(
    "NGINX_WORKER_PROCESSES"
    "NGINX_WORKER_CONNECTIONS"
    "NGINX_PORT"
    "NGINX_UPLOAD_MAX_FILESIZE"
    "NGINX_ERROR_LOG_LEVEL"
    "NGINX_GZIP"
    "NGINX_GZIP_COMP_LEVEL"
    "NGINX_BROTLI"
    "NGINX_BROTLI_COMP_LEVEL"
    "NGINX_PROXY_CONNECT_TIMEOUT"
    "NGINX_PROXY_SEND_TIMEOUT"
    "NGINX_PROXY_READ_TIMEOUT"
    "IMGPROXY_ADDR"
    "BACKEND_ADDR"
    "DATA_ROOT"
    "VHOST_DEBUG_HEADERS"
)

E_NGINX_VARS="$(for x in "${NGINX_VARS[@]}"; do printf "\${%s} " "$x" ;done)"

envsubst "$E_NGINX_VARS" \
    </etc/nginx/server.nginx.template \
    >/etc/nginx/nginx.conf

envsubst "$E_NGINX_VARS" \
    </etc/nginx/conf.d/vhost.nginx.template \
    >/etc/nginx/conf.d/vhost.conf

exec "$@"
