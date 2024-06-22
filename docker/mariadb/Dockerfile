# syntax = docker/dockerfile:1.5-labs

FROM mariadb:11.0.6

RUN apt-get update && apt-get install -yq --no-install-recommends \
        mariadb-plugin-provider-lz4 \
        mariadb-plugin-rocksdb

COPY ./conf.d/* /etc/mysql/mariadb.conf.d/
