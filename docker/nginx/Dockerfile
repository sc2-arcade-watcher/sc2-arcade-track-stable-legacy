# syntax = docker/dockerfile:1.7-labs

FROM macbre/nginx-http3:1.27.0

ENV NGINX_WORKER_PROCESSES=1
ENV NGINX_WORKER_CONNECTIONS=1024
ENV NGINX_UPLOAD_MAX_FILESIZE=1M

ENV NGINX_ERROR_LOG_LEVEL=notice

ENV NGINX_GZIP=on
ENV NGINX_GZIP_COMP_LEVEL=1

ENV NGINX_BROTLI=on
ENV NGINX_BROTLI_COMP_LEVEL=3

ENV NGINX_PROXY_CONNECT_TIMEOUT=10s
ENV NGINX_PROXY_SEND_TIMEOUT=600s
ENV NGINX_PROXY_READ_TIMEOUT=600s

ENV TZ=UTC
# ENV TZ=Europe/Warsaw

USER root

RUN --mount=type=cache,target=/var/cache/apk,sharing=locked  \
    apk add --no-cache \
        bash \
        tzdata

RUN ln -snf "/usr/share/zoneinfo/$TZ" /etc/localtime && echo "$TZ" > /etc/timezone

RUN sed -i -e 's/^\(nginx:[^:]\):[0-9]*:[0-9]*:/\1:1000:1000:/' /etc/passwd && \
    sed -i -e 's/^\(nginx:[^:]\):[0-9]*:/\1:1000:/' /etc/group

RUN mkdir -p /data/public && chown -R 1000:1000 /data

COPY nginx-entrypoint.sh /
COPY etc/* /etc/nginx/
COPY conf/server.nginx.template /etc/nginx/
COPY conf/vhost.nginx.template /etc/nginx/conf.d/

EXPOSE 80/tcp

ENTRYPOINT [ "/nginx-entrypoint.sh" ]
CMD [ "nginx", "-g", "daemon off;" ]
