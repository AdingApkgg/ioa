FROM oven/bun:1.4.5
WORKDIR /srv
COPY deploy/bunfig.toml ./
COPY --chown=bun:bun dist/login.html ./
COPY --chown=bun:bun dist/peer.js dist/server.js dist/migrate.js dist/seed.js dist/worker.js ./
COPY --chown=bun:bun packages/db/migrations ./packages/db/migrations
USER bun
CMD ["bun","server.js"]
