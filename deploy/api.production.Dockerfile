FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
WORKDIR /srv
COPY --chown=bun:bun dist/server.js dist/migrate.js dist/worker.js ./
COPY --chown=bun:bun packages/db/migrations ./packages/db/migrations
USER bun
CMD ["bun","server.js"]
