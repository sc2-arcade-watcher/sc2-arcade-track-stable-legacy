# syntax = docker/dockerfile:1.5-labs

FROM golang:1.18-alpine as s2mdec

RUN --mount=type=cache,target=/var/cache/apk,sharing=locked  \
    apk add --update \
        git \
        make

RUN <<EOF
    git clone https://github.com/sc2-arcade-watcher/s2mdec.git
    cd s2mdec/cmd/s2mdec
    go build -i -v -ldflags "-w -s" -o s2mdec .
EOF


FROM node:18-alpine3.18 as app-base

RUN --mount=type=cache,target=/var/cache/apk,sharing=locked  \
    apk add --update \
        fd \
        ripgrep \
        wget \
        curl \
        imagemagick \
        file \
        inotify-tools \
        coreutils \
        patch \
        bash \
        zstd \
        supercronic \
        redis \
        mariadb-client

WORKDIR /app
RUN chown 1000:1000 /app
USER 1000

COPY --from=s2mdec --link /go/s2mdec/cmd/s2mdec/s2mdec /usr/local/bin/s2mdec

CMD ["node"]


FROM app-base as app-dev

ENV PATH $PATH:/app/node_modules/.bin



FROM app-base as app-build

COPY --chown=1000:1000 package.json yarn.lock ./

RUN --mount=type=cache,target=/tmp/.yarn_cache,uid=1000 \
    YARN_CACHE_FOLDER=/tmp/.yarn_cache yarn install --pure-lockfile --no-interactive --ignore-scripts

COPY --chown=1000:1000 ./patches /app/patches

RUN yarn run postinstall

COPY --chown=1000:1000 . .

RUN yarn run build