FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS runtime
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
COPY --from=runtime /usr/local/bin/bun /usr/local/bin/bun
COPY --from=runtime /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
WORKDIR /srv
COPY deploy/bunfig.toml ./
COPY --chown=1000:1000 dist/login.html ./
COPY --chown=1000:1000 dist/server.js dist/migrate.js dist/worker.js ./
COPY --chown=1000:1000 packages/db/migrations ./packages/db/migrations
ENV HOME=/tmp
USER 1000:1000
CMD ["bun","server.js"]
