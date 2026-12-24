FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
COPY --chmod=0755 dist/caddy dist/edge-health /usr/bin/
ENV XDG_CONFIG_HOME=/config XDG_DATA_HOME=/data
COPY deploy/Caddyfile.prod /etc/caddy/Caddyfile
COPY apps/web/build/client/ /srv/
WORKDIR /srv
CMD ["caddy","run","--config","/etc/caddy/Caddyfile","--adapter","caddyfile"]
