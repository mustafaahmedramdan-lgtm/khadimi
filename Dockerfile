# Khadimi 1.0.0 — no external npm dependencies.
FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    KHADIMI_DB_PATH=/data/khadimi.sqlite \
    COOKIE_SECURE=1 \
    TRUST_PROXY=1

WORKDIR /app

# Runtime files only. Secrets and user data are never baked into the image.
COPY package.json server.mjs ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /data && chown -R node:node /app /data
USER node
VOLUME ["/data"]
EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
